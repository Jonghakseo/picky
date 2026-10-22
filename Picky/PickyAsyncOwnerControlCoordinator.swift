import Foundation

@MainActor
final class PickyAsyncSessionControlState {
    struct Release {
        let command: PickyAsyncTaskCommand
        let intentGeneration: Int
    }
    var commands: [String: PickyAsyncTaskCommand] = [:]
    var restoring = Set<String>()
    var restores: [String: PickyCommandEnvelope] = [:]
    var stopOwners: [String: PickyAsyncControlContext] = [:]
    var stops: [String: PickyCommandEnvelope] = [:]
    var releases: [String: Release] = [:]
    var deletions: [String: Int] = [:]
    var intentGenerations: [String: Int] = [:]
    var archiveIntents: [String: String] = [:]
    var archiveModes: [String: PickyAsyncTaskCommand.ArchiveMode] = [:]
    var archiveChoices: [String: PickyAsyncControlContext] = [:]
}

@MainActor
final class PickyAsyncOwnerControlCoordinator: PickyAsyncTaskControlling {
    private weak var router: PickyAgentClientRouter?
    private let asyncControlTransport: PickyAsyncControlTransport
    private let asyncControlState = PickyAsyncSessionControlState()
    private var projectionWaiters: [UUID: AsyncStream<Void>.Continuation] = [:]

    func projectionDidChange() {
        for waiter in projectionWaiters.values { waiter.yield(()) }
    }

    init(router: PickyAgentClientRouter, transport: PickyAsyncControlTransport) {
        self.router = router
        self.asyncControlTransport = transport
    }

    func blocksInput(sessionID: String) -> Bool {
        asyncControlState.restoring.contains(sessionID) || asyncControlState.releases[sessionID] != nil
            || asyncControlState.deletions[sessionID] != nil
    }

    func beginDeletion(sessionID: String) {
        asyncControlState.deletions[sessionID, default: 0] += 1
        asyncControlState.intentGenerations[sessionID, default: 0] += 1
        asyncControlState.releases[sessionID] = nil
    }

    func endDeletion(sessionID: String) {
        let remaining = asyncControlState.deletions[sessionID, default: 0] - 1
        asyncControlState.deletions[sessionID] = remaining > 0 ? remaining : nil
    }

    func asyncControlContext(sessionID: String) async throws -> PickyAsyncControlContext {
        guard let router else { throw PickyAgentClientRouterError.routerUnavailable }
        return try await context(sessionID: sessionID, on: router.connectedClient(for: sessionID))
    }

    private func context(sessionID: String, on target: any PickyAgentClient) async throws -> PickyAsyncControlContext {
        guard let router else { throw PickyAgentClientRouterError.routerUnavailable }
        let envelope = PickyCommandEnvelope(type: .getAsyncControlContext, sessionId: sessionID)
        let reply = try await asyncControlTransport.request(envelope, source: target) {
            try await router.sendAfterCapabilityRegistration(envelope, on: target)
        }
        guard case .context(let context) = reply else { throw PickyAsyncControlError.invalidResponse }
        return context
    }

    func executeAsyncControl(_ command: PickyAsyncTaskCommand) async throws -> PickyAsyncTaskCommandResult {
        guard let router else { throw PickyAgentClientRouterError.routerUnavailable }
        let target = router.connectedClient(for: command.sessionId)
        let envelope = PickyCommandEnvelope(id: command.requestId, type: .asyncTaskCommand,
                                          sessionId: command.sessionId, command: command)
        let reply = try await asyncControlTransport.request(envelope, source: target) {
            try await router.sendAfterCapabilityRegistration(envelope, on: target)
        }
        guard case .result(let result) = reply else { throw PickyAsyncControlError.invalidResponse }
        return result
    }

