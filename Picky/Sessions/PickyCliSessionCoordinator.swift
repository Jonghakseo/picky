//
//  PickyCliSessionCoordinator.swift
//  Picky
//
//  Owns what the `picky` CLI still asks the app to do with a Pickle session:
//  answering `pickleBridgeRequested`, and routing a display-name change to the
//  daemon that owns the session. The Pickle commands that do not need the app
//  (list, show, steer, follow-up, abort, notifications, whoami) are answered by
//  the daemon that holds the Pickle, through the Host.
//
//  It is deliberately not part of `PickyAgentClientRouter`. The router owns
//  transport, child lifecycle, and projection ownership; this owns the CLI
//  session contract and reaches the router only through `PickyCliSessionHost`.
//

import Foundation

/// What the owning daemon actually persisted for a rename, as it reported it.
/// `revision` is absent when the owner does not publish one.
struct PickyRenameCommit: Equatable {
    let session: PickyAgentSession
    let revision: Int?
}

/// Single rename path shared by the CLI bridge and the app's own title editing,
/// so a Pickle's display name is always written by its owning daemon and never
/// by a steered `/name` message.
@MainActor
protocol PickyPickleTitleRenaming: AnyObject {
    /// Returns the session the owning daemon committed. Throws when the owner
    /// is unavailable, rejects the rename, or the commit cannot be confirmed
    /// in the app's own projection.
    @discardableResult
    func renamePickleTitle(sessionId: String, title: String) async throws -> PickyAgentSession?
}

enum PickyCliSessionError: LocalizedError, Equatable {
    case invalidPickleTitle(reason: String)
    case renameOwnerUnavailable(sessionId: String)
    case renameOutcomeUnconfirmed(sessionId: String)
    case cliCallerNotProjected(sessionId: String)

    var errorDescription: String? {
        switch self {
        case .invalidPickleTitle(let reason): reason
        case .renameOwnerUnavailable(let sessionId):
            "Pickle \(sessionId) is starting or stopping its runtime. Try the rename again in a moment."
        case .renameOutcomeUnconfirmed(let sessionId):
            "The rename result is unconfirmed for Pickle \(sessionId). Check its name before retrying. If session actions remain blocked, reopen Picky."
        case .cliCallerNotProjected(let sessionId): "Picky does not have a Pickle for session \(sessionId) yet."
        }
    }
}

/// The transport, ownership, and projection facts this coordinator needs. The
/// router supplies them; nothing here reaches back into child lifecycle state
/// directly.
@MainActor
protocol PickyCliSessionHost: AnyObject {
    var primaryClient: PickyAgentClient { get }
    var asyncOwnerControl: PickyAsyncOwnerControlCoordinator { get }
    var dockGroupsManager: ((PickyDockGroupManagementRequest) async throws -> [PickyDockGroupPayload])? { get }
    var completionNotificationCoordinator: PickyCompletionNotificationCoordinator? { get }

    func pickleSessionSummary(id: String) -> PickyAgentSession?
    func sendAwaitingError(
        _ command: PickyCommandEnvelope,
        timeout: TimeInterval,
        requireAcknowledgement: Bool,
        on targetClient: PickyAgentClient?
    ) async throws -> PickyErrorEvent?
    func sendAfterCapabilityRegistration(_ command: PickyCommandEnvelope, on client: PickyAgentClient) async throws
    func completePickleBridge(
        _ request: PickyPickleBridgeRequest,
        on responseClient: PickyAgentClient,
        sessions: [PickyAgentSession]?,
        groups: [PickyDockGroupPayload]?,
        session: PickyAgentSession?,
        delivered: Bool?,
        errorMessage: String?
    ) async
}

@MainActor
final class PickyCliSessionCoordinator: PickyPickleTitleRenaming {
    weak var host: PickyCliSessionHost?

    /// Latest projection revision the app has applied for a session. A rename
    /// is confirmed against this ordering, so a second rename arriving first
    /// still settles the earlier one instead of waiting for text that will
    /// never be shown.
    var projectedSessionRevisionProvider: ((String) -> Int?)?

