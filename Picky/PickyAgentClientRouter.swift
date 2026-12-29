//
//  PickyAgentClientRouter.swift
//  Picky
//
//  The Mac app's one daemon connection. Since step 2d-2b-2 it reaches the Host's
//  session endpoint, which behaves like a single daemon: it relays to the primary
//  and every Pickle child, decides which daemon owns a session, and routes every
//  command with a session id itself. The router keeps the app-side policy around
//  that connection (capability registration, release approval, bridge requests).
//  Since step 2c-2a the Host also starts a Pickle's child again when a command
//  needs it and holds the command until the child has the session, so the router
//  neither respawns nor queues input for a booting child.
//

import Foundation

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

/// Routes Picky commands through the app's one connection to the Host. The Host owns ownership,
/// routing, and when a Pickle's child starts, including for a new Pickle; this class keeps the policy the app still owns:
/// when a Pickle's child is released.
@MainActor
final class PickyAgentClientRouter: PickyAgentClient, PickyChildSessionReleasing, PickyProjectionOwnerReconnecting, PickyPickleTitleRenaming, PickyCliSessionHost {
    /// The app's one client. It connects to the Host's session endpoint (the port the app has always
    /// configured for the daemon), so every command, event, and ask-back request travels over it.
    /// The name predates the Host: nothing here is the primary daemon any more.
    let primaryClient: PickyAgentClient
    let childReleaser: any PickyChildDaemonReleasing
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
    /// Counts the user's requests and Picky's on-screen guides for the Picky badges.
    var activityLedger: PickyHubActivityLedger = .shared
    private var eventLoopGeneration = 0
    private var primaryConnectStarted = false
    /// Bootstrap correlation for the one connection. Pure; this router feeds it
    /// connection facts and applies its decisions.
    private var projectionBootstrap = PickyProjectionBootstrapTracker()
    /// `broadcast` callers waiting for the Host's `commandFanout`, keyed by command id.
    private var pendingFanoutHandlers: [String: (Int) -> Void] = [:]
    /// Keeps a child spawn, a delete, and a rename write from overlapping on
    /// one session id.
    /// Per-command resolution callbacks keyed by `PickyCommandEnvelope.id`.
    /// Populated by `sendAwaitingError`; invoked by the event forwarder when
    /// the daemon emits a `type="error"` (rejection, non-nil argument) or
    /// `type="ack"` (success, nil argument) event whose `commandId` matches a
    /// pending registration. Cleared by the timeout race in
    /// `sendAwaitingError` if neither arrives, so this never grows
    /// unboundedly.
    let asyncControlTransport = PickyAsyncControlTransport()
    lazy var asyncOwnerControl = PickyAsyncOwnerControlCoordinator(router: self, transport: asyncControlTransport)
    /// The review window's repository questions to the Host. Its answers and its `error` events are consumed here, so
    /// no other subscriber (the HUD, `CompanionManager`) mistakes a refused git question for a failure of its own command.
    lazy var repositoryQueries = PickyRepositoryQueryBroker(
        send: { [unowned self] in try await self.send($0) },
        log: { pickyAgentRouterLog($0) }
    )
    lazy var mainQuestions = PickyDeviceControlMainQuestionBroker(send: { [unowned self] in try await self.send($0) }, log: { pickyAgentRouterLog($0) })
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
    var pickySettingsControlHandler: ((PickySettingsRequest) async throws -> JSONValue)?, feedbackSubmissionRequests: ((PickyFeedbackSubmissionRequest) -> Void)?, appControlRequests: ((PickyAppControlRequest) -> Void)? // `picky feedback` (`PickyFeedbackCLIResponder`) and `picky open|stop|main-new` (`PickyAppControlResponder`)

    /// Runs a device control request in the app's executor (`Picky/DeviceControl/`). Nil during boot: the request ends as refused.
    var deviceControlHandler: ((PickyDeviceControlRequestedEvent) async -> PickyDeviceControlRunResult)?
    /// The daemon gave up on a run (the executor ends it) or a caller's turn ended (its window stops waiting).
    var deviceControlSignalHandler: ((PickyDeviceControlSignal) -> Void)?

    /// `picky-debug` transport. Request completion and trace publication are debug-owned.
    private(set) lazy var debugChannel = PickyDebugRouterChannel.primaryConnection(of: self)

