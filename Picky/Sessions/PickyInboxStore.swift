//
//  PickyInboxStore.swift
//  Picky
//
//  The app's side of the inbox (수신함). The Host keeps the items and is the only place their rules run
//  (docs/inbox-plan.md): the app draws the snapshot the Host sends, asks for the body of the item the user selects,
//  and sends the user's changes as commands. The menu bar and the Hub sidebar count `newCount`, items that arrived and
//  were not opened; opening an item makes it a pending one, so the number never keeps standing for things already seen.
//
//  The store reads the inbox's events from the agent client itself, like the other app-wide stores, and the app owns
//  one instance for the Hub page, the sidebar, and the menu bar.
//
//  An item the user deletes disappears at once and is removed on the Host only after a short undo window.
//

import Combine
import Foundation

@MainActor
final class PickyInboxStore: ObservableObject {
    /// See `PickyCoreSettingsMirror.deinit`: every `@MainActor` class an XCTest suite releases inline opts out of the
    /// synthesized isolated deinit (swiftlang/swift#87316, #88036).
    nonisolated deinit {}

    struct Environment {
        /// Sends one command over the connection to the Host.
        var send: (PickyCommandEnvelope) async throws -> Void
        var log: (String) -> Void
        /// How long a deleted item can still be brought back before the Host is told to remove it.
        var undoWindow: Duration = .seconds(5)

        /// Sends nothing: for a Hub that has no connection (unit tests, renders).
        static let inert = Environment(send: { _ in }, log: { _ in })
    }

    /// The page's tabs. "Remaining" holds the new items and the pending ones.
    enum Tab: Equatable, CaseIterable {
        case scheduled, remaining, done

        init(state: PickyInboxItemState) {
            switch state {
            case .scheduled: self = .scheduled
            case .new, .pending: self = .remaining
            case .done: self = .done
            }
        }

        func contains(_ state: PickyInboxItemState) -> Bool { Tab(state: state) == self }
    }

    /// The Host's list, in the order it sent: scheduled items first by arrival, then newest first.
    @Published private(set) var items: [PickyInboxItemSummary] = []
    @Published private(set) var usage: PickyInboxUsage?
    /// True once the Host's list has arrived on this connection, so an empty `items` can be told from "not loaded yet".
    @Published private(set) var hasSnapshot = false
    /// Bodies and attachment lists of the items the user opened, by item id.
    @Published private(set) var loadedItems: [String: PickyInboxItem] = [:]
    @Published private(set) var selectedItemID: String?
    /// The item the user just deleted. The Host removes it when the undo window passes.
    @Published private(set) var pendingRemoval: PickyInboxItemSummary?
    /// Set when the Host refused or could not make a change the user asked for; cleared by the next snapshot.
    @Published private(set) var changeFailed = false

    /// Items that reached the mailbox, for the dock notice (a later step); the list does not need it.
    let arrivals = PassthroughSubject<PickyInboxItemSummary, Never>()

    private let environment: Environment
    private var lastRevision = -1
    private var sentOpened: Set<String> = []
    /// "Opened" marks not answered yet, item id by command id: a refusal takes the item's mark back.
    private var openCommands: [String: String] = [:]
    /// Commands whose answer carries the body of an item we asked for, by command id.
    private var loadCommands: [String: String] = [:]
    /// Commands whose refusal the user has no use for: the item was probably deleted from somewhere else meanwhile.
    private var quietCommands: Set<String> = []
    private var removalTask: Task<Void, Never>?
    /// The last command handed to the connection: commands go out one after the other, in the order they were made.
    private var sendTail: Task<Void, Never> = Task { @MainActor in }

    private var observation: Task<Void, Never>?

    init(environment: Environment) {
        self.environment = environment
    }

    /// A store that sends through `client` and follows its events. Subscribe before the connection starts: the Host sends
    /// the first snapshot as soon as the app registers.
    convenience init(client: any PickyAgentClient, log: @escaping (String) -> Void) {
        self.init(environment: .init(send: { [client] in try await client.send($0) }, log: log))
        let events = client.events
        observation = Task { @MainActor [weak self] in
            for await event in events {
                guard let self else { return }
                switch event {
                case .connected: self.connectionStarted()
                case .disconnected: self.connectionLost()
                case .protocolEvent(let envelope):
                    switch envelope.event {
                    case .inbox(let inbox): self.apply(inbox)
                    case .error(let error): _ = self.handleError(commandID: error.commandId, code: error.code, message: error.message)
                    default: break
                    }
                case .sessionProjectionBootstrapCompletion, .recoverableError: break
                }
            }
        }
    }

