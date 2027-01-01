import Foundation
import Combine

extension PickySessionListViewModel.SessionCard {
    var hasAsyncTracking: Bool {
        asyncWorkSummary != nil || asyncControl != nil || asyncTasks != nil || completionTickets != nil || agentCycle != nil
    }
}

/// Names the handovers below, so a refused one is only logged: nobody asked for it, and the next connection asks again.
nonisolated enum PickyArchiveHandoverCommandID {
    private static let prefix = "archive-handover-"
    static func make() -> String { "\(prefix)\(UUID().uuidString)" }
    static func owns(_ commandID: String?) -> Bool { commandID?.hasPrefix(prefix) == true }
}

/// Owns archive requests and undo timers, not session membership or task data.
@MainActor
final class PickySessionArchiveCoordinator: ObservableObject {
    enum State: Equatable {
        case choosingMode
        case pending
        case failed(PickyAsyncControlError)
        case transportFailed(String)
    }
    @Published private(set) var states: [String: State] = [:]
    private(set) var intents: [String: Bool] = [:]
    private var commandIntents: [String: (sessionID: String, archived: Bool)] = [:]
    /// Restores this app shows before their owner confirms them (`beginRestoreIntent`).
    private var restoreIntents = Set<String>()
    private var commits: [String: Task<Void, Never>] = [:]
    private var releasing = Set<String>()
    private var deleting = Set<String>()
    private var generations: [String: Int] = [:]
    /// Bumped when another client restores the Pickle, so a release attempt still in flight does not record its outcome.
    private var releaseEpochs: [String: Int] = [:]
    /// Sessions whose daemon holds no archive record: neither archived nor restored.
    private var unrecorded = Set<String>()

    func setMembership(_ sessionID: String, archived: Bool, store: any PickySessionArchiveStoring) {
        if archived {
            store.archivedSessionIDs.insert(sessionID)
            store.manuallyArchivedSessionIDs.insert(sessionID)
        } else {
            store.archivedSessionIDs.remove(sessionID)
            store.manuallyArchivedSessionIDs.remove(sessionID)
        }
    }

    func noteDaemonArchiveRecord(sessionID: String, archived: Bool?) {
        if archived == nil { unrecorded.insert(sessionID) } else { unrecorded.remove(sessionID) }
    }

    /// Tells the daemons about archives only this app remembers: the phone, the CLI, and the archive cleanup go by the
    /// daemon's record. Called when a bootstrap is complete. The daemon ignores a session that has a record by then, and
    /// `noteDaemonArchiveRecord` forgets one that got its record, so a handover that failed is the only one sent again.
    /// An archive still waiting for its answer does not hold it back: its answer may have died with the last connection.
    func handOverUnrecordedArchives(store: any PickySessionArchiveStoring, client: any PickyAgentClient) {
        let sessionIDs = unrecorded.intersection(store.manuallyArchivedSessionIDs)
            .filter { intents[$0] != false && !deleting.contains($0) }.sorted()
        guard !sessionIDs.isEmpty else { return }
        pickySessionLog("handing over archives without a daemon record count=\(sessionIDs.count)")
        Task { @MainActor in
            for sessionID in sessionIDs where self.unrecorded.contains(sessionID) && store.manuallyArchivedSessionIDs.contains(sessionID) {
                do {
                    try await client.send(PickyCommandEnvelope(id: PickyArchiveHandoverCommandID.make(), type: .adoptSessionArchive, sessionId: sessionID))
                } catch {
                    pickySessionLog("archive handover stopped session=\(sessionID) error=\(error.localizedDescription)")
                    return
                }
            }
        }
    }

    func sendLegacyIntent(sessionID: String, archived: Bool, client: any PickyAgentClient,
                          onFailure: @escaping @MainActor (String) -> Void) {
        let command = PickyCommandEnvelope(type: .setSessionArchived, sessionId: sessionID, archived: archived)
        intents[sessionID] = archived
        commandIntents[command.id] = (sessionID, archived)
        Task { @MainActor in
            do { try await client.send(command) }
            catch { onFailure(command.id) }
        }
    }

    /// The card moves to the dock at once; until the owner answers, an archived projection is the state before the
    /// restore, not a new archive, so it must not move the card back.
    func beginRestoreIntent(sessionID: String) {
        intents[sessionID] = false
        restoreIntents.insert(sessionID)
    }

