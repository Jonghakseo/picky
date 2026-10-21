//
//  PickyAgentClientRouter.swift
//  Picky
//
//  The Mac app's one daemon connection. Since step 2d-2b-2 it reaches the Host's
//  session endpoint, which behaves like a single daemon: it relays to the primary
//  and every Pickle child, decides which daemon owns a session, and routes every
//  command with a session id itself. The router keeps the app-side policy around
//  that connection (capability registration, queued input for a booting child,
//  respawn before a follow-up, release approval, bridge requests).
//

import Foundation

@MainActor
protocol PickyManualPickleChildSpawning: AnyObject {
    func spawnManualPickleChildClient(sessionId: String, cwd: String) async throws -> any PickyAgentClient
}

/// Lets non-router collaborators (e.g. `PickySessionListViewModel`) release a child daemon
/// without depending on the concrete router type.
@MainActor
protocol PickyChildSessionReleasing: AnyObject {
    func releaseChild(sessionId: String)
}

/// Lets the projection recovery coordinator escalate a stalled session without
/// depending on the concrete router type.
@MainActor
protocol PickyProjectionOwnerReconnecting: AnyObject {
    func reconnectProjectionOwner(sessionID: String)
}

/// Routes Picky commands through the app's one connection to the Host. The Host owns ownership and
/// routing; this class keeps the policy the app still owns: which Pickle child the pool should
/// have running, input queued for a child that is booting, and what a retired child needs before
/// a follow-up reaches it.
@MainActor
final class PickyAgentClientRouter: PickyAgentClient, PickyManualPickleChildSpawning, PickyChildSessionReleasing, PickyProjectionOwnerReconnecting, PickyPickleTitleRenaming, PickyCliSessionHost {
    /// The app's one client. It connects to the Host's session endpoint (the port the app has always
    /// configured for the daemon), so every command, event, and ask-back request travels over it.
    /// The name predates the Host: nothing here is the primary daemon any more.
    let primaryClient: PickyAgentClient
    let pool: PickyAgentDaemonPool
    private let handoffPickleSessionIdFactory: () -> String
    let permanentDeletionAcknowledgementTimeout: TimeInterval
    private let notificationPreferencesProvider: PickyNotificationPreferencesProviding
    /// The router may advertise the v2 socket dialect only when its consumer
    /// is wired to the registry-backed projection storage.
    private let supportsSessionProjectionV2: Bool
    /// How long `broadcast` waits for the Host to say how many daemons it delivered to.
    private let broadcastFanoutTimeout: TimeInterval
    /// Owns registration state and retry policy so Router only maps socket
    /// lifecycle events and commands to the appropriate transport.
    private let capabilityRegistration: PickyCapabilityRegistrationCoordinator
    private var lastProjectionOwnerReconnect: Date?
    private static let projectionOwnerReconnectDebounce: TimeInterval = 30
    /// Owner key of the one connection in the capability registration coordinator.
    private static let connectionKey = "host"
    /// Owns `picky whoami`, Pickle renames, and the rest of the CLI bridge
    /// contract. The router only lends it transport and ownership facts.
    let cliSessions = PickyCliSessionCoordinator()
    /// The loop that forwards the client's events. A new loop gets a new generation, so a superseded
    /// loop (`AsyncStream` ignores cancellation until its next event) can tell it is stale.
    private var eventTask: Task<Void, Never>?
    private var eventLoopGeneration = 0
    private var primaryConnectStarted = false
    private var knownChildSessionIds = Set<String>()
    private var bootingChildSessionIds = Set<String>()
    private var retiredChildSessionIds = Set<String>()
    /// A child session may be respawned with the same id while an old queued
    /// command drain is still unwinding. Lifecycle state for that drain must
    /// therefore be owned by a monotonically increasing child generation,
    /// rather than the mutable session-level retired set.
    private var childGenerations: [String: Int] = [:]
    private var retiredChildGenerations = Set<ChildGeneration>()
    /// Bootstrap correlation for the one connection. Pure; this router feeds it
    /// connection facts and applies its decisions.
    private var projectionBootstrap = PickyProjectionBootstrapTracker()
    /// `broadcast` callers waiting for the Host's `commandFanout`, keyed by command id.
    private var pendingFanoutHandlers: [String: (Int) -> Void] = [:]
    /// Keeps a child spawn, a delete, and a rename write from overlapping on
    /// one session id.
    let sessionOperationGate = PickySessionExclusiveOperationGate()
    private var sessionProjectionWaiters: [String: [UUID: CheckedContinuation<Void, Never>]] = [:]
    /// Commands typed against a freshly spawned Pickle before the child runtime has left
    /// `.queued`. They are drained in order once the child emits its first non-queued
    /// projection publication, avoiding early follow-up/steer sends while the Pi process is
    /// still bootstrapping.
    private var pendingChildCommands: [String: [PickyCommandEnvelope]] = [:]
    /// Commands removed from `pendingChildCommands` by a currently running
    /// drain. Keeping the not-yet-sent remainder here lets child termination
    /// fail it immediately instead of letting the drain requeue it after the
    /// child has already disappeared.
    private var activeDrainingChildCommands: [String: ChildCommandDrain] = [:]
    /// Per-command resolution callbacks keyed by `PickyCommandEnvelope.id`.
    /// Populated by `sendAwaitingError`; invoked by the event forwarder when
    /// the daemon emits a `type="error"` (rejection, non-nil argument) or
    /// `type="ack"` (success, nil argument) event whose `commandId` matches a
    /// pending registration. Cleared by the timeout race in
    /// `sendAwaitingError` if neither arrives, so this never grows
    /// unboundedly.
    let asyncControlTransport = PickyAsyncControlTransport()
    lazy var asyncOwnerControl = PickyAsyncOwnerControlCoordinator(router: self, transport: asyncControlTransport)
    private var pendingErrorHandlers: [String: (PickyErrorEvent?) -> Void] = [:]
    /// Active `events` subscribers, keyed by a per-call UUID. The HUD view
    /// model and `CompanionManager` both subscribe to the same router so
    /// outbound commands and inbound events stay consistent across the
    /// app; that requires the events stream to broadcast every event to
    /// every active subscriber instead of dropping it onto a single
    /// shared continuation (the previous behavior, which silently dropped
    /// the second subscriber on the floor).
    private var subscriberContinuations: [UUID: AsyncStream<PickyClientEvent>.Continuation] = [:]
    /// Last lifecycle event observed on the primary connection. Replayed
    /// to subscribers that attach *after* the daemon has already
    /// connected, so e.g. `CompanionManager` — which subscribes after
    /// the HUD has already kicked off `router.connect()` — still runs its
    /// `.connected` bootstrap (model list / main messages fetch) instead
    /// of staying stuck in a "loading" UI. `.connected` and
    /// `.disconnected` are the only events worth replaying: routine
    /// session/tool events past the subscription point are irrelevant by
    /// definition, and replaying them could double-process work.
    private var lastLifecycleEvent: PickyClientEvent?