    @discardableResult
    func stopAsyncWork(sessionID: String) async throws -> PickyAsyncTaskCommandResult? {
        guard let router else { throw PickyAgentClientRouterError.routerUnavailable }
        let target = router.connectedClient(for: sessionID)
        // With one connection the client does not tell owners apart; the daemon instance in its context does.
        let current = try await context(sessionID: sessionID, on: target)
        // No runtime anywhere: a child Pickle whose child is gone is held by the primary, which never runs it, so
        // nothing runs and no owner result can come. Stopping it is done; sending the stop would only end in an error.
        guard current.runtimeInstanceId != nil else { return nil }
        let retained = asyncControlState.stopOwners[sessionID]
        let sameOwner = retained?.daemonInstanceId == current.daemonInstanceId
            && retained?.runtimeInstanceId == current.runtimeInstanceId
        // Only the current stop slot advances. The transport keeps the old
        // envelope and any late settlement under its original source/owner.
        let owner = sameOwner ? retained ?? current : current
        let envelope = sameOwner ? asyncControlState.stops[sessionID] ?? PickyCommandEnvelope(type: .abort, sessionId: sessionID)
            : PickyCommandEnvelope(type: .abort, sessionId: sessionID)
        asyncControlState.stopOwners[sessionID] = owner
        asyncControlState.stops[sessionID] = envelope
        let reply = try await asyncControlTransport.request(envelope, source: target, expectedOwner: owner) {
            try await router.sendAfterCapabilityRegistration(envelope, on: target)
        }
        guard case .result(let result) = reply else { throw PickyAsyncControlError.invalidResponse }
        if asyncControlState.stops[sessionID] == envelope {
            asyncControlState.stops[sessionID] = nil
            asyncControlState.stopOwners[sessionID] = nil
        }
        try requireAsyncSettlement(result)
        return result
    }

    func archiveAsyncSession(sessionID: String, mode: PickyAsyncTaskCommand.ArchiveMode?) async throws {
        _ = try await archiveSession(sessionID: sessionID, mode: mode)
    }

    /// A user's continue/stop choice does not depend on the exact work revision.
    /// A running Pickle advances that revision while the dialog is open, so a
    /// stale owner reply refreshes the context and retries the same choice.
    private func archiveSession(sessionID: String, mode: PickyAsyncTaskCommand.ArchiveMode?) async throws -> PickyAsyncArchiveOwner {
        var attempt = 0
        while true {
            do { return try await archiveSessionOnce(sessionID: sessionID, mode: mode) }
            catch PickyAsyncControlError.outcome(.stale, let reason) where mode != nil {
                attempt += 1
                guard attempt < Self.staleArchiveChoiceAttempts else {
                    throw PickyAsyncControlError.outcome(.stale, reason: reason)
                }
            }
        }
    }

    static let staleArchiveChoiceAttempts = 3

    private func archiveSessionOnce(sessionID: String, mode: PickyAsyncTaskCommand.ArchiveMode?) async throws -> PickyAsyncArchiveOwner {
        let generation = asyncControlState.intentGenerations[sessionID, default: 0]
        let intent = asyncControlState.archiveIntents[sessionID] ?? UUID().uuidString
        asyncControlState.archiveIntents[sessionID] = intent
        let executeKey = "archive-execute:\(sessionID)"
        if let pending = asyncControlState.commands[executeKey] {
            guard mode == nil || pending.mode == mode else { throw PickyAsyncControlError.requestConflict }
            let result = try await performRetained(pending, key: executeKey)
            asyncControlState.archiveModes[sessionID] = nil
            return PickyAsyncArchiveOwner(result)
        }
        let prepareKey = "archive-prepare:\(sessionID)"
        defer {
            if asyncControlState.commands[prepareKey] == nil && asyncControlState.commands[executeKey] == nil {
                asyncControlState.archiveModes[sessionID] = nil
            }
        }
        var prepare: PickyAsyncTaskCommand
        let archiveMode: PickyAsyncTaskCommand.ArchiveMode
        if let pending = asyncControlState.commands[prepareKey] {
            guard let retainedMode = asyncControlState.archiveModes[sessionID],
                  mode == nil || mode == retainedMode else { throw PickyAsyncControlError.requestConflict }
            prepare = pending
            archiveMode = retainedMode
        } else {
            // The first attempt uses the context shown with the dialog; a stale
            // reply drops it, so retries capture the owner's current revision.
            let context: PickyAsyncControlContext
            if mode != nil, let choice = asyncControlState.archiveChoices.removeValue(forKey: sessionID) {
                context = choice
            } else {
                context = try await asyncControlContext(sessionID: sessionID)
            }
            guard generation == asyncControlState.intentGenerations[sessionID, default: 0] else {
                throw CancellationError()
            }
            if context.hasNoRuntimeOwner {
                return try await archiveWithoutRuntimeOwner(sessionID: sessionID, context: context)
            }
            if let mode {
                // A stop without provider coverage can close admission but cannot prove
                // cleanup, leaving the Pickle fenced. Retained archive is still safe.
                guard mode != .stopThenArchive || context.hasCompleteCoverage else { throw PickyAsyncControlError.unsupported }
                archiveMode = mode
            } else {
                guard context.requiresArchiveChoice == false else {
                    asyncControlState.archiveChoices[sessionID] = context
                    throw PickyAsyncControlError.archiveChoiceRequired
                }
                guard context.hasCompleteCoverage else { throw PickyAsyncControlError.unsupported }
                archiveMode = .continue
            }
            prepare = try context.command(.prepareSessionArchive)
            prepare.requireQuiescence = mode == nil ? true : nil
            asyncControlState.archiveModes[sessionID] = archiveMode
        }
        var preparedCommand = prepare
        if preparedCommand.archiveIntentId == nil { preparedCommand.archiveIntentId = intent }
        let prepared = try await performRetained(preparedCommand, key: prepareKey)
        guard generation == asyncControlState.intentGenerations[sessionID, default: 0],
              let preparationID = prepared.preparationId else { throw PickyAsyncControlError.invalidResponse }
        var execute = preparedCommand
        execute.type = .executeSessionArchive
        execute.requestId = UUID().uuidString
        execute.workRevision = prepared.workRevision
        execute.controlGeneration = prepared.controlGeneration
        execute.preparationId = preparationID
        execute.mode = archiveMode
        return PickyAsyncArchiveOwner(try await performRetained(execute, key: executeKey))
    }