    /// Inner budgets for rename. Their sum stays below the daemon's bridge
    /// request timeout so the app answers before the CLI gives up and the
    /// caller never sees a bare transport timeout.
    var renameAcknowledgementTimeout: TimeInterval = 4
    var renameProjectionTimeout: TimeInterval = 3

    /// Correlated owner replies for in-flight rename commands.
    private var pendingRenameCommitHandlers: [String: (PickyRenameCommit) -> Void] = [:]
    /// Waiters parked until the app's own projection catches up with a rename
    /// the owner already committed.
    private var renameWaiters: [String: [UUID: (target: PickyRenameCommit, continuation: CheckedContinuation<Void, Never>)]] = [:]

    // MARK: - Bridge requests

    func handleBridgeRequest(_ request: PickyPickleBridgeRequest, responseClient: PickyAgentClient) async {
        do {
            guard let host else { throw PickyAgentClientRouterError.routerUnavailable }
            switch request.operation {
            case .manageGroups:
                guard let action = request.groupAction,
                      let manager = host.dockGroupsManager else {
                    throw PickyAgentClientRouterError.invalidBridgeRequest
                }
                let groups = try await manager(PickyDockGroupManagementRequest(
                    action: action,
                    groupId: request.groupId,
                    name: request.name,
                    sessionIds: request.sessionIds ?? [],
                    archiveMode: request.archiveMode
                ))
                await complete(request, on: responseClient, groups: groups)
            case .notifyMainOfPickleCompletion:
                // New children provide a durable completion envelope. The app
                // chooses destination before any primary-agent prompt is sent.
                let projectedSession = request.sessionId.flatMap { host.pickleSessionSummary(id: $0) }
                if let envelope = request.completionEnvelope(projectedSession: projectedSession),
                   let coordinator = host.completionNotificationCoordinator {
                    _ = try await coordinator.route(envelope)
                    await complete(request, on: responseClient, delivered: true)
                    return
                }
                // Retain a narrow transport fallback for router clients that
                // predate the app-owned coordinator. Installed apps always
                // configure it during launch.
                guard let sessionId = request.sessionId, let prompt = request.prompt else { throw PickyAgentClientRouterError.invalidBridgeRequest }
                try await host.sendAfterCapabilityRegistration(PickyCommandEnvelope(
                    type: .notifyMainOfPickleCompletion,
                    sessionId: sessionId,
                    cwd: request.cwd,
                    prompt: prompt
                ), on: host.primaryClient)
                await complete(request, on: responseClient, delivered: true)
            }
        } catch {
            await complete(request, on: responseClient, errorMessage: error.localizedDescription)
        }
    }

    private func complete(
        _ request: PickyPickleBridgeRequest,
        on responseClient: PickyAgentClient,
        sessions: [PickyAgentSession]? = nil,
        groups: [PickyDockGroupPayload]? = nil,
        session: PickyAgentSession? = nil,
        delivered: Bool? = nil,
        errorMessage: String? = nil
    ) async {
        await host?.completePickleBridge(
            request,
            on: responseClient,
            sessions: sessions,
            groups: groups,
            session: session,
            delivered: delivered,
            errorMessage: errorMessage
        )
    }

    // MARK: - Owner replies

    /// Correlated owner traffic: the session a rename committed, as the owner reported it.
    func observe(_ event: PickyEvent) {
        guard case .pickleSessionUpdated(let commandId, let session, let revision) = event else { return }
        pendingRenameCommitHandlers[commandId]?(PickyRenameCommit(session: session, revision: revision))
    }

    /// Called after the registry committed a projection publication.
    func projectionDidChange() {
        for sessionId in Array(renameWaiters.keys) {
            let matched = renameWaiters[sessionId]?.filter {
                hasProjectedRename(sessionId: sessionId, commit: $0.value.target)
            } ?? [:]
            guard !matched.isEmpty else { continue }
            for waiterID in matched.keys { renameWaiters[sessionId]?.removeValue(forKey: waiterID) }
            if renameWaiters[sessionId]?.isEmpty == true { renameWaiters[sessionId] = nil }
            for waiter in matched.values { waiter.continuation.resume() }
        }
    }