    private struct ChildGeneration: Hashable {
        let sessionId: String
        let value: Int
    }

    private struct ChildCommandDrain {
        let generation: ChildGeneration
        var commands: [PickyCommandEnvelope]
    }

    /// Each access to `events` allocates a new subscriber stream, registered
    /// in `subscriberContinuations` for the lifetime of the for-await loop.
    /// `disconnect()` finishes every registered continuation so consumers
    /// terminate cleanly even though `AsyncStream` does not honor task
    /// cancellation on its own.
    var events: AsyncStream<PickyClientEvent> {
        AsyncStream { continuation in
            let id = UUID()
            // The class is `@MainActor`-isolated and `events` is only ever
            // accessed from MainActor, so the AsyncStream init closure runs
            // synchronously on the MainActor and we can register the
            // subscriber immediately. This matters — if registration were
            // deferred via a `Task` the next broadcast could land before
            // the new subscriber is wired up.
            self.subscriberContinuations[id] = continuation
            // Replay the last lifecycle event so that subscribers attaching
            // after the daemon has already connected still observe
            // `.connected` (and trigger their bootstrap handlers).
            if let lastLifecycleEvent = self.lastLifecycleEvent {
                continuation.yield(lastLifecycleEvent)
            }
            continuation.onTermination = { [weak self] _ in
                Task { @MainActor [weak self] in
                    self?.subscriberContinuations[id] = nil
                }
            }
        }
    }

    /// Fan an event out to every active `events` subscriber. Used in place
    /// of the previous single `continuation.yield` so that the HUD view
    /// model and the Picky CompanionManager can both observe the same
    /// stream of daemon events without one of them silently missing
    /// updates.
    func broadcast(_ event: PickyClientEvent) {
        // Latch lifecycle transitions so late subscribers can replay them.
        switch event {
        case .connected, .disconnected:
            lastLifecycleEvent = event
        case .protocolEvent, .sessionProjectionBootstrapCompletion, .recoverableError:
            break
        }
        for continuation in subscriberContinuations.values {
            continuation.yield(event)
        }
    }

    /// Hook the user (or PickySessionViewModel in the wiring follow-up) can subscribe to so it
    /// can mark the session as failed when its child daemon disappears. The router itself
    /// releases the cached websocket client; this closure is for additional UI signalling.
    var onChildClientReleased: ((_ sessionId: String, _ exitCode: Int32?) -> Void)?

    /// Async closure invoked when the daemon forwards an `externalEntryRequested`
    /// event from the CLI. The closure must return a fully-assembled
    /// `PickyContextPacket` (or throw). The router then ships it back to the daemon
    /// via `completeExternalEntryRequest`. Left nil during early app boot — until set,
    /// any external entry is rejected with `externalEntryProviderUnavailable`.
    var externalEntryContextProvider: ((PickyExternalEntryRequest) async throws -> PickyContextPacket)?

    /// Async closure invoked when the daemon forwards a CLI-originated PTT
    /// control request (`picky ptt press|release`). The closure should run the
    /// same app-side press/release path as the global keyboard shortcut.
    var pushToTalkControlHandler: ((PickyPushToTalkControlRequest) async throws -> Void)?

    /// Applies a local CLI settings request through app-owned settings stores.
    /// The router only owns the request/reply transport; policy and persistence
    /// remain in the app composition root.
    var pickySettingsControlHandler: ((PickySettingsRequest) async throws -> JSONValue)?

    /// `picky-debug` transport. Request completion and trace publication are debug-owned.
    private(set) lazy var debugChannel = PickyDebugRouterChannel.primaryConnection(of: self)

    /// Provides app-owned dock groups for `picky pickle-group-list` and main-agent queries.
    var dockGroupsProvider: (() async -> [PickyDockGroupPayload])?

    /// The app owns completion presentation policy. The router only supplies
    /// the child bridge transport and the primary-daemon delivery boundary.
    var completionNotificationCoordinator: PickyCompletionNotificationCoordinator?

    /// Registry-backed CLI read model. This is intentionally a read-only
    /// provider: the router never decodes or applies v2 projection mutations.
    var pickleSessionSummariesProvider: (() -> [PickyAgentSession])?

    /// Applies main-agent group mutations through the app-owned dock layout source of truth.
    var dockGroupsManager: ((PickyDockGroupManagementRequest) async throws -> [PickyDockGroupPayload])?

    /// Finalizes local deletion state after the owning child daemon has acknowledged
    /// durable deletion. The handler must not send another delete command.
    var pickleDeletionCleanupHandler: ((String) async throws -> Void)?

    /// Test-only observation hook for router acceptance. Production completion
    /// application must use the ordered `events` stream below, never this hook.
    var onSessionProjectionBootstrapCompletion: ((_ removedSessionIDs: Set<String>) -> Void)?
    /// Observation of a v2 snapshot that belongs to the current bootstrap, for the
    /// initial-loading watchdog. Projection application still flows through the public event stream.
    var onSessionProjectionSnapshotReceived: (() -> Void)?

    init(
        primaryClient: PickyAgentClient,
        pool: PickyAgentDaemonPool,
        handoffPickleSessionIdFactory: @escaping () -> String = { "session-\(UUID().uuidString)" },
        permanentDeletionAcknowledgementTimeout: TimeInterval = 30,
        notificationPreferencesProvider: PickyNotificationPreferencesProviding = PickyNotificationPreferencesStore(),
        supportsSessionProjectionV2: Bool = false,
        capabilityRegistrationTimeoutNanoseconds: UInt64 = 10_000_000_000,
        capabilityRegistrationRetryBackoffNanoseconds: UInt64 = 1_000_000_000,
        broadcastFanoutTimeout: TimeInterval = 10
    ) {
        self.capabilityRegistration = PickyCapabilityRegistrationCoordinator(
            timeoutNanoseconds: capabilityRegistrationTimeoutNanoseconds,
            retryBackoffNanoseconds: capabilityRegistrationRetryBackoffNanoseconds
        )
        self.primaryClient = primaryClient
        self.pool = pool
        self.broadcastFanoutTimeout = broadcastFanoutTimeout
        self.handoffPickleSessionIdFactory = handoffPickleSessionIdFactory
        self.permanentDeletionAcknowledgementTimeout = permanentDeletionAcknowledgementTimeout
        self.notificationPreferencesProvider = notificationPreferencesProvider
        self.supportsSessionProjectionV2 = supportsSessionProjectionV2
        cliSessions.host = self
        // When the pool learns that a child daemon exited, fail the input that was queued for it and
        // remember the Pickle as retired, so the next follow-up respawns it. The connection stays:
        // the Host keeps the card and routes to the primary until the child is back.
        pool.onChildExitAfterReady = { [weak self] sessionId, exitCode in
            guard let self else { return }
            let generation = self.currentChildGeneration(for: sessionId)
            self.failPendingChildCommands(sessionId: sessionId, generation: generation)
            self.bootingChildSessionIds.remove(sessionId)
            self.markChildSessionRetired(sessionId, generation: generation)
            self.onChildClientReleased?(sessionId, exitCode)
        }
    }