    /// The app owns the macOS banner for a finished Pickle: only it knows whether the Pickle's card is open.
    /// The Host decides where a completion goes and sends the notice; the router only passes it on.
    var completionNotificationCoordinator: PickyCompletionNotificationCoordinator?

    /// Registry-backed CLI read model. This is intentionally a read-only
    /// provider: the router never decodes or applies v2 projection mutations.
    var pickleSessionSummariesProvider: (() -> [PickyAgentSession])?

    /// Test-only observation hook for router acceptance. Production completion
    /// application must use the ordered `events` stream below, never this hook.
    var onSessionProjectionBootstrapCompletion: ((_ removedSessionIDs: Set<String>) -> Void)?
    /// Observation of a v2 snapshot that belongs to the current bootstrap, for the
    /// initial-loading watchdog. Projection application still flows through the public event stream.
    var onSessionProjectionSnapshotReceived: (() -> Void)?

    init(
        primaryClient: PickyAgentClient,
        childReleaser: any PickyChildDaemonReleasing,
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
        self.childReleaser = childReleaser
        self.broadcastFanoutTimeout = broadcastFanoutTimeout
        self.supportsSessionProjectionV2 = supportsSessionProjectionV2
        cliSessions.host = self
    }

    func connect() async {
        startForwardingEvents()
        guard !primaryConnectStarted else { return }
        primaryConnectStarted = true
        await primaryClient.connect()
    }

