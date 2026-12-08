//
//  PickyPickleFoldersHostCoordinator.swift
//  Picky
//
//  The app's side of the recent and pinned Pickle folders. The Host keeps the
//  lists and is the only place their rules run (docs/multi-platform-plan.md
//  step 2e): the app sends an intent and draws the snapshot the Host sends back.
//
//  Until the Host holds the lists the app shows the `settings.json` copy read at
//  launch, and after the first bootstrap completion it hands that copy over once
//  per connection. The app records the folders of the Pickles it creates; the Host
//  records the ones it creates itself (CLI, main agent, handoff) and counts the
//  starts behind the frequent folders.
//

import Foundation

@MainActor
final class PickyPickleFoldersHostCoordinator {
    /// See `PickyCoreSettingsMirror.deinit`: every `@MainActor` class an XCTest suite releases inline opts out of the
    /// synthesized isolated deinit (swiftlang/swift#87316, #88036).
    nonisolated deinit {}

    struct Environment {
        /// Sends one command over the connection to the Host.
        var send: (PickyCommandEnvelope) async throws -> Void
        /// The lists changed: the dock must be drawn again.
        var didChange: () -> Void
        /// A change the user asked for did not happen.
        var didFail: (Error) -> Void
        var log: (String) -> Void
    }

    enum Unavailable: Error, LocalizedError {
        case hostHoldsNoLists
        var errorDescription: String? { "The Pickle folder lists are not ready to change yet." }
    }

    /// In the order the user gave them.
    private(set) var pinned: [String] { didSet { environment.didChange() } }
    /// Newest first.
    private(set) var recent: [String] { didSet { environment.didChange() } }
    /// Most often started in the last 30 days first. Only the Host counts starts, so this stays empty until it holds the lists.
    private(set) var frequent: [String] = [] { didSet { if frequent != oldValue { environment.didChange() } } }

    private let store: PickyRecentPickleFolderStoring
    private let environment: Environment
    private let seedCopy: PickyPickleFoldersCopy
    private var isLinked = false
    private var isSeeded = false
    private var lastRevision = -1
    private var seedAttemptedOnThisConnection = false
    private var lastMirrored: PickyPickleFoldersCopy?
    /// The last command handed to the connection: commands go out one after the other, in the order they were made.
    private var sendTail: Task<Void, Never> = Task { @MainActor in }

    init(store: PickyRecentPickleFolderStoring, environment: Environment) {
        let copy = store.loadCopy()
        self.store = store
        self.environment = environment
        self.seedCopy = copy
        self.pinned = copy.pinned
        self.recent = copy.recent
    }

    // MARK: - Host connection and snapshots

    func connectionStarted() {
        isLinked = false
        isSeeded = false
        lastRevision = -1
        seedAttemptedOnThisConnection = false
    }

    func connectionLost() {
        isLinked = false
        lastRevision = -1
    }

    /// Draws the Host's lists. Until the Host holds the app's lists, a snapshot says only that it has none, and the app
    /// keeps showing the copy read at launch.
    func apply(_ snapshot: PickyPickleFoldersSnapshot) {
        guard snapshot.revision >= lastRevision else { return }
        lastRevision = snapshot.revision
        isLinked = true
        isSeeded = snapshot.seeded
        guard snapshot.seeded else { return }
        pinned = snapshot.pinned
        recent = snapshot.recent
        frequent = snapshot.frequent
        let current = PickyPickleFoldersCopy(pinned: snapshot.pinned, recent: snapshot.recent)
        if lastMirrored != current {
            lastMirrored = current
            store.mirror(pinned: current.pinned, recent: current.recent)
        }
    }

    /// Hands the app's copy to a Host that holds no lists yet, once per connection, after membership is known.
    func seedIfNeeded() {
        guard isLinked, !isSeeded, !seedAttemptedOnThisConnection else { return }
        seedAttemptedOnThisConnection = true
        send(.seed(pinned: seedCopy.pinned, recent: seedCopy.recent), label: "seed")
    }

    // MARK: - Intents

    func record(cwd: String) { submit(.record(cwd: Self.canonical(cwd)), label: "record folder", reportsFailure: false) }
    func removeRecent(cwd: String) { submit(.removeRecent(cwd: cwd), label: "remove recent folder", reportsFailure: true) }
    func forgetFrequent(cwd: String) { submit(.forgetFrequent(cwd: cwd), label: "forget frequent folder", reportsFailure: true) }
    func pin(cwd: String) { submit(.pin(cwd: Self.canonical(cwd)), label: "pin folder", reportsFailure: true) }
    func unpin(cwd: String) { submit(.unpin(cwd: cwd), label: "unpin folder", reportsFailure: true) }
    func reorderPinned(cwds: [String]) { submit(.reorderPinned(cwds: cwds), label: "reorder pinned folders", reportsFailure: true) }

    /// A folder the app adds enters the lists in the form its copy was normalized to: `standardizingPath` drops a
    /// leading `/private` when the shorter path exists, which the Host cannot check because it does not read the disk.
    /// Unpin, remove, and reorder name entries already in the lists and go as they are, so they match the Host's entry.
    private static func canonical(_ cwd: String) -> String {
        PickySettings.normalizedRecentPickleCwd(cwd) ?? cwd
    }

    /// Changes need a Host that holds the lists. A folder recorded for a Pickle that already started is not worth an error.
    private func submit(_ intent: PickyPickleFoldersIntent, label: String, reportsFailure: Bool) {
        guard isLinked, isSeeded else {
            environment.log("pickle folders \(label) refused: the Host holds no changeable lists right now")
            if reportsFailure { environment.didFail(Unavailable.hostHoldsNoLists) }
            return
        }
        send(intent, label: label, reportsFailure: reportsFailure)
    }

    private func send(_ intent: PickyPickleFoldersIntent, label: String, reportsFailure: Bool = false) {
        let command = PickyCommandEnvelope.pickleFolders(intent)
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
                self?.environment.log("pickle folders \(label) not sent: \(error)")
                if reportsFailure { self?.environment.didFail(error) }
            }
        }
    }
}