    func connect() async {
        startForwardingEvents()
        guard !primaryConnectStarted else { return }
        primaryConnectStarted = true
        await primaryClient.connect()
    }

    func submit(_ submission: PickyAgentSubmission) async throws -> PickyAgentSubmissionReceipt {
        try await primaryClient.submit(submission)
    }

    func sendAfterCapabilityRegistration(
        _ command: PickyCommandEnvelope,
        on client: PickyAgentClient
    ) async throws {
        // Only the connection the router forwards events for registers; any other client is the caller's own.
        if eventTask != nil, client === primaryClient {
            try await capabilityRegistration.waitUntilRegistered(ownerKey: Self.connectionKey)
        }
        try await client.send(command)
    }

    var asyncTaskControl: (any PickyAsyncTaskControlling)? { asyncOwnerControl }

    func renamePickleTitle(sessionId: String, title: String, callerContext: PickyCliCallerContext?) async throws -> PickyAgentSession? {
        try await cliSessions.renamePickleTitle(sessionId: sessionId, title: title, callerContext: callerContext)
    }

    func send(_ command: PickyCommandEnvelope) async throws {
        // `/name` is Picky metadata, not conversation input: routing it as a
        // steer would respawn a stopped Pickle's daemon just to set a label.
        if try await cliSessions.applyTypedRenameIfNeeded(command) { return }
        if (command.type == .followUp || command.type == .steer), let sessionID = command.sessionId,
           asyncOwnerControl.blocksInput(sessionID: sessionID) {
            throw PickyAsyncControlError.pending(requestId: sessionID)
        }
        // Completion preferences belong to the authoritative session owner.
        // Await persistence for live, retired, and primary-hosted Pickles.
        if command.type == .setNotifyMainOnCompletion || command.type == .setNotifyMacOSOnCompletion {
            guard let sessionID = command.sessionId else {
                throw PickyAgentClientRouterError.unknownChildSession(sessionId: "")
            }
            let target = try await connectedClient(for: sessionID)
            if let rejection = try await sendAwaitingError(
                command,
                requireAcknowledgement: true,
                on: target
            ) {
                throw PickyAgentClientRouterError.bridgeCommandRejected(rejection.message)
            }
            return
        }
        if command.type != .getToolHistoryDetail && enqueueIfChildIsBooting(command) { return }
        try await sendAfterCapabilityRegistration(command, on: connectedClient(for: command.sessionId, allowRespawn: command.type != .getToolHistoryDetail))
    }

    /// Completion envelopes are always consumed by the primary supervisor,
    /// even though their `sessionId` belongs to a child daemon.
    func deliverCompletionToPrimary(_ envelope: PickyCompletionNotificationEnvelope) async throws {
        let rejection = try await sendAwaitingError(
            PickyCommandEnvelope(
                type: .notifyMainOfPickleCompletion,
                sessionId: envelope.sessionID,
                title: envelope.title,
                cwd: envelope.cwd,
                prompt: envelope.prompt,
                notifyMainOnCompletion: envelope.notifyMainOnCompletion,
                notifyMacOSOnCompletion: envelope.notifyMacOSOnCompletion,
                completionId: envelope.completionId,
                status: envelope.status,
                summary: envelope.summary
            ),
            timeout: 5,
            requireAcknowledgement: true,
            on: primaryClient
        )
        if let rejection {
            throw PickyAgentClientRouterError.bridgeCommandRejected(rejection.message)
        }
    }

    /// The Host plus every child the pool holds ready. This is an upper bound: the Host's own
    /// `commandFanout` says how many daemons actually received a broadcast, and callers tighten to it.
    var broadcastTargetCount: Int {
        1 + pool.liveChildCount
    }