    /// No runtime could be attached (for example its working folder was deleted), so nothing
    /// runs and there is no continue/stop choice. The daemon archives the record itself and
    /// asks for the choice instead if an owner attached in the meantime.
    private func archiveWithoutRuntimeOwner(sessionID: String, context: PickyAsyncControlContext) async throws -> PickyAsyncArchiveOwner {
        let envelope = PickyCommandEnvelope(type: .setSessionArchived, sessionId: sessionID, archived: true)
        do {
            // The daemon retries attaching an owner first, which can wait for provider coverage.
            try await legacyCommand(envelope, timeout: TimeInterval(asyncControlTransport.timeoutNanoseconds) / 1_000_000_000)
        } catch PickyAgentClientRouterError.bridgeCommandRejected(let message) where message.hasPrefix("Archive choice required") {
            throw PickyAsyncControlError.archiveChoiceRequired
        }
        return PickyAsyncArchiveOwner(daemonInstanceId: context.daemonInstanceId, runtimeInstanceId: nil, requestId: envelope.id)
    }

    /// Called synchronously at the user's undo action, before any suspended work.
    func invalidateAsyncArchiveIntent(sessionID: String) {
        asyncControlState.restoring.insert(sessionID)
        asyncControlState.intentGenerations[sessionID, default: 0] += 1
        asyncControlState.archiveIntents[sessionID] = nil
        asyncControlState.archiveChoices[sessionID] = nil
    }

    func restoreAsyncSession(sessionID: String) async throws {
        _ = try await restoreSession(sessionID: sessionID)
    }

    /// Returns the restore command's id. A restore fails after the Host has started the archived Pickle's child
    /// (the first command it sends does), so a failed one releases that child again through the archive's own
    /// release; otherwise it would run with nobody left to release it.
    private func restoreSession(sessionID: String) async throws -> String {
        do { return try await restoreSessionOnce(sessionID: sessionID) }
        catch {
            if !(error is CancellationError) {
                // The failed restore is over. The archive stands, and the release that follows an archive runs again.
                asyncControlState.restoring.remove(sessionID)
                _ = try? await releaseArchivedAsyncSession(sessionID: sessionID)
            }
            throw error
        }
    }