    func submit(_ submission: PickyAgentSubmission) async throws -> PickyAgentSubmissionReceipt {
        debugChannel.onSubmitSent?(submission.context.id)
        let receipt = try await primaryClient.submit(submission)
        activityLedger.recordMainSubmission(submission.context)
        return receipt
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

    func renamePickleTitle(sessionId: String, title: String) async throws -> PickyAgentSession? {
        try await cliSessions.renamePickleTitle(sessionId: sessionId, title: title)
    }

    func send(_ command: PickyCommandEnvelope) async throws {
        // `/name` is Picky metadata, not conversation input: routing it as a
        // steer would respawn a stopped Pickle's daemon just to set a label.
        if try await cliSessions.applyTypedRenameIfNeeded(command) { return }
        if (command.type == .followUp || command.type == .steer), let sessionID = command.sessionId,
           await !asyncOwnerControl.admitsInput(sessionID: sessionID) {
            throw PickyAsyncControlError.pending(requestId: sessionID)
        }
        // Completion preferences belong to the authoritative session owner.
        // Await persistence for live, retired, and primary-hosted Pickles.
        if command.type == .setNotifyMainOnCompletion || command.type == .setNotifyMacOSOnCompletion || command.type == .setMuteCompletionUnread {
            guard let sessionID = command.sessionId else {
                throw PickyAgentClientRouterError.commandWithoutSession
            }
            if let rejection = try await sendAwaitingError(
                command,
                requireAcknowledgement: true,
                on: connectedClient(for: sessionID)
            ) {
                throw PickyAgentClientRouterError.bridgeCommandRejected(rejection.message)
            }
            return
        }
        try await sendAfterCapabilityRegistration(command, on: primaryClient)
        activityLedger.recordPickleInput(command)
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
        if command.type == .deleteSession { return try await asyncOwnerControl.sendDeletion(command, timeout: timeout) }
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

    /// The client for a session's commands: the Host's. The Host starts the Pickle's child again when
    /// a command needs it and holds the command until that child has the session, so nothing is
    /// spawned or queued here. Callers that must notice the owner changing across awaits compare
    /// the `daemonInstanceId` the owner returns in its async control context.
    func connectedClient(for sessionId: String?) -> PickyAgentClient {
        primaryClient
    }

    /// Asks the Host to stop the Pickle's child. Idempotent, and always asked: the Host starts every child (for a
    /// creation command, and again for a command that needs one), so the app keeps no list of them. The Host
    /// releases the generation it lists when one runs and does nothing when none does. Callers re-check their own
    /// condition first (archive status, restore, deletion), so a child that started afterwards is not stopped by
    /// a stale decision.
    func releaseChild(sessionId: String) {
        let releaser = childReleaser
        Task { @MainActor in await releaser.releaseChild(sessionId: sessionId) }
    }

    func pickleSessionSummary(id: String) -> PickyAgentSession? {
        pickleSessionSummariesProvider?().first { $0.id == id }
    }

    /// Called after the registry has committed a projection publication. Only
    /// session identity crosses this boundary, so v2 state application stays
    /// entirely inside `PickyRegistrySessionProjectionStorage`.
    func sessionProjectionStorageDidChange() {
        cliSessions.projectionDidChange()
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
                    self.repositoryQueries.connectionLost()
                    self.mainQuestions.connectionLost()
                    self.projectionBootstrap.invalidateBootstrap()
                    self.capabilityRegistration.connectionDidDisconnect(ownerKey: Self.connectionKey)
                case .protocolEvent, .sessionProjectionBootstrapCompletion, .recoverableError:
                    break
                }
                if case .protocolEvent(let envelope) = event {
                    self.activityLedger.recordAgentEvent(envelope.event)
                    if self.mainQuestions.consume(envelope.event) { continue }
                    switch envelope.event {
                    case .repositoryResult(let part):
                        self.repositoryQueries.receive(part)
                        continue
                    case .repositoryRemoteResult(let result):
                        self.repositoryQueries.receive(result)
                        continue
                    case .error(let errorEvent):
                        if self.repositoryQueries.rejected(commandID: errorEvent.commandId, code: errorEvent.code, message: errorEvent.message) { continue }
                    default:
                        break
                    }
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
                    case .externalEntryRequested(let request):
                        Task { @MainActor [weak self] in
                            await self?.handleExternalEntryRequest(request)
                        }
                        continue
                    case .pushToTalkControlRequested(let request):
                        Task { @MainActor [weak self] in await self?.handlePushToTalkControlRequest(request) }
                        continue
                    case .pickySettingsRequested(let request):
                        Task { @MainActor [weak self] in
                            await self?.handlePickySettingsRequest(request)
                        }
                        continue
                    case .feedbackSubmissionRequested(let request): self.feedbackSubmissionRequests?(request); continue
                    case .appControlRequested(let request): self.appControlRequests?(request); continue
                    case .deviceControlRequested(let event):
                        Task { @MainActor [weak self] in await self?.handleDeviceControlRequest(event) }
                        continue
                    case .deviceControlSignal(let signal):
                        self.deviceControlSignalHandler?(signal)
                        continue
                    case .debugAppRequested(let request):
                        Task { @MainActor [weak self] in await self?.debugChannel.handle(request) }
                        continue
                    case .pickleCompletionNotice(let notice):
                        self.completionNotificationCoordinator?.show(notice)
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
        var capabilities = ["externalEntry", "pushToTalkControl", "settingsControl", "debugControl", "deviceControl", "feedback", "appControl"]
        if supportsSessionProjectionV2 {
            capabilities.append(contentsOf: ["sessionProjectionV2", "dockLayout", "pickleFolders", "repository", "inbox", "github", "meetings", "meetingWorker", "vault", "vaultValues", "localCalendar"]) // the Host sends its dock layout and Pickle folders before the first session frame, to a client that asks; `repository` lets it answer git questions; `inbox` asks for the mailbox list and arrivals; `github` asks for the Hub's GitHub card state; `vault` asks for the Vault list and the waiting uses, and `vaultValues` makes this client the one that answers the Host's token value requests; `localCalendar` asks to be told when the events kept in Picky change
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

    private func handleDeviceControlRequest(_ event: PickyDeviceControlRequestedEvent) async {
        let result = await deviceControlHandler?(event) ?? .refused(next: .appUnavailable, detail: "Picky is still starting. Try again in a moment.")
        let reply = PickyCommandEnvelope(type: .completeDeviceControl, requestId: event.requestId, result: result.replyValue())
        try? await sendAfterCapabilityRegistration(reply, on: primaryClient)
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
    case invalidBridgeRequest
    case bridgeCommandRejected(String)
    case commandAcknowledgementTimedOut(commandId: String)
    case commandWithoutSession
    case routerUnavailable
    case externalEntryProviderUnavailable
    case pushToTalkControlHandlerUnavailable
    case pickySettingsControlHandlerUnavailable
    case capabilityRegistrationUnavailable(ownerKey: String)

    var errorDescription: String? {
        switch self {
        case .invalidBridgeRequest: "Invalid Pickle bridge request."
        case .bridgeCommandRejected(let message): message
        case .commandAcknowledgementTimedOut(let commandId): "Timed out waiting for child Pickle command acknowledgement: \(commandId)."
        case .commandWithoutSession: "The command does not name a session."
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