    /// Ends this app's optimistic restore. True when it was still standing: no projection resolved it and no newer
    /// archive or deletion replaced it, so a failed restore may move the card back.
    @discardableResult func endRestoreIntent(sessionID: String) -> Bool {
        guard restoreIntents.remove(sessionID) != nil else { return false }
        if intents[sessionID] == false, !commandIntents.values.contains(where: { $0.sessionID == sessionID }) {
            intents[sessionID] = nil
        }
        return true
    }

    func clearIntent(sessionID: String) {
        restoreIntents.remove(sessionID)
        intents[sessionID] = nil
        commandIntents = commandIntents.filter { $0.value.sessionID != sessionID }
    }

    func failedIntent(commandID: String?) -> (sessionID: String, archived: Bool)? {
        guard let commandID, let intent = commandIntents.removeValue(forKey: commandID),
              intents[intent.sessionID] == intent.archived else { return nil }
        clearIntent(sessionID: intent.sessionID)
        return intent
    }

    func scheduleCommit(sessionID: String, delay: UInt64, commit: @escaping @MainActor () -> Void) {
        cancelCommit(sessionID: sessionID)
        commits[sessionID] = Task { @MainActor [weak self] in
            do { try await Task.sleep(nanoseconds: delay) } catch { return }
            guard let self, !Task.isCancelled else { return }
            self.commits[sessionID] = nil
            commit()
        }
    }
    func cancelCommit(sessionID: String) { commits.removeValue(forKey: sessionID)?.cancel() }

    /// Another client (or this app) restored the Pickle: no archive of it is pending any more, so no undo commit, retained
    /// release, or recorded archive outcome stays. A recorded outcome would stop the release of the Pickle's next archive.
    /// An archive or restore of this app that is still running settles its own state.
    func sessionRestored(sessionID: String, client: any PickyAgentClient) {
        cancelCommit(sessionID: sessionID)
        releaseEpochs[sessionID, default: 0] += 1
        if states[sessionID] != .pending { states[sessionID] = nil }
        client.asyncTaskControl?.discardRetainedArchiveState(sessionID: sessionID, sessionRemoved: false)
    }

    /// The Pickle was deleted, by another client or this app: whatever this app retained for archiving or restoring it is over.
    func sessionRemoved(sessionID: String, client: any PickyAgentClient) {
        cancelCommit(sessionID: sessionID)
        unrecorded.remove(sessionID)
        client.asyncTaskControl?.discardRetainedArchiveState(sessionID: sessionID, sessionRemoved: true)
    }
    func hasCommit(sessionID: String) -> Bool { commits[sessionID] != nil }

    func archive(sessionID: String, mode: PickyAsyncTaskCommand.ArchiveMode?, client: any PickyAgentClient) async throws {
        guard let control = client.asyncTaskControl else { throw PickyAsyncControlError.unsupported }
        let generation = generations[sessionID, default: 0]
        states[sessionID] = .pending
        do {
            try await control.archiveAsyncSession(sessionID: sessionID, mode: mode)
            guard generation == generations[sessionID, default: 0] else { throw CancellationError() }
            states[sessionID] = nil
        } catch { record(error, sessionID: sessionID); throw error }
    }

    func invalidateIntent(sessionID: String, client: any PickyAgentClient, tracked: Bool) {
        generations[sessionID, default: 0] += 1
        cancelCommit(sessionID: sessionID)
        if tracked { client.asyncTaskControl?.invalidateAsyncArchiveIntent(sessionID: sessionID) }
    }

    /// Restores a Pickle whose card already moved (`beginRestoreIntent`). `revert` runs only when the restore failed
    /// and no projection or newer archive or deletion has settled where the card belongs.
    func restoreShownSession(sessionID: String, client: any PickyAgentClient, revert: @escaping @MainActor () -> Void) {
        Task { @MainActor in
            do {
                try await restore(sessionID: sessionID, client: client)
                endRestoreIntent(sessionID: sessionID)
            } catch {
                if endRestoreIntent(sessionID: sessionID) { revert() }
            }
        }
    }

    func restore(sessionID: String, client: any PickyAgentClient) async throws {
        guard let control = client.asyncTaskControl else { throw PickyAsyncControlError.unsupported }
        states[sessionID] = .pending
        do {
            try await control.restoreAsyncSession(sessionID: sessionID)
            states[sessionID] = nil
        } catch { record(error, sessionID: sessionID); throw error }
    }