    /// The context read here describes the archive before the restore.
    private func restoreSessionOnce(sessionID: String) async throws -> String {
        guard let router else { throw PickyAgentClientRouterError.routerUnavailable }
        // A lost prepare reply may have committed. Resolve that exact operation
        // before querying/cancelling its token; never reopen on transport success.
        if let execute = asyncControlState.commands["archive-execute:\(sessionID)"] {
            _ = try await executeAsyncControl(execute)
            asyncControlState.commands["archive-execute:\(sessionID)"] = nil
        }
        if let release = asyncControlState.releases[sessionID] {
            _ = try await executeAsyncControl(release.command)
        }
        let context = try await asyncControlContext(sessionID: sessionID)
        let key = "release-cancel:\(sessionID)"
        if let pending = asyncControlState.commands[key] {
            _ = try await performRetained(pending, key: key)
        } else if let approval = context.releasePrepared, context.runtimeInstanceId?.isEmpty == false {
            // With no runtime, the owner was already released. The daemon's
            // unarchive resumes a fresh runtime and cancels this token itself.
            var cancel = try context.command(.cancelRuntimeRelease)
            cancel.releaseToken = approval.releaseToken
            _ = try await performRetained(cancel, key: key)
        }
        asyncControlState.releases[sessionID] = nil
        let target = router.connectedClient(for: sessionID)
        let envelope = asyncControlState.restores[sessionID] ?? PickyCommandEnvelope(type: .setSessionArchived, sessionId: sessionID, archived: false)
        asyncControlState.restores[sessionID] = envelope
        // Unarchiving a released owner resumes the Pi runtime before the ACK,
        // which routinely exceeds the default one-second wait.
        let timeout = TimeInterval(asyncControlTransport.timeoutNanoseconds) / 1_000_000_000
        if let rejection = try await router.sendAwaitingError(envelope, timeout: timeout,
                                                              requireAcknowledgement: true, on: target) {
            throw PickyAgentClientRouterError.bridgeCommandRejected(rejection.message)
        }
        asyncControlState.restores[sessionID] = nil
        asyncControlState.restoring.remove(sessionID)
        return envelope.id
    }