    // MARK: - Rename

    /// Writes a Pickle's display name through its owning daemon and returns the
    /// session exactly as that owner committed it.
    ///
    /// One route for every Pickle: `renameSession` goes to the Host, which delivers it to whichever daemon holds the
    /// session's write lease. That daemon decides whether to write in memory or to the stored file, and
    /// `renameSession` never starts a child. The daemon is also what orders this write against a delete or a runtime
    /// release another client sends for the same session, so the app keeps no lock of its own. What it keeps is the
    /// refusal while its own async restore, release, or deletion is in flight (a rename between
    /// `prepareRuntimeRelease` and `commitRuntimeRelease` would write under a release that is about to commit).
    ///
    /// There is deliberately no "same name" shortcut. Confirming the current
    /// name is what records it as user-chosen, and only the owner can decide
    /// that nothing needs to be written.
    @discardableResult
    func renamePickleTitle(sessionId: String, title: String) async throws -> PickyAgentSession? {
        guard let host else { throw PickyAgentClientRouterError.routerUnavailable }
        let normalized: String
        switch PickyPickleRenamePolicy.normalizedTitle(title) {
        case .success(let value): normalized = value
        case .failure(let rejection): throw PickyCliSessionError.invalidPickleTitle(reason: rejection.message)
        }
        guard host.pickleSessionSummary(id: sessionId) != nil else {
            throw PickyCliSessionError.cliCallerNotProjected(sessionId: sessionId)
        }
        guard !host.asyncOwnerControl.blocksInput(sessionID: sessionId) else {
            throw PickyCliSessionError.renameOwnerUnavailable(sessionId: sessionId)
        }
        let commit = try await commitRenameThroughOwner(
            PickyCommandEnvelope(type: .renameSession, sessionId: sessionId, title: normalized),
            on: host.primaryClient
        )
        try await waitForProjectedRename(sessionId: sessionId, commit: commit)
        return cliSessionSummary(commit.session)
    }

    /// `/name` typed into a Pickle conversation. It is Picky metadata, so it is
    /// turned into a rename here instead of being routed as input: the Host
    /// answers a steer or follow-up for a stopped Pickle by starting its child
    /// again, just to change a label. The rename itself starts nothing (see
    /// `renamePickleTitle`). Returns false for anything that must follow the
    /// normal path.
    @discardableResult
    func applyTypedRenameIfNeeded(_ command: PickyCommandEnvelope) async throws -> Bool {
        guard let sessionId = command.sessionId,
              let requested = Self.typedRenameArgument(in: command),
              host?.pickleSessionSummary(id: sessionId) != nil else { return false }
        try await renamePickleTitle(sessionId: sessionId, title: requested)
        return true
    }

    /// The argument of a `/name` command, or nil when this is not one. Mirrors
    /// the daemon's `^\s*\/name(\s|$)`, so the two ends agree on what counts as
    /// a rename rather than conversation text.
    static func typedRenameArgument(in command: PickyCommandEnvelope) -> String? {
        guard command.type == .steer || command.type == .followUp, let text = command.text else { return nil }
        let isWhitespace: (Character) -> Bool = { character in
            character.unicodeScalars.allSatisfy { scalar in
                scalar.properties.generalCategory == .spaceSeparator
                    || (0x09...0x0D).contains(scalar.value)
                    || [0x2028, 0x2029, 0xFEFF].contains(scalar.value)
            }
        }
        let leading = text.drop(while: isWhitespace)
        guard leading.hasPrefix("/name") else { return nil }
        let rest = leading.dropFirst("/name".count)
        guard rest.isEmpty || rest.first.map(isWhitespace) == true else { return nil }
        return String(rest.drop { $0 == " " || $0 == "\t" })
    }