    // MARK: - Derived lists

    /// The items the user can see: the list without one that is waiting to be removed.
    var visibleItems: [PickyInboxItemSummary] { Self.visible(items, hiding: pendingRemoval?.id) }

    /// Items that arrived and were not opened. What the menu bar and the sidebar show.
    var newCount: Int { Self.newCount(items, hiding: pendingRemoval?.id) }

    func items(in tab: Tab) -> [PickyInboxItemSummary] { visibleItems.filter { tab.contains($0.state) } }
    func count(in tab: Tab) -> Int { items(in: tab).count }
    func item(id: String) -> PickyInboxItemSummary? { visibleItems.first { $0.id == id } }

    var selectedSummary: PickyInboxItemSummary? { selectedItemID.flatMap(item(id:)) }
    var selectedItem: PickyInboxItem? { selectedItemID.flatMap { loadedItems[$0] } }

    /// The count of new items as it changes, for the menu bar icon. Emits the current value on subscription.
    var newCountPublisher: AnyPublisher<Int, Never> {
        Publishers.CombineLatest($items, $pendingRemoval)
            .map { Self.newCount($0, hiding: $1?.id) }
            .removeDuplicates()
            .eraseToAnyPublisher()
    }

    private static func visible(_ items: [PickyInboxItemSummary], hiding hiddenID: String?) -> [PickyInboxItemSummary] {
        guard let hiddenID else { return items }
        return items.filter { $0.id != hiddenID }
    }

    private static func newCount(_ items: [PickyInboxItemSummary], hiding hiddenID: String?) -> Int {
        visible(items, hiding: hiddenID).filter { $0.state == .new }.count
    }

    // MARK: - Host connection and events

    func connectionStarted() { reset() }
    func connectionLost() { reset() }

    /// Nothing the Host said before the connection ended is still true. A deletion waiting out its undo window cannot
    /// be sent any more, so the item comes back and the next snapshot says whether it is still there.
    private func reset() {
        removalTask?.cancel()
        removalTask = nil
        pendingRemoval = nil
        items = []
        usage = nil
        hasSnapshot = false
        loadedItems = [:]
        loadCommands = [:]
        quietCommands = []
        sentOpened = []
        openCommands = [:]
        lastRevision = -1
        changeFailed = false
    }

    func apply(_ event: PickyInboxEvent) {
        switch event {
        case .snapshot(let snapshot): apply(snapshot)
        case .arrived(let item): arrivals.send(item)
        case .commandResult(let result): apply(result)
        }
    }

    func apply(_ snapshot: PickyInboxSnapshot) {
        guard snapshot.revision >= lastRevision else { return }
        lastRevision = snapshot.revision
        items = snapshot.items
        usage = snapshot.usage
        hasSnapshot = true
        changeFailed = false
        let known = Set(snapshot.items.map(\.id))
        loadedItems = loadedItems.filter { known.contains($0.key) }
        // A mark stands only while the Host still shows the item new. Once it is not (opened, or put back on the schedule
        // with "remind me again"), its next arrival is new again and has to be opened again.
        let stillNew = Set(snapshot.items.filter { $0.state == .new }.map(\.id))
        sentOpened.formIntersection(stillNew)
        if let pending = pendingRemoval, !known.contains(pending.id) { cancelPendingRemoval() }
        loadBodyIfNeeded()
    }

    private func apply(_ result: PickyInboxCommandResult) {
        if let item = result.item {
            loadedItems[item.id] = item
        }
        loadCommands[result.commandId] = nil
        openCommands[result.commandId] = nil
        quietCommands.remove(result.commandId)
    }

    /// An `error` answered one of the inbox commands. Returns true when it was one of ours, so nothing else reacts to it.
    func handleError(commandID: String?, code: String, message: String) -> Bool {
        guard PickyInboxCommandID.owns(commandID), let commandID else { return false }
        environment.log("inbox command refused code=\(code) command=\(commandID)")
        loadCommands[commandID] = nil
        if let id = openCommands.removeValue(forKey: commandID) { sentOpened.remove(id) }
        if quietCommands.remove(commandID) == nil { changeFailed = true }
        return true
    }

    // MARK: - Selection