    func releaseArchivedAsyncSession(sessionID: String) async throws -> Bool {
        guard !asyncControlState.restoring.contains(sessionID), asyncControlState.deletions[sessionID] == nil else { return false }
        guard let router else { throw PickyAgentClientRouterError.routerUnavailable }
        let generation = asyncControlState.intentGenerations[sessionID, default: 0]
        let release: PickyAsyncSessionControlState.Release
        if let pending = asyncControlState.releases[sessionID] { release = pending }
        else {
            let context = try await asyncControlContext(sessionID: sessionID)
            // Archived without an owner: nothing runs, so the child daemon is released like a
            // finished untracked Pickle's, without an owner-approved runtime release.
            if context.hasNoRuntimeOwner {
                // Restore or delete may have started while the context was in flight.
                guard !asyncControlState.restoring.contains(sessionID), asyncControlState.deletions[sessionID] == nil,
                      generation == asyncControlState.intentGenerations[sessionID, default: 0] else { return false }
                router.releaseChild(sessionId: sessionID)
                return true
            }
            // A Pickle the primary runs has no child to release, and the primary rejects a release commit (only
            // the child that owns a session commits it). Before 2c-1 the pool found no child here and the app sent
            // nothing; sending prepare and commit would leave a release the primary never settles, and a pending
            // release refuses renames. Nothing is left to release, so this counts as released and the HUD stops asking.
            if context.runtimeReleaseIsNotHere {
                guard !asyncControlState.restoring.contains(sessionID), asyncControlState.deletions[sessionID] == nil,
                      generation == asyncControlState.intentGenerations[sessionID, default: 0] else { return false }
                return true
            }
            guard context.hasCompleteCoverage, let intent = context.archiveIntentId,
                  generation == asyncControlState.intentGenerations[sessionID, default: 0] else {
                throw PickyAsyncControlError.unsupported
            }
            var command = try context.command(.prepareRuntimeRelease)
            command.archiveIntentId = intent
            release = .init(command: command, intentGeneration: generation)
            asyncControlState.releases[sessionID] = release
        }
        let result = try await executeAsyncControl(release.command)
        if result.outcome != .settled {
            asyncControlState.releases[sessionID] = nil
            try requireAsyncSettlement(result)
        }
        let current = try await asyncControlContext(sessionID: sessionID)
        guard asyncControlState.deletions[sessionID] == nil,
              release.intentGeneration == asyncControlState.intentGenerations[sessionID, default: 0],
              current.hasCompleteCoverage, current.archiveIntentId != nil, current.runtimeInstanceId != nil,
              let approval = result.releaseApproval, current.releasePrepared == approval else { return false }
        // The child checks the approval against itself, finishes its writes, and exits; it acknowledges first.
        // What the app still owns is when to ask: the undo toast has ended, and restore and delete have not begun.
        // A child that died since the approval is not started again for this (the Host never starts one for a
        // release commit): a new child would reject the commit and stay running with nobody left to release it.
        guard !asyncControlState.restoring.contains(sessionID), asyncControlState.deletions[sessionID] == nil,
              release.intentGeneration == asyncControlState.intentGenerations[sessionID, default: 0] else { return false }
        let target = router.connectedClient(for: sessionID)
        let commit = PickyCommandEnvelope(type: .commitRuntimeRelease, sessionId: sessionID,
            releaseToken: approval.releaseToken, daemonInstanceId: approval.daemonInstanceId,
            runtimeInstanceId: approval.runtimeInstanceId)
        // Through the router, the Host holds the child's ack until its process is gone. A transport failure or a
        // missing ack throws, and a refusal returns false; either way the retained release stays, as it always did
        // when the owner could not be stopped, and nothing is released. The exception is a release that failed
        // after the child's fence: that child exits anyway, so its approval is dead and a later undo must not
        // replay it (the respawned child would reject it as stale); the next attempt starts from a fresh approval.
        let timeout = TimeInterval(asyncControlTransport.timeoutNanoseconds) / 1_000_000_000
        if let rejection = try await router.sendAwaitingError(commit, timeout: timeout, requireAcknowledgement: true, on: target) {
            if rejection.code == "runtime_release_failed" { asyncControlState.releases[sessionID] = nil }
            return false
        }
        asyncControlState.releases[sessionID] = nil
        // The child has exited. Undo or delete may have started while it was shutting down; their own
        // paths bring the child back or finish with it, so this release must not retire what they started.
        guard !asyncControlState.restoring.contains(sessionID), asyncControlState.deletions[sessionID] == nil,
              release.intentGeneration == asyncControlState.intentGenerations[sessionID, default: 0] else { return false }
        router.releaseChild(sessionId: sessionID)
        return true
    }

    func bridgeAbort(sessionID: String, tracked: Bool) async throws {
        if tracked { _ = try await stopAsyncWork(sessionID: sessionID); return }
        try await legacyCommand(PickyCommandEnvelope(type: .abort, sessionId: sessionID))
    }

    func bridgeArchive(sessionID: String, archived: Bool, mode: PickyAsyncTaskCommand.ArchiveMode?, tracked: Bool) async throws {
        if tracked {
            guard let router else { throw PickyAgentClientRouterError.routerUnavailable }
            let source = router.connectedClient(for: sessionID)
            let owner: (daemon: String, runtime: String?, request: String)
            if archived {
                let archivedBy = try await archiveSession(sessionID: sessionID, mode: mode)
                owner = (archivedBy.daemonInstanceId, archivedBy.runtimeInstanceId, archivedBy.requestId)
            } else {
                invalidateAsyncArchiveIntent(sessionID: sessionID)
                let requestID = try await restoreSession(sessionID: sessionID)
                // Restoring attaches a runtime to an archive that had none: unarchive resumes a released owner,
                // and the first context request after it reattaches a detached one. That owner, not the one read
                // before restoring, is the one this restore must still find once the projection settles.
                let restoredBy = try await context(sessionID: sessionID, on: source)
                owner = (restoredBy.daemonInstanceId, restoredBy.runtimeInstanceId, requestID)
            }
            try await waitForArchiveProjection(sessionID: sessionID, archived: archived, requestID: owner.request)
            let current = try await context(sessionID: sessionID, on: source)
            guard current.daemonInstanceId == owner.daemon, current.runtimeInstanceId == owner.runtime else {
                throw PickyAsyncControlError.outcome(.stale, reason: "archive_projection_owner_changed")
            }
            guard router.pickleSessionSummary(id: sessionID)?.archived == archived else {
                throw PickyAsyncControlError.outcome(.stale, reason: "archive_projection_changed")
            }
        } else {
            try await legacyCommand(PickyCommandEnvelope(type: .setSessionArchived, sessionId: sessionID, archiveMode: mode, archived: archived))
        }
    }