    /// Sends an owner-local rename and returns the owner's own committed
    /// result. The daemon unicasts `pickleSessionUpdated` before its ack, so
    /// the reply describes what was persisted instead of whatever the app
    /// happened to have cached.
    private func commitRenameThroughOwner(
        _ command: PickyCommandEnvelope,
        on client: PickyAgentClient
    ) async throws -> PickyRenameCommit {
        var committed: PickyRenameCommit?
        pendingRenameCommitHandlers[command.id] = { committed = $0 }
        defer { pendingRenameCommitHandlers.removeValue(forKey: command.id) }
        do {
            try await requireOwnerAcknowledgement(command, timeout: renameAcknowledgementTimeout, on: client)
        } catch {
            if Self.isDefinitiveRejection(error) { throw error }
            throw PickyCliSessionError.renameOutcomeUnconfirmed(sessionId: command.sessionId ?? "")
        }
        guard let committed else {
            throw PickyCliSessionError.renameOutcomeUnconfirmed(sessionId: command.sessionId ?? "")
        }
        return committed
    }

    /// A rejection the owner sent for this exact command is the only definitive
    /// "nothing was written" after dispatch.
    private static func isDefinitiveRejection(_ error: Error) -> Bool {
        if case .bridgeCommandRejected = error as? PickyAgentClientRouterError { return true }
        return false
    }

    /// Sends an owner-local command and requires a positive acknowledgement.
    /// A timeout is never treated as success here: these commands decide
    /// identity and durable state.
    private func requireOwnerAcknowledgement(
        _ command: PickyCommandEnvelope,
        timeout: TimeInterval,
        on client: PickyAgentClient
    ) async throws {
        guard let host else { throw PickyAgentClientRouterError.routerUnavailable }
        if let rejection = try await host.sendAwaitingError(command, timeout: timeout, requireAcknowledgement: true, on: client) {
            throw PickyAgentClientRouterError.bridgeCommandRejected(rejection.message)
        }
    }

    /// Blocks until the app's projection reaches the revision the owner
    /// committed. A commit the app cannot observe is reported as unconfirmed:
    /// the write may be durable, but Picky must not claim a rename it is not
    /// showing.
    private func waitForProjectedRename(sessionId: String, commit: PickyRenameCommit) async throws {
        if hasProjectedRename(sessionId: sessionId, commit: commit) { return }
        let waiterID = UUID()
        let timeoutNanoseconds = UInt64(max(renameProjectionTimeout, 0) * 1_000_000_000)
        await withCheckedContinuation { continuation in
            renameWaiters[sessionId, default: [:]][waiterID] = (commit, continuation)
            // The waiter is removed before it is resumed, so whichever arrives
            // first wins and the loser is a no-op.
            Task { @MainActor [weak self] in
                try? await Task.sleep(nanoseconds: timeoutNanoseconds)
                self?.cancelRenameWaiter(sessionId: sessionId, waiterID: waiterID)
            }
        }
        guard hasProjectedRename(sessionId: sessionId, commit: commit) else {
            throw PickyCliSessionError.renameOutcomeUnconfirmed(sessionId: sessionId)
        }
    }

    /// Ordering, not text: a later rename that already superseded this one
    /// still proves the commit reached the app, while the same title at an
    /// older revision proves nothing.
    private func hasProjectedRename(sessionId: String, commit: PickyRenameCommit) -> Bool {
        guard let committedRevision = commit.revision,
              let projectedRevision = projectedSessionRevisionProvider?(sessionId) else { return false }
        return projectedRevision >= committedRevision
    }

    private func cancelRenameWaiter(sessionId: String, waiterID: UUID) {
        let waiter = renameWaiters[sessionId]?.removeValue(forKey: waiterID)
        if renameWaiters[sessionId]?.isEmpty == true { renameWaiters[sessionId] = nil }
        waiter?.continuation.resume()
    }

    /// CLI replies carry session metadata, never the message journal.
    private func cliSessionSummary(_ session: PickyAgentSession) -> PickyAgentSession {
        var summary = session
        summary.messages = []
        summary.messageJournalAvailable = false
        return summary
    }
}