    func release(sessionID: String, client: any PickyAgentClient, retry: Bool = false,
                 onReleased: @escaping @MainActor () -> Void) {
        if retry { states[sessionID] = nil }
        guard states[sessionID] == nil, !deleting.contains(sessionID), releasing.insert(sessionID).inserted else { return }
        let epoch = releaseEpochs[sessionID, default: 0]
        Task { @MainActor in
            defer { self.releasing.remove(sessionID) }
            do {
                guard let control = client.asyncTaskControl else { throw PickyAsyncControlError.unsupported }
                if try await control.releaseArchivedAsyncSession(sessionID: sessionID) { onReleased() }
            } catch {
                // A recorded outcome stops every later release of this Pickle, so only a real failure of a standing archive
                // is recorded. Another client's restore since this attempt began bumps the epoch; a restore that lands after
                // the refusal clears the record (`sessionRestored`). A stale refusal is asked again by the next projection.
                guard epoch == self.releaseEpochs[sessionID, default: 0],
                      (error as? PickyAsyncControlError)?.isStaleRefusal != true else { return }
                self.record(error, sessionID: sessionID)
            }
        }
    }

    func requestDeleteAll(sessionIDs: [String], onDelete: (String) -> Void) {
        guard !sessionIDs.isEmpty else { return }
        pickySessionLog("delete all archived sessions count=\(sessionIDs.count)")
        for id in sessionIDs { onDelete(id) }
    }

    func releaseIfCommitted(session: PickySessionListViewModel.SessionCard, client: any PickyAgentClient,
                            childSessionReleaser: (any PickyChildSessionReleasing)?, alreadyReleased: Bool,
                            onReleased: @escaping @MainActor () -> Void) {
        guard session.hasAsyncTracking ? session.isSafeToReleaseArchivedRuntime : session.status.isTerminal else { return }
        guard !hasCommit(sessionID: session.id), !alreadyReleased, !deleting.contains(session.id) else { return }
        if session.hasAsyncTracking {
            release(sessionID: session.id, client: client, onReleased: onReleased)
            return
        }
        onReleased()
        pickySessionLog("archive-commit session=\(session.id) releasing terminal child")
        childSessionReleaser?.releaseChild(sessionId: session.id)
    }

    func requestDelete(sessionID: String, client: any PickyAgentClient,
                       canDelete: @escaping @MainActor () -> Bool,
                       onConfirmed: @escaping @MainActor () -> Void,
                       onFailure: @escaping @MainActor (Error) -> Void) {
        guard canDelete(), deleting.insert(sessionID).inserted else { return }
        let control = client.asyncTaskControl
        control?.beginDeletion(sessionID: sessionID)
        let generation = generations[sessionID, default: 0]
        Task { @MainActor in
            defer { deleting.remove(sessionID); control?.endDeletion(sessionID: sessionID) }
            guard canDelete(), generation == generations[sessionID, default: 0] else { return }
            do {
                try await delete(sessionID: sessionID, client: client)
                if canDelete(), generation == generations[sessionID, default: 0] { onConfirmed() }
            } catch { onFailure(error) }
        }
    }

    func confirmArchive(sessionID: String, tracked: Bool, mode: PickyAsyncTaskCommand.ArchiveMode?,
                        client: any PickyAgentClient) async throws {
        if tracked { try await archive(sessionID: sessionID, mode: mode, client: client) } else if let error = try await client.sendAwaitingError(PickyCommandEnvelope(type: .setSessionArchived,
            sessionId: sessionID, archived: true), timeout: 5, requireAcknowledgement: true) {
            throw PickyAgentClientRouterError.bridgeCommandRejected(error.message)
        }
    }

    func delete(sessionID: String, client: any PickyAgentClient) async throws {
        if let rejection = try await client.sendAwaitingError(PickyCommandEnvelope(type: .deleteSession,
            sessionId: sessionID), timeout: 30, requireAcknowledgement: true) {
            throw PickyAgentClientRouterError.bridgeCommandRejected(rejection.message)
        }
    }

    func record(_ error: Error, sessionID: String) {
        if let error = error as? PickyAsyncControlError {
            states[sessionID] = error == .archiveChoiceRequired ? .choosingMode : .failed(error)
        }
        else { states[sessionID] = .transportFailed(error.localizedDescription) }
    }
}
