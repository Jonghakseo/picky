//
//  PickyHubMemoryDreamingViewModel.swift
//  Picky
//
//  State of memory cleanup ("dreaming") for the Hub's Memory page. The primary
//  daemon runs cleanup and owns its state; this model mirrors it, sends the
//  toggle and review commands, and reloads the memory list after changes.
//

import Combine
import Foundation

/// The one status line under the toggle. Pure, so the copy for each state can be checked without a view.
enum PickyMemoryDreamingStatus: Equatable {
    case neverRun
    /// `suggestions`: how many wait for review while the cleanup runs.
    case running(conversations: Int, suggestions: Int)
    case pending(count: Int, summary: String)
    case undoable(text: String)
    case undone(text: String)
    case lastRun(text: String)
    case failed(text: String)

    static func of(_ state: PickyMemoryDreamingState) -> PickyMemoryDreamingStatus {
        if let running = state.running { return .running(conversations: running.sessionCount, suggestions: state.proposal?.changes.count ?? 0) }
        if let proposal = state.proposal, !proposal.changes.isEmpty {
            return .pending(count: proposal.changes.count, summary: summary(of: proposal.changes))
        }
        // The latest event wins: a run that failed after an applied batch must not hide behind that batch.
        // ISO 8601 UTC timestamps from the daemon compare in time order as strings.
        let runAt = state.lastRun?.finishedAt ?? ""
        if let undone = state.lastUndo, undone.at >= runAt, undone.at >= (state.undo?.appliedAt ?? "") {
            return .undone(text: undone.skipped > 0
                ? L10n.t("hub.memory.dreaming.status.undonePartial", undone.skipped)
                : L10n.t("hub.memory.dreaming.status.undone"))
        }
        if let undo = state.undo, !Self.isLaterOutcome(state.lastRun, than: undo) {
            let key = undo.source == "auto" ? "hub.memory.dreaming.status.autoApplied" : "hub.memory.dreaming.status.applied"
            return .undoable(text: L10n.t(key, undo.changeCount, displayDate(undo.appliedAt)))
        }
        guard let lastRun = state.lastRun else { return .neverRun }
        let date = displayDate(lastRun.finishedAt)
        switch lastRun.outcome {
        case "failed":
            return .failed(text: L10n.t("hub.memory.dreaming.status.failed", displayDate(lastRun.finishedAt), lastRun.errorMessage ?? ""))
        case "cancelled":
            return .lastRun(text: L10n.t("hub.memory.dreaming.status.cancelled", date))
        case "noChanges":
            return .lastRun(text: L10n.t("hub.memory.dreaming.status.noChanges", date))
        default:
            // Its proposal was discarded, or the batch it applied was undone.
            return .lastRun(text: L10n.t("hub.memory.dreaming.status.lastRun", date))
        }
    }

    /// A run that ended after the batch without applying anything of its own (an applying run ends just after its batch).
    private static func isLaterOutcome(_ run: PickyMemoryDreamLastRun?, than undo: PickyMemoryDreamUndo) -> Bool {
        guard let run, run.finishedAt > undo.appliedAt else { return false }
        return ["failed", "cancelled", "noChanges"].contains(run.outcome)
    }

    /// "Merge 2 · Rewrite 1 · New 1", in a fixed order.
    static func summary(of changes: [PickyMemoryDreamChange]) -> String {
        let order: [PickyMemoryDreamChangeKind] = [.merge, .update, .add, .move, .delete, .redact]
        return order.compactMap { kind in
            let count = changes.filter { $0.changeKind == kind }.count
            return count > 0 ? "\(kind.title) \(count)" : nil
        }
        .joined(separator: " · ")
    }

    static func displayDate(_ iso: String) -> String {
        let parser = ISO8601DateFormatter()
        parser.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let date = parser.date(from: iso) ?? ISO8601DateFormatter().date(from: iso)
        guard let date else { return iso }
        return date.formatted(.dateTime.month(.abbreviated).day().hour().minute().locale(LocaleManager.nonisolatedEffectiveLocale))
    }
}