    /// Owner settlement and registry publication have independent consumers.
    /// Wait for the real publication; never manufacture an archived summary.
    private func waitForArchiveProjection(sessionID: String, archived: Bool, requestID: String) async throws {
        guard let router else { throw PickyAgentClientRouterError.routerUnavailable }
        let waiterID = UUID()
        let (updates, continuation) = AsyncStream<Void>.makeStream(bufferingPolicy: .bufferingNewest(1))
        projectionWaiters[waiterID] = continuation
        continuation.yield(())
        defer { projectionWaiters.removeValue(forKey: waiterID)?.finish() }
        let timeout = asyncControlTransport.timeoutNanoseconds
        try await withThrowingTaskGroup(of: Void.self) { group in
            group.addTask { @MainActor in
                for await _ in updates {
                    if router.pickleSessionSummary(id: sessionID)?.archived == archived { return }
                }
                throw CancellationError()
            }
            group.addTask {
                try await Task.sleep(nanoseconds: timeout)
                throw PickyAsyncControlError.pending(requestId: requestID)
            }
            defer { group.cancelAll() }
            _ = try await group.next()
        }
    }

    func sendDeletion(_ command: PickyCommandEnvelope, timeout: TimeInterval) async throws -> PickyErrorEvent? {
        guard let router, let sessionID = command.sessionId else {
            throw PickyAgentClientRouterError.invalidBridgeRequest
        }
        beginDeletion(sessionID: sessionID)
        defer { endDeletion(sessionID: sessionID) }
        // The Host sends the deletion to whoever owns the session now and never starts a retired child for it,
        // and the ack answers this command id. Reading the owner's daemon instance first would start that child.
        return try await router.sendAwaitingError(command, timeout: timeout,
            requireAcknowledgement: true, on: router.connectedClient(for: sessionID))
    }

    func deleteSession(sessionID: String, timeout: TimeInterval) async throws {
        if let error = try await sendDeletion(PickyCommandEnvelope(type: .deleteSession, sessionId: sessionID),
            timeout: timeout) {
            throw PickyAgentClientRouterError.bridgeCommandRejected(error.message)
        }
    }

    private func legacyCommand(_ command: PickyCommandEnvelope, timeout: TimeInterval = 5) async throws {
        guard let router else { throw PickyAgentClientRouterError.routerUnavailable }
        let client = router.connectedClient(for: command.sessionId)
        if let error = try await router.sendAwaitingError(command, timeout: timeout, requireAcknowledgement: true, on: client) {
            throw PickyAgentClientRouterError.bridgeCommandRejected(error.message)
        }
    }

    private func performRetained(_ command: PickyAsyncTaskCommand, key: String) async throws -> PickyAsyncTaskCommandResult {
        let retained = asyncControlState.commands[key] ?? command
        asyncControlState.commands[key] = retained
        let result = try await executeAsyncControl(retained)
        asyncControlState.commands[key] = nil
        try requireAsyncSettlement(result)
        return result
    }

    private func requireAsyncSettlement(_ result: PickyAsyncTaskCommandResult) throws {
        guard result.outcome == .settled else { throw PickyAsyncControlError.outcome(result.outcome, reason: result.reason) }
    }
}

/// Which owner an archive went through, for checking that the projection still belongs to it.
struct PickyAsyncArchiveOwner: Equatable {
    let daemonInstanceId: String
    let runtimeInstanceId: String?
    let requestId: String

    init(daemonInstanceId: String, runtimeInstanceId: String?, requestId: String) {
        self.daemonInstanceId = daemonInstanceId
        self.runtimeInstanceId = runtimeInstanceId
        self.requestId = requestId
    }

    init(_ result: PickyAsyncTaskCommandResult) {
        self.init(daemonInstanceId: result.daemonInstanceId, runtimeInstanceId: result.runtimeInstanceId, requestId: result.requestId)
    }
}