    /// Sends a sessionless command once and lets the Host deliver it to every live daemon. Returns
    /// the daemon count of the matching `commandFanout`, which the Host sends before any daemon can
    /// answer, so a caller never waits for a reply that was not requested. Throws when the command
    /// could not be sent, or when the Host did not say how many daemons it reached within the bound.
    func broadcast(_ command: PickyCommandEnvelope) async throws -> Int {
        let commandId = command.id
        let timeout = broadcastFanoutTimeout
        return try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Int, Error>) in
            var resolved = false
            var pending: Task<Void, Never>?
            let resolve: (Result<Int, Error>) -> Void = { result in
                guard !resolved else { return }
                resolved = true
                pending?.cancel()
                self.pendingFanoutHandlers[commandId] = nil
                continuation.resume(with: result)
            }
            // Installed before the send: the Host answers on this same socket, possibly in the same turn.
            pendingFanoutHandlers[commandId] = { resolve(.success($0)) }
            pending = Task { @MainActor in
                do {
                    try await self.sendAfterCapabilityRegistration(command, on: self.primaryClient)
                } catch {
                    resolve(.failure(error))
                    return
                }
                try? await Task.sleep(nanoseconds: UInt64(max(0, timeout) * 1_000_000_000))
                guard !Task.isCancelled else { return }
                resolve(.failure(PickyAgentClientRouterError.commandAcknowledgementTimedOut(commandId: commandId)))
            }
        }
    }

    /// Sends `command` and races the daemon's per-command `type="ack"` /
    /// `type="error"` events referencing `command.id` against a `timeout`
    /// fallback. The Host relays both to the sender connection, so we intercept
    /// them inside `startForwardingEvents` and dispatch to the per-command
    /// handler set up here.
    ///
    /// Four possible outcomes:
    ///   * Daemon emits a matching `type="ack"` event → returns `nil`
    ///     (confirmed success) as soon as the handler resolved — on
    ///     localhost this is near-immediate, well before `timeout`.
    ///   * Daemon emits a matching `type="error"` event → returns the
    ///     `PickyErrorEvent` so the caller can surface a real failure.
    ///   * Underlying `send` throws (transport dead, missing-child-endpoint,
    ///     encoding error…) → rethrows. The caller's existing `catch`
    ///     turns it into a user-visible error. Returning `nil` here would
    ///     mask a transport failure as success — exactly the silent-success
    ///     class of bug this method exists to prevent.
    ///   * Neither within `timeout` → returns `nil` (treated as success), unless
    ///     `requireAcknowledgement` is true. Strict callers, such as permanent
    ///     deletion, must never finalize local state without a positive ack.
    ///     The heuristic fallback only remains for older, non-destructive
    ///     commands during daemon version skew.
    func sendAwaitingError(
        _ command: PickyCommandEnvelope,
        timeout: TimeInterval = 1.0,
        requireAcknowledgement: Bool = false
    ) async throws -> PickyErrorEvent? {
        if command.type == .deleteSession {
            guard let sessionId = command.sessionId else {
                return try await asyncOwnerControl.sendDeletion(command, timeout: timeout)
            }
            // Deleting a session while the primary is rewriting its stored
            // metadata would race two writers for the same record.
            return try await sessionOperationGate.run(.delete, sessionID: sessionId) {
                try await asyncOwnerControl.sendDeletion(command, timeout: timeout)
            }
        }
        return try await sendAwaitingError(command, timeout: timeout, requireAcknowledgement: requireAcknowledgement, on: nil)
    }

    // Keep the protocol witness above separate from explicit-client routing.
    // A defaulted fourth argument does not satisfy the three-argument requirement.
    func sendAwaitingError(
        _ command: PickyCommandEnvelope,
        timeout: TimeInterval = 1.0,
        requireAcknowledgement: Bool = false,
        on targetClient: PickyAgentClient?
    ) async throws -> PickyErrorEvent? {
        let commandId = command.id
        // The handler MUST be installed before `send` is dispatched. agentd
        // unicasts `type="error"` rejections on the same socket during
        // command handling, so on a hot localhost connection the rejection
        // event can be forwarded through the event broker while `send` is
        // still on the call stack. Registering after `send` returns would
        // race that path: a fast rejection would be dropped on the floor
        // and `sendAwaitingError` would silently time out as if the
        // submission succeeded — the exact bug it was added to fix.
        return try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<PickyErrorEvent?, Error>) in
            // `resumed` guards the race between the error-event handler,
            // the send-failure path, and the timeout task. The router is
            // `@MainActor`-isolated so they can't actually run concurrently;
            // the flag just prevents a second arrival from double-resuming
            // the continuation, which would crash.
            var resumed = false
            let resume: (Result<PickyErrorEvent?, Error>) -> Void = { result in
                guard !resumed else { return }
                resumed = true
                self.pendingErrorHandlers[commandId] = nil
                continuation.resume(with: result)
            }
            pendingErrorHandlers[commandId] = { resume(.success($0)) }
            Task { @MainActor in
                do {
                    if let targetClient {
                        try await self.sendAfterCapabilityRegistration(command, on: targetClient)
                    } else {
                        try await self.send(command)
                    }
                } catch {
                    // Transport-level send failure — propagate it so the
                    // caller's `catch` block can surface a real error.
                    // Earlier versions resumed with `nil` here, which
                    // callers interpret as success and would re-create
                    // the silent-success bug for any websocket failure.
                    resume(.failure(error))
                    return
                }
                try? await Task.sleep(nanoseconds: UInt64(max(0, timeout) * 1_000_000_000))
                if requireAcknowledgement {
                    resume(.failure(PickyAgentClientRouterError.commandAcknowledgementTimedOut(commandId: commandId)))
                } else {
                    resume(.success(nil))
                }
            }
        }
    }

    func disconnect() {
        projectionBootstrap.invalidateBootstrap()
        eventTask?.cancel()
        eventTask = nil
        eventLoopGeneration += 1
        capabilityRegistration.discard(ownerKey: Self.connectionKey)
        primaryConnectStarted = false
        bootingChildSessionIds.removeAll()
        pendingChildCommands.removeAll()
        activeDrainingChildCommands.removeAll()
        primaryClient.disconnect()
        // Terminate every active subscriber stream so for-await loops
        // exit cleanly. AsyncStream does not honor task cancellation, so
        // forgetting this leaks consumer tasks (and hangs tests).
        for continuation in subscriberContinuations.values { continuation.finish() }
        subscriberContinuations.removeAll()
    }

    /// Returns the client responsible for a session id. There is one connection and the Host routes
    /// every command to the daemon that owns its session, so this is always the Host client.
    func client(for sessionId: String?) -> PickyAgentClient {
        primaryClient
    }

    /// Who runs a session right now, for callers that must notice the owner changing under an
    /// operation: the router's child generation moves on every spawn, and the live flag moves when
    /// the pool drops or gains the child. With one connection the client no longer tells owners apart.
    struct SessionOwnerIdentity: Equatable {
        fileprivate let childGeneration: Int
        fileprivate let hasLiveChild: Bool
    }

    func ownerIdentity(for sessionId: String) -> SessionOwnerIdentity {
        SessionOwnerIdentity(
            childGeneration: childGenerationValue(for: sessionId),
            hasLiveChild: pool.endpoint(for: sessionId) != nil && !retiredChildSessionIds.contains(sessionId)
        )
    }

    /// The Host client, after making sure a retired child can receive the command. With
    /// `allowRespawn`, a Pickle whose child was released or exited is respawned first through the
    /// pool (which asks the Host); the Host holds the command while that child starts. Without it,
    /// nothing spawns and read-only history stays with whoever owns it now.
    func connectedClient(for sessionId: String?, allowRespawn: Bool = true) async throws -> PickyAgentClient {
        guard let sessionId, allowRespawn, pool.endpoint(for: sessionId) == nil else { return primaryClient }
        if retiredChildSessionIds.contains(sessionId), let cwd = cachedCwdForRetiredChild(sessionId) {
            return try await spawnChildClient(sessionId: sessionId, cwd: cwd)
        }
        if knownChildSessionIds.contains(sessionId) || retiredChildSessionIds.contains(sessionId) {
            throw PickyAgentClientRouterError.missingChildEndpoint(sessionId: sessionId)
        }
        return primaryClient
    }

    private func cachedCwdForRetiredChild(_ sessionId: String) -> String? {
        guard let cwd = pickleSessionSummary(id: sessionId)?.cwd?.trimmingCharacters(in: .whitespacesAndNewlines), !cwd.isEmpty else { return nil }
        return cwd
    }

    private func enqueueIfChildIsBooting(_ command: PickyCommandEnvelope) -> Bool {
        guard command.type == .followUp || command.type == .steer else { return false }
        guard let sessionId = command.sessionId else { return false }
        let isChildSession = knownChildSessionIds.contains(sessionId) || pool.endpoint(for: sessionId) != nil
        guard isChildSession else { return false }
        let status = pickleSessionSummary(id: sessionId)?.status
        let isBooting = bootingChildSessionIds.contains(sessionId) || status == .queued
        guard isBooting else { return false }
        pendingChildCommands[sessionId, default: []].append(command)
        let statusText = status?.rawValue ?? "not-yet-created"
        pickyAgentRouterLog("queued child command while booting session=\(sessionId) type=\(command.type.rawValue) status=\(statusText)")
        return true
    }

    private func scheduleDrainPendingChildCommandsIfReady(for session: PickyAgentSession) {
        guard session.status != .queued else { return }
        guard pendingChildCommands[session.id]?.isEmpty == false else { return }
        guard isChildEndpointReadyOrNotBooting(sessionId: session.id) else { return }
        Task { @MainActor [weak self] in
            await self?.drainPendingChildCommands(sessionId: session.id)
        }
    }

    private func isChildEndpointReadyOrNotBooting(sessionId: String) -> Bool {
        !bootingChildSessionIds.contains(sessionId) || pool.endpoint(for: sessionId) != nil
    }

    private func drainPendingChildCommands(sessionId: String) async {
        guard let commands = pendingChildCommands.removeValue(forKey: sessionId), !commands.isEmpty else { return }
        let generation = currentChildGeneration(for: sessionId)
        activeDrainingChildCommands[sessionId] = ChildCommandDrain(generation: generation, commands: commands)
        pickyAgentRouterLog("draining child commands session=\(sessionId) count=\(commands.count)")
        var sentCount = 0
        var commandIsInFlight = false
        do {
            let client = try await connectedClient(for: sessionId)
            for command in commands {
                // Remove the command from the exit-failable remainder only
                // while it is actively being sent. A child exit during this
                // suspension fails the later commands immediately; this
                // command's send result remains authoritative.
                updateActiveDrain(sessionId: sessionId, generation: generation, commands: Array(commands.dropFirst(sentCount + 1)))
                commandIsInFlight = true
                try await sendAfterCapabilityRegistration(command, on: client)
                commandIsInFlight = false
                sentCount += 1

                // A release may have happened while `send` was suspended.
                // Check this drain's immutable generation: a same-id respawn
                // must not make the old drain look transient again.
                if isRetired(generation) || currentChildGeneration(for: sessionId) != generation {
                    clearActiveDrain(sessionId: sessionId, generation: generation)
                    return
                }
            }
            clearActiveDrain(sessionId: sessionId, generation: generation)
        } catch {
            let unsent = Array(commands.dropFirst(sentCount))
            clearActiveDrain(sessionId: sessionId, generation: generation)
            if isRetired(generation) || currentChildGeneration(for: sessionId) != generation {
                // The exit callback has already failed the active remainder.
                // Only an in-flight command was excluded from that remainder,
                // so report it here without double-notifying commands that
                // were still active when the child exited.
                if commandIsInFlight, let failedCommand = unsent.first {
                    failChildCommands([failedCommand])
                }
            } else {
                // A live child can still recover from a transient transport
                // failure, so preserve the original retry queue behavior.
                pendingChildCommands[sessionId, default: []].insert(contentsOf: unsent, at: 0)
                broadcast(.recoverableError("Failed to send queued Pickle input: \(error.localizedDescription)"))
            }
        }
    }

    /// Asks the pool (and so the Host) for a child daemon for `sessionId` rooted at `cwd`, then
    /// returns the Host client, which reaches that child through the Host's routing. A child that is
    /// already running is not spawned again.
    func spawnChildClient(sessionId: String, cwd: String) async throws -> PickyAgentClient {
        if pool.endpoint(for: sessionId) != nil {
            knownChildSessionIds.insert(sessionId)
            return primaryClient
        }
        // A spawn must not start while the primary is writing this session's
        // stored metadata: the new child would hydrate the pre-rename record.
        try sessionOperationGate.begin(.spawnChild, sessionID: sessionId)
        defer { sessionOperationGate.end(.spawnChild, sessionID: sessionId) }
        knownChildSessionIds.insert(sessionId)
        advanceChildGeneration(for: sessionId)
        retiredChildSessionIds.remove(sessionId)
        bootingChildSessionIds.insert(sessionId)
        do {
            _ = try await pool.spawnChild(sessionId: sessionId, cwd: cwd)
        } catch {
            bootingChildSessionIds.remove(sessionId)
            throw error
        }
        return primaryClient
    }

    func spawnManualPickleChildClient(sessionId: String, cwd: String) async throws -> any PickyAgentClient {
        try await spawnChildClient(sessionId: sessionId, cwd: cwd)
    }

    private func handlePickleHandoffRequest(_ request: PickyPickleHandoffRequest) async {
        let sessionId = handoffPickleSessionIdFactory()
        do {
            let preferences = notificationPreferencesProvider.notificationPreferences
            let command = try PickyPickleHandoffPolicy.creationCommand(
                for: request,
                sessionId: sessionId,
                notifyMainOnCompletion: preferences.notifyMainOnCompletionForNewPickles,
                notifyMacOSOnCompletion: preferences.notifyMacOSOnCompletionForNewPickles
            )
            let hostClient = try await spawnChildClient(sessionId: sessionId, cwd: request.cwd)
            let sessionCreated = Task { @MainActor [weak self] in
                guard let self else { throw PickyAgentClientRouterError.routerUnavailable }
                try await self.waitForSessionUpdated(sessionId: sessionId, timeoutNanoseconds: 5_000_000_000)
            }
            do {
                try await sendAfterCapabilityRegistration(command, on: hostClient)
                try await sessionCreated.value
                await completePickleHandoff(request, sessionId: sessionId)
            } catch {
                sessionCreated.cancel()
                throw error
            }
        } catch {
            releaseChild(sessionId: sessionId)
            await completePickleHandoff(request, errorMessage: error.localizedDescription)
        }
    }

    private func completePickleHandoff(_ request: PickyPickleHandoffRequest, sessionId: String? = nil, errorMessage: String? = nil) async {
        do {
            try await sendAfterCapabilityRegistration(PickyCommandEnvelope(
                type: .completePickleHandoff,
                sessionId: sessionId,
                requestId: request.requestId,
                title: request.title,
                cwd: request.cwd,
                errorMessage: errorMessage
            ), on: primaryClient)
        } catch {
            broadcast(.recoverableError("Failed to complete Pickle handoff: \(error.localizedDescription)"))
        }
    }

    private func waitForSessionUpdated(sessionId: String, timeoutNanoseconds: UInt64) async throws {
        guard pickleSessionSummary(id: sessionId) == nil else { return }
        try await withThrowingTaskGroup(of: Void.self) { group in
            group.addTask { [weak self] in
                guard let self else { throw PickyAgentClientRouterError.routerUnavailable }
                await self.waitForProjectionSession(sessionId: sessionId)
            }
            group.addTask {
                try await Task.sleep(nanoseconds: timeoutNanoseconds)
                throw PickyAgentClientRouterError.sessionCreationTimedOut(sessionId: sessionId)
            }
            defer { group.cancelAll() }
            guard try await group.next() != nil else {
                throw PickyAgentClientRouterError.sessionCreationTimedOut(sessionId: sessionId)
            }
        }
    }

    /// Marks the Pickle's child retired and asks the pool (and so the Host) to stop it. Idempotent.
    func releaseChild(sessionId: String) {
        let wasChildSession = knownChildSessionIds.contains(sessionId) || pool.endpoint(for: sessionId) != nil
        let generation = currentChildGeneration(for: sessionId)
        failPendingChildCommands(sessionId: sessionId, generation: generation)
        bootingChildSessionIds.remove(sessionId)
        if wasChildSession {
            markChildSessionRetired(sessionId, generation: generation)
        }
        pool.terminateChild(sessionId: sessionId)
    }

    func childGenerationValue(for sessionId: String) -> Int { childGenerations[sessionId, default: 0] }
    private func currentChildGeneration(for sessionId: String) -> ChildGeneration { .init(sessionId: sessionId, value: childGenerationValue(for: sessionId)) }

    private func advanceChildGeneration(for sessionId: String) {
        childGenerations[sessionId, default: 0] += 1
    }

    private func isRetired(_ generation: ChildGeneration) -> Bool {
        retiredChildGenerations.contains(generation)
    }

    private func updateActiveDrain(sessionId: String, generation: ChildGeneration, commands: [PickyCommandEnvelope]) {
        guard activeDrainingChildCommands[sessionId]?.generation == generation else { return }
        activeDrainingChildCommands[sessionId]?.commands = commands
    }

    private func clearActiveDrain(sessionId: String, generation: ChildGeneration) {
        guard activeDrainingChildCommands[sessionId]?.generation == generation else { return }
        activeDrainingChildCommands[sessionId] = nil
    }

    private func markChildSessionRetired(_ sessionId: String, generation: ChildGeneration) {
        knownChildSessionIds.remove(sessionId)
        retiredChildSessionIds.insert(sessionId)
        retiredChildGenerations.insert(generation)
    }

    private func failPendingChildCommands(sessionId: String, generation: ChildGeneration) {
        // Active commands were removed from the pending queue before the
        // drain awaited its first send. They remain ordered ahead of commands
        // that may still be pending, and must be failed through the same
        // command-specific path when the child exits. Never remove an active
        // drain owned by a same-id child that was spawned after this one.
        let activeCommands: [PickyCommandEnvelope]
        if activeDrainingChildCommands[sessionId]?.generation == generation {
            activeCommands = activeDrainingChildCommands.removeValue(forKey: sessionId)?.commands ?? []
        } else {
            activeCommands = []
        }
        let pendingCommands = pendingChildCommands.removeValue(forKey: sessionId) ?? []
        failChildCommands(activeCommands + pendingCommands)
    }

    private func failChildCommands(_ commands: [PickyCommandEnvelope]) {
        for command in commands {
            let error = PickyErrorEvent(
                code: "child_unavailable",
                message: "Pickle child runtime exited before queued input could be delivered.",
                commandId: command.id
            )
            dispatchPendingErrorHandler(error)
            broadcast(.protocolEvent(PickyEventEnvelope(
                id: UUID().uuidString,
                protocolVersion: pickyAgentProtocolVersion,
                timestamp: Date(),
                event: .error(error)
            )))
        }
    }

    /// True when a child daemon owns this session's scope, whether or not that
    /// child is still running. The primary may only write such a session's
    /// metadata through the explicit stored-rename command.
    func isChildOwnedSession(_ sessionId: String) -> Bool {
        knownChildSessionIds.contains(sessionId) || retiredChildSessionIds.contains(sessionId)
    }

    /// The client that reaches a session's child, or nil when no child daemon is
    /// currently running it. Never spawns.
    func liveChildClient(for sessionId: String) -> PickyAgentClient? {
        guard pool.endpoint(for: sessionId) != nil, !retiredChildSessionIds.contains(sessionId) else { return nil }
        return primaryClient
    }

    /// Fails unless this session currently has no child daemon in any state:
    /// booting, ready, or terminating.
    func requireNoChildRuntime(sessionId: String) throws {
        guard pool.endpoint(for: sessionId) == nil,
              !pool.activeChildSessionIds.contains(sessionId),
              !bootingChildSessionIds.contains(sessionId),
              !asyncOwnerControl.blocksInput(sessionID: sessionId) else {
            throw PickyCliSessionError.renameOwnerUnavailable(sessionId: sessionId)
        }
    }
    func cachedPickleSessionSummaries() -> [PickyAgentSession] {
        PickyPickleListProjectionPolicy.summaries(from: pickleSessionSummariesProvider?() ?? [])
    }

    func pickleSessionSummary(id: String) -> PickyAgentSession? {
        pickleSessionSummariesProvider?().first { $0.id == id }
    }

    /// Called after the registry has committed a projection publication. Only
    /// session identity crosses this boundary, so v2 state application stays
    /// entirely inside `PickyRegistrySessionProjectionStorage`.
    func sessionProjectionStorageDidChange() {
        resumeSessionProjectionWaiters()
        reconcileBootingChildSessions()
    }

    /// The registry publication is the only signal that a freshly spawned
    /// Pickle has left `.queued` and is ready for its queued input.
    private func reconcileBootingChildSessions() {
        for sessionId in Set(pendingChildCommands.keys).union(bootingChildSessionIds) {
            guard let session = pickleSessionSummary(id: sessionId) else { continue }
            if session.status != .queued, isChildEndpointReadyOrNotBooting(sessionId: sessionId) {
                bootingChildSessionIds.remove(sessionId)
            }
            scheduleDrainPendingChildCommandsIfReady(for: session)
        }
    }

    private func resumeSessionProjectionWaiters() {
        asyncOwnerControl.projectionDidChange()
        cliSessions.projectionDidChange()
        for sessionId in Array(sessionProjectionWaiters.keys) where pickleSessionSummary(id: sessionId) != nil {
            let waiters = sessionProjectionWaiters.removeValue(forKey: sessionId).map { Array($0.values) } ?? []
            for waiter in waiters { waiter.resume() }
        }
    }

    private func waitForProjectionSession(sessionId: String) async {
        let waiterID = UUID()
        await withTaskCancellationHandler(operation: {
            await withCheckedContinuation { continuation in
                if self.pickleSessionSummary(id: sessionId) != nil {
                    continuation.resume()
                    return
                }
                self.sessionProjectionWaiters[sessionId, default: [:]][waiterID] = continuation
            }
        }, onCancel: { [weak self] in
            Task { @MainActor [weak self] in
                self?.cancelSessionProjectionWaiter(sessionId: sessionId, waiterID: waiterID)
            }
        })
    }

    private func cancelSessionProjectionWaiter(sessionId: String, waiterID: UUID) {
        let waiter = sessionProjectionWaiters[sessionId]?.removeValue(forKey: waiterID)
        if sessionProjectionWaiters[sessionId]?.isEmpty == true {
            sessionProjectionWaiters[sessionId] = nil
        }
        waiter?.resume()
    }

    func completePickleBridge(
        _ request: PickyPickleBridgeRequest,
        on responseClient: PickyAgentClient,
        sessions: [PickyAgentSession]?,
        groups: [PickyDockGroupPayload]?,
        session: PickyAgentSession?,
        delivered: Bool?,
        errorMessage: String?
    ) async {
        do {
            try await sendAfterCapabilityRegistration(PickyCommandEnvelope(
                type: .completePickleBridgeRequest,
                requestId: request.requestId,
                errorMessage: errorMessage,
                sessions: sessions,
                groups: groups,
                session: session,
                delivered: delivered
            ), on: responseClient)
        } catch {
            broadcast(.recoverableError("Failed to complete Pickle bridge request: \(error.localizedDescription)"))
        }
    }

    /// Release every child the pool holds. The connection survives.
    func releaseAllChildren() {
        for sessionId in Array(pool.activeChildSessionIds) { releaseChild(sessionId: sessionId) }
    }

    private func startForwardingEvents() {
        guard eventTask == nil else { return }
        eventLoopGeneration += 1
        let generation = eventLoopGeneration
        let client = primaryClient
        capabilityRegistration.beginTrackingConnection(ownerKey: Self.connectionKey)
        eventTask = Task { [weak self] in
            for await event in client.events {
                guard let self else { return }
                // `AsyncStream` ignores task cancellation, so a superseded
                // connection's loop stays parked on its buffered events and
                // wakes up later. Without this it would register capabilities
                // on a dead client and mark the shared owner key `.registered`,
                // letting the live connection skip its own registration.
                guard !Task.isCancelled, self.eventLoopGeneration == generation else { return }
                switch event {
                case .connected:
                    await self.registerAppCapabilities(on: client)
                case .disconnected:
                    self.projectionBootstrap.invalidateBootstrap()
                    self.capabilityRegistration.connectionDidDisconnect(ownerKey: Self.connectionKey)
                case .protocolEvent, .sessionProjectionBootstrapCompletion, .recoverableError:
                    break
                }
                if case .protocolEvent(let envelope) = event {
                    switch self.handleSessionProjectionBootstrapEvent(envelope.event) {
                    case .consume:
                        continue
                    case .forwardAcceptedCompletion(let completion):
                        if case .sessionProjectionBootstrapCompletion(let removedSessionIDs) = completion {
                            self.onSessionProjectionBootstrapCompletion?(removedSessionIDs)
                        }
                        self.broadcast(completion)
                        continue
                    case .forwardOriginal:
                        break
                    }
                    self.asyncControlTransport.receive(envelope.event, source: client)
                    // Dispatch `type="error"` rejections and `type="ack"`
                    // confirmations to any `sendAwaitingError` caller blocked on
                    // this commandId. The event still falls through to the
                    // regular fanout so subscribers (HUD viewModel) can also
                    // react if they want to.
                    if case .error(let errorEvent) = envelope.event {
                        if let message = self.capabilityRegistration.handleRegistrationFailure(errorEvent, on: client, ownerKey: Self.connectionKey) {
                            self.broadcast(.recoverableError(message))
                        }
                        self.dispatchPendingErrorHandler(errorEvent)
                    }
                    if case .ack(let ackEvent) = envelope.event {
                        self.dispatchPendingAckHandler(ackEvent)
                    }
                    if case .commandFanout(let fanout) = envelope.event {
                        self.pendingFanoutHandlers[fanout.commandId]?(fanout.daemonCount)
                    }
                    // Correlated owner replies for CLI-owned commands, including
                    // a rename the owner committed.
                    self.cliSessions.observe(envelope.event)
                    switch envelope.event {
                    case .pickleHandoffRequested(let request):
                        Task { @MainActor [weak self] in
                            await self?.handlePickleHandoffRequest(request)
                        }
                        continue
                    case .externalEntryRequested(let request):
                        Task { @MainActor [weak self] in
                            await self?.handleExternalEntryRequest(request)
                        }
                        continue
                    case .pushToTalkControlRequested(let request):
                        Task { @MainActor [weak self] in
                            await self?.handlePushToTalkControlRequest(request)
                        }
                        continue
                    case .pickySettingsRequested(let request):
                        Task { @MainActor [weak self] in
                            await self?.handlePickySettingsRequest(request)
                        }
                        continue
                    case .debugAppRequested(let request):
                        Task { @MainActor [weak self] in await self?.debugChannel.handle(request) }
                        continue
                    case .dockGroupsRequested(let requestId):
                        Task { @MainActor [weak self] in
                            await self?.handleDockGroupsRequest(requestId: requestId)
                        }
                        continue
                    case .pickleBridgeRequested(let request):
                        Task { @MainActor [weak self, client] in
                            await self?.cliSessions.handleBridgeRequest(request, responseClient: client)
                        }
                        continue
                    default:
                        break
                    }
                }
                self.broadcast(event)
            }
        }
    }

    private func dispatchPendingErrorHandler(_ error: PickyErrorEvent) {
        guard let commandId = error.commandId,
              let handler = pendingErrorHandlers[commandId] else { return }
        handler(error)
    }

    /// Resolves a pending `sendAwaitingError` as confirmed success (nil error)
    /// the moment the daemon acknowledges the command, instead of waiting out
    /// the heuristic timeout.
    private func dispatchPendingAckHandler(_ ack: PickyAckEvent) {
        guard let handler = pendingErrorHandlers[ack.commandId] else { return }
        handler(nil)
    }

    func registerAppCapabilities(on client: PickyAgentClient) async {
        let ownerKey = Self.connectionKey
        // `debugControl` carries `picky-debug` app actions and trace publication.
        var capabilities = ["pickleHandoff", "pickleBridge", "externalEntry", "pushToTalkControl", "settingsControl", "debugControl"]
        if supportsSessionProjectionV2 {
            capabilities.append("sessionProjectionV2")
        }
        // Declaring the profile explicitly keeps the daemon's macOS-only
        // broadcast gate off capability inference, which exists only for app
        // builds that predate this field.
        let command = PickyCommandEnvelope(
            type: .registerAppCapabilities,
            capabilities: capabilities,
            profile: .desktop
        )
        if supportsSessionProjectionV2 {
            projectionBootstrap.beginBootstrap(bootstrapID: command.id)
        }
        capabilityRegistration.beginRegistration(ownerKey: ownerKey, commandID: command.id)
        do {
            // This is intentionally the sole bypass of the connection gate.
            // Returning from WebSocket send preserves frame order, so queued
            // commands can only follow this registration frame.
            try await client.send(command)
            capabilityRegistration.completeRegistration(ownerKey: ownerKey)
        } catch {
            // A transport failure is already the client's own reconnect trigger,
            // so re-arm the gate and let the next `.connected` re-register
            // rather than racing the transport with a second reconnect loop.
            pickyAgentRouterLog("capability registration send failed owner=\(ownerKey) error=\(error.localizedDescription)")
            capabilityRegistration.registrationSendFailed(ownerKey: ownerKey)
        }
    }

    private func handleExternalEntryRequest(_ request: PickyExternalEntryRequest) async {
        do {
            guard let provider = externalEntryContextProvider else {
                throw PickyAgentClientRouterError.externalEntryProviderUnavailable
            }
            let context = try await provider(request)
            try await sendAfterCapabilityRegistration(PickyCommandEnvelope(
                type: .completeExternalEntryRequest,
                context: context,
                requestId: request.requestId
            ), on: primaryClient)
        } catch {
            try? await sendAfterCapabilityRegistration(PickyCommandEnvelope(
                type: .completeExternalEntryRequest,
                requestId: request.requestId,
                errorMessage: error.localizedDescription
            ), on: primaryClient)
        }
    }

    private func handleDockGroupsRequest(requestId: String) async {
        let groups = await dockGroupsProvider?() ?? []
        try? await sendAfterCapabilityRegistration(PickyCommandEnvelope(
            type: .completeDockGroupsRequest,
            requestId: requestId,
            groups: groups
        ), on: primaryClient)
    }

    private func handlePushToTalkControlRequest(_ request: PickyPushToTalkControlRequest) async {
        do {
            guard let handler = pushToTalkControlHandler else {
                throw PickyAgentClientRouterError.pushToTalkControlHandlerUnavailable
            }
            try await handler(request)
            try await sendAfterCapabilityRegistration(PickyCommandEnvelope(
                type: .completePushToTalkControlRequest,
                requestId: request.requestId
            ), on: primaryClient)
        } catch {
            try? await sendAfterCapabilityRegistration(PickyCommandEnvelope(
                type: .completePushToTalkControlRequest,
                requestId: request.requestId,
                errorMessage: error.localizedDescription
            ), on: primaryClient)
        }
    }

    private func handlePickySettingsRequest(_ request: PickySettingsRequest) async {
        do {
            guard let handler = pickySettingsControlHandler else {
                throw PickyAgentClientRouterError.pickySettingsControlHandlerUnavailable
            }
            let result = try await handler(request)
            try await sendAfterCapabilityRegistration(PickyCommandEnvelope(
                type: .completePickySettingsRequest,
                requestId: request.requestId,
                result: result
            ), on: primaryClient)
        } catch {
            let exposureError = error as? PickySettingsCLIExposureError
            try? await sendAfterCapabilityRegistration(PickyCommandEnvelope(
                type: .completePickySettingsRequest,
                requestId: request.requestId,
                errorMessage: exposureError?.message ?? error.localizedDescription,
                errorCode: exposureError?.code
            ), on: primaryClient)
        }
    }

    private enum ProjectionBootstrapEventDisposition {
        case forwardOriginal
        case consume
        case forwardAcceptedCompletion(PickyClientEvent)
    }

    /// Validates correlation synchronously, then forwards an accepted
    /// completion through the same subscriber stream that carries snapshots.
    /// This preserves daemon frame order at the ViewModel application seam.
    private func handleSessionProjectionBootstrapEvent(_ event: PickyEvent) -> ProjectionBootstrapEventDisposition {
        switch event {
        case .sessionProjectionSnapshot(let snapshot):
            switch projectionBootstrap.recordSnapshot(sessionID: snapshot.sessionId, epoch: snapshot.epoch) {
            case .accepted:
                if pool.endpoint(for: snapshot.sessionId) != nil { bootingChildSessionIds.remove(snapshot.sessionId) }
                onSessionProjectionSnapshotReceived?()
            case .epochMismatch:
                logDiscardedProjectionBootstrapCompletion(reason: "snapshot epoch mismatch")
            case .noCurrentBootstrap:
                break
            }
            return .forwardOriginal
        case .sessionProjectionBootstrapComplete(let completion):
            switch projectionBootstrap.acceptCompletion(
                bootstrapID: completion.bootstrapId,
                epoch: completion.epoch,
                membership: Set(completion.sessionIds),
                partial: completion.partial
            ) {
            case .discard(let reason):
                logDiscardedProjectionBootstrapCompletion(reason: reason)
                return .consume
            case .partial:
                // The Host could not hear from every daemon, so its list may omit live sessions.
                pickyAgentRouterLog("projection bootstrap completion is partial: nothing is pruned")
                return .consume
            case .reconcile(let removedSessionIDs):
                return .forwardAcceptedCompletion(.sessionProjectionBootstrapCompletion(removedSessionIDs: removedSessionIDs))
            }
        default:
            return .forwardOriginal
        }
    }

    private func logDiscardedProjectionBootstrapCompletion(reason: String) {
        PickyLog.notice(.agentClient, prefix: "🔌 Picky agent client —", message: "discarded projection bootstrap completion reason=\(reason)")
    }

    /// Drops and re-establishes the app's connection to the Host. Its bootstrap snapshots re-seed
    /// every cursor, which is the only repair that does not depend on the daemon answering a
    /// per-session recovery request. A session's owner is the Host's to decide, so the whole
    /// connection is the smallest unit that can be repaired.
    ///
    /// Debounced: one stalled session must not let a burst of sibling stalls tear the same socket
    /// down repeatedly.
    func reconnectProjectionOwner(sessionID: String) {
        let now = Date()
        if let last = lastProjectionOwnerReconnect, now.timeIntervalSince(last) < Self.projectionOwnerReconnectDebounce {
            pickyAgentRouterLog("projection reconnect debounced session=\(sessionID)")
            return
        }
        lastProjectionOwnerReconnect = now
        pickyAgentRouterLog("projection reconnect session=\(sessionID)")
        let client = primaryClient
        client.disconnect()
        Task { @MainActor in await client.connect() }
    }
}