/// What an open review shows. It keeps to the suggestions it was opened with: a cleanup that finishes meanwhile may
/// add some, and those must not be applied or thrown away with the ones the user read.
struct PickyMemoryDreamReview: Equatable {
    /// The opened suggestions as they are now. One that a later cleanup replaced is left out.
    let changes: [PickyMemoryDreamChange]
    /// Suggestions that arrived since.
    let newCount: Int
    /// The daemon refuses to apply or discard while a cleanup runs.
    let isCleanupRunning: Bool

    static func of(_ opened: PickyMemoryDreamProposal, in state: PickyMemoryDreamingState?) -> PickyMemoryDreamReview {
        let isRunning = state?.running != nil
        guard let live = state?.proposal else { return PickyMemoryDreamReview(changes: opened.changes, newCount: 0, isCleanupRunning: isRunning) }
        let openedIDs = Set(opened.changes.map(\.id))
        let shown = live.changes.filter { openedIDs.contains($0.id) }
        return PickyMemoryDreamReview(changes: shown, newCount: live.changes.count - shown.count, isCleanupRunning: isRunning)
    }
}

extension PickyMemoryDreamChangeKind {
    var title: String {
        switch self {
        case .merge: L10n.t("hub.memory.dreaming.kind.merge")
        case .update: L10n.t("hub.memory.dreaming.kind.update")
        case .add: L10n.t("hub.memory.dreaming.kind.add")
        case .move: L10n.t("hub.memory.dreaming.kind.move")
        case .delete: L10n.t("hub.memory.dreaming.kind.delete")
        case .redact: L10n.t("hub.memory.dreaming.kind.redact")
        }
    }
}

@MainActor
final class PickyHubMemoryDreamingViewModel: ObservableObject {
    @Published private(set) var state: PickyMemoryDreamingState?
    @Published private(set) var isSending = false
    @Published var feedback: PickyHubMemoryViewModel.Feedback?

    private let client: any PickyAgentClient
    /// Called after a change to the memories themselves (apply, undo, or a cleanup that applied something).
    var onMemoriesChanged: () async -> Void = {}
    /// A memory as the page's list has it now, for its current locks.
    var currentEntry: (String) -> PickyMemoryEntry? = { _ in nil }

    init(client: any PickyAgentClient, state: PickyMemoryDreamingState? = nil) {
        self.client = client
        self.state = state
    }

    var status: PickyMemoryDreamingStatus? { state.map(PickyMemoryDreamingStatus.of) }

    /// Follows broadcasts while the tab is visible. Returns when the view's task is cancelled.
    func observe() async {
        let stream = client.events
        await refresh()
        for await clientEvent in stream {
            guard case .protocolEvent(let envelope) = clientEvent,
                  case .memoryDreamingState(let event) = envelope.event,
                  event.commandId == nil else { continue }
            await accept(event.state)
        }
    }

    func refresh() async {
        _ = await send(PickyCommandEnvelope(type: .getMemoryDreaming))
    }

    func setEnabled(_ enabled: Bool) async {
        feedback = nil
        _ = await send(PickyCommandEnvelope(type: .setMemoryDreamingEnabled, enabled: enabled))
    }

    func runNow() async {
        feedback = nil
        _ = await send(PickyCommandEnvelope(type: .runMemoryDreaming))
    }

    func cancel() async {
        _ = await send(PickyCommandEnvelope(type: .cancelMemoryDreaming))
    }

    /// Returns true when the proposal was handled, so the review dialog can close.
    func apply(_ proposal: PickyMemoryDreamProposal, changeIDs: [String]) async -> Bool {
        feedback = nil
        let earlierBatch = state?.undo?.backupId
        guard let state = await send(PickyCommandEnvelope(type: .applyMemoryDreamingProposal, proposalId: proposal.id, changeIds: changeIDs)) else { return false }
        // With nothing applied, `undo` is still the batch before.
        let applied = state.undo?.backupId != earlierBatch ? state.undo?.changeCount ?? 0 : 0
        let notApplied = changeIDs.count - applied
        // The status line already names the applied batch; only what it leaves out is said here.
        if notApplied > 0 {
            feedback = .init(message: L10n.t("hub.memory.dreaming.feedback.notApplied", notApplied), isError: false)
        }
        await onMemoriesChanged()
        return true
    }