    /// Selects an item. A new one is opened, which the Host answers by making it pending, and its body is loaded.
    func select(_ id: String?) {
        selectedItemID = id
        guard let id, let summary = item(id: id) else { return }
        if summary.state == .new, sentOpened.insert(id).inserted {
            let command = PickyCommandEnvelope.markInboxItemOpened(id)
            quietCommands.insert(command.id)
            openCommands[command.id] = id
            send(command, label: "mark opened") { [weak self] in
                self?.sentOpened.remove(id)
                self?.openCommands[command.id] = nil
            }
        }
        loadBodyIfNeeded()
    }

    private func loadBodyIfNeeded() {
        guard let summary = selectedSummary else { return }
        requestBody(of: summary)
    }

    /// Loads an item's body into `loadedItems` without selecting the item or marking it opened: a preview elsewhere (the meeting
    /// card's briefing) is not reading the post. Does nothing for an unknown item, or one whose current body is held or on its way.
    func preloadBody(_ id: String) {
        guard let summary = item(id: id) else { return }
        requestBody(of: summary)
    }

    private func requestBody(of summary: PickyInboxItemSummary) {
        if let loaded = loadedItems[summary.id], loaded.summary.updatedAt == summary.updatedAt { return }
        guard !loadCommands.values.contains(summary.id) else { return }
        let command = PickyCommandEnvelope.getInboxItem(summary.id)
        loadCommands[command.id] = summary.id
        quietCommands.insert(command.id)
        send(command, label: "get item")
    }

    // MARK: - Changes the user asks for

    /// Handles an item (a scheduled one too, which then comes in handled), or puts a handled one back.
    func setDone(_ id: String, done: Bool) {
        moveSelectionOff(id, to: done ? .done : .remaining)
        send(.setInboxItemDone(id, done: done), label: "set done")
    }

    func reschedule(_ id: String, at date: Date) {
        moveSelectionOff(id, to: .scheduled)
        send(.rescheduleInboxItem(id, deliverAt: date), label: "reschedule")
    }

    func receiveNow(_ id: String) {
        moveSelectionOff(id, to: .remaining)
        send(.receiveInboxItemNow(id), label: "receive now")
    }

    /// The open item is leaving its tab: the one under it opens instead (the one above when it was the last), as in a mail
    /// app, so working down the list does not jump back to the top. Another item leaving changes nothing.
    private func moveSelectionOff(_ id: String, to tab: Tab) {
        guard selectedItemID == id, let summary = item(id: id), Tab(state: summary.state) != tab else { return }
        select(neighbor(of: summary)?.id)
    }

    private func neighbor(of summary: PickyInboxItemSummary) -> PickyInboxItemSummary? {
        let list = items(in: Tab(state: summary.state))
        guard let index = list.firstIndex(where: { $0.id == summary.id }) else { return nil }
        if index + 1 < list.count { return list[index + 1] }
        return index > 0 ? list[index - 1] : nil
    }

    /// Hides the item and removes it on the Host when the undo window passes. One deletion waits at a time: a second
    /// one sends the first at once.
    func requestRemoval(_ id: String) {
        guard let summary = item(id: id) else { return }
        commitPendingRemoval()
        let next = selectedItemID == id ? neighbor(of: summary) : nil
        pendingRemoval = summary
        if selectedItemID == id { select(next?.id) }
        let window = environment.undoWindow
        removalTask = Task { @MainActor [weak self] in
            try? await Task.sleep(for: window)
            guard !Task.isCancelled else { return }
            self?.commitPendingRemoval()
        }
    }

    func undoRemoval() { cancelPendingRemoval() }

    func commitPendingRemoval() {
        guard let pending = pendingRemoval else { return }
        cancelPendingRemoval()
        send(.removeInboxItem(pending.id), label: "remove")
        // The Host's next snapshot drops it for good; until then it stays hidden.
        items.removeAll { $0.id == pending.id }
    }

    private func cancelPendingRemoval() {
        removalTask?.cancel()
        removalTask = nil
        pendingRemoval = nil
    }

    // MARK: - Sending

    private func send(_ command: PickyCommandEnvelope, label: String, onFailure: (() -> Void)? = nil) {
        let previous = sendTail
        let work = Task { @MainActor [send = environment.send] in
            await previous.value
            try await send(command)
        }
        sendTail = Task { _ = try? await work.value }
        Task { @MainActor [weak self] in
            do {
                try await work.value
            } catch {
                guard let self else { return }
                self.environment.log("inbox \(label) not sent: \(error)")
                self.loadCommands[command.id] = nil
                onFailure?()
                if self.quietCommands.remove(command.id) == nil { self.changeFailed = true }
            }
        }
    }

    /// Waits until every command handed to the connection so far was sent.
    func settleForTesting() async { await sendTail.value }
}