enum PickyAgentClientRouterError: LocalizedError, Equatable {
    case missingChildEndpoint(sessionId: String)
    case sessionCreationTimedOut(sessionId: String)
    case invalidBridgeRequest
    case bridgeCommandRejected(String)
    case commandAcknowledgementTimedOut(commandId: String)
    case unknownChildSession(sessionId: String)
    case routerUnavailable
    case externalEntryProviderUnavailable
    case pushToTalkControlHandlerUnavailable
    case pickySettingsControlHandlerUnavailable
    case capabilityRegistrationUnavailable(ownerKey: String)

    var errorDescription: String? {
        switch self {
        case .missingChildEndpoint(let sessionId): "Pickle child runtime is unavailable for session \(sessionId)."
        case .sessionCreationTimedOut(let sessionId): "Timed out waiting for Pickle session \(sessionId) to start."
        case .invalidBridgeRequest: "Invalid Pickle bridge request."
        case .bridgeCommandRejected(let message): message
        case .commandAcknowledgementTimedOut(let commandId): "Timed out waiting for child Pickle command acknowledgement: \(commandId)."
        case .unknownChildSession(let sessionId): "Unknown child Pickle session: \(sessionId)."
        case .routerUnavailable: "Picky router is unavailable."
        case .externalEntryProviderUnavailable: "Picky context provider is not ready for external CLI entry."
        case .pushToTalkControlHandlerUnavailable: "Picky push-to-talk control handler is not ready for external CLI input."
        case .pickySettingsControlHandlerUnavailable: "Picky settings control handler is not ready for external CLI input."
        case .capabilityRegistrationUnavailable(let ownerKey): "Picky agent connection \(ownerKey) did not register its capabilities in time."
        }
    }
}

func pickyAgentRouterLog(_ message: String) {
    PickyLog.notice(.agentClient, prefix: "🔀 Picky agent router —", message: message)
}