    func discard(_ proposal: PickyMemoryDreamProposal) async -> Bool {
        feedback = nil
        return await send(PickyCommandEnvelope(type: .discardMemoryDreamingProposal, proposalId: proposal.id)) != nil
    }

    func undo() async {
        guard let backupID = state?.undo?.backupId else { return }
        feedback = nil
        if await send(PickyCommandEnvelope(type: .undoMemoryDreaming, backupId: backupID)) != nil {
            await onMemoriesChanged()
        }
    }

    // MARK: Rules and locks

    /// Saves feedback as a cleanup rule. Returns the saved rule, or nil with the error shown.
    func addRule(_ text: String, origin: String? = nil) async -> PickyMemoryDreamRule? {
        feedback = nil
        let known = Set((state?.rules ?? []).map(\.id))
        guard let state = await send(PickyCommandEnvelope(type: .addMemoryDreamingRule, text: text, title: origin)) else { return nil }
        return (state.rules ?? []).last { !known.contains($0.id) }
    }

    func updateRule(_ rule: PickyMemoryDreamRule, text: String) async -> Bool {
        feedback = nil
        var command = PickyCommandEnvelope(type: .updateMemoryDreamingRule, text: text)
        command.ruleId = rule.id
        return await send(command) != nil
    }

    func removeRule(_ rule: PickyMemoryDreamRule) async {
        feedback = nil
        var command = PickyCommandEnvelope(type: .removeMemoryDreamingRule)
        command.ruleId = rule.id
        _ = await send(command)
    }

    /// Turns one cleanup lock on or off for every memory a suggestion would change, keeping their other locks, then
    /// reads the state again: the daemon marks the suggestion locked or frees it.
    func setLock(_ kind: PickyMemoryLockKind, for change: PickyMemoryDreamChange, to isOn: Bool) async {
        feedback = nil
        var failure: PickyMemoryClient.Failure?
        for entry in change.removes {
            // The list knows the locks as they are now; the stored suggestion only as they were when it was made.
            var locks = currentEntry(entry.memoryId).map { $0.locks ?? PickyMemoryLocks() } ?? entry.locks ?? PickyMemoryLocks()
            locks[kind] = isOn
            if case .failure(let error) = await PickyMemoryClient.setLocks(locks, memoryID: entry.memoryId, client: client) {
                failure = error
                break
            }
        }
        await onMemoriesChanged()
        await refresh()
        if let failure {
            feedback = .init(message: L10n.t("hub.memory.locks.error", PickyHubMemoryViewModel.message(for: failure)), isError: true)
        }
    }

    /// Sends one cleanup command and adopts the state it answers with. Nil on failure, with the error shown.
    private func send(_ command: PickyCommandEnvelope) async -> PickyMemoryDreamingState? {
        isSending = true
        defer { isSending = false }
        let result = await PickyMemoryClient.request(command, client: client, timeoutNanoseconds: 30_000_000_000) { (event, commandID) -> PickyMemoryDreamingStateEvent? in
            guard case .memoryDreamingState(let result) = event, result.commandId == commandID else { return nil }
            return result
        }
        switch result {
        case .success(let event):
            await accept(event.state)
            guard event.ok else {
                feedback = .init(message: L10n.t("hub.memory.dreaming.error", event.errorMessage ?? ""), isError: true)
                return nil
            }
            return event.state
        case .failure(let failure):
            feedback = .init(message: L10n.t("hub.memory.dreaming.error", PickyHubMemoryViewModel.message(for: failure)), isError: true)
            return nil
        }
    }

    private func accept(_ next: PickyMemoryDreamingState) async {
        let previous = state
        state = next
        // A cleanup that just finished and changed memories on its own: reload the list below.
        if let previous, previous.running != nil, next.running == nil, next.undo != previous.undo, next.undo?.source == "auto" {
            await onMemoriesChanged()
        }
    }
}
