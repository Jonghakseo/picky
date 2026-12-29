//
//  PickyAgentClient.swift
//  Picky
//
//  Local WebSocket client for picky-agentd plus fake-friendly abstractions.
//

import Foundation

struct PickyAgentSubmission: Equatable {
    let transcript: String
    let context: PickyContextPacket
}

// Event subscription mutates client/router state synchronously. Protocol callers
// and default async helpers must share the router's actor, not the generic executor.
@MainActor
protocol PickyAgentClient: AnyObject {
    var asyncTaskControl: (any PickyAsyncTaskControlling)? { get }
    var events: AsyncStream<PickyClientEvent> { get }
    func connect() async
    func submit(_ submission: PickyAgentSubmission) async throws -> PickyAgentSubmissionReceipt
    func send(_ command: PickyCommandEnvelope) async throws
    func listRewindTargets(sessionId: String) async throws -> [PickyRewindTarget]
    func getToolHistoryDetail(sessionId: String, toolCallId: String, expectedSessionFile: String, part: PickyToolHistoryDetailPart, cursor: String?) async throws -> PickyToolHistoryDetailResult
    func listSessionRuntimeOptions(sessionId: String) async throws -> PickySessionRuntimeOptions
    func rewindSession(sessionId: String, entryId: String) async throws
    /// Send the same sessionless command to every daemon backing this client.
    /// Returns the number of daemons the command was successfully delivered to;
    /// callers use this as the expected reply count for any per-daemon response
    /// event. The default implementation just calls `send` and returns 1, so
    /// single-daemon stubs (tests, local fallback) keep working unchanged.
    func broadcast(_ command: PickyCommandEnvelope) async throws -> Int
    /// Sends `command` and waits up to `timeout` for a server-side
    /// `type="error"` event matching `command.id`. Returns that event when the
    /// daemon rejects the command (e.g. `Unknown session: …`) so the caller
    /// can surface a real failure instead of treating fire-and-forget `send`
    /// as a successful submission. When `requireAcknowledgement` is true,
    /// the call succeeds only after agentd emits the matching positive ack;
    /// otherwise timeout without an error remains a compatibility success.
    /// Throws the underlying transport error on connection failure.
    ///
    /// The default implementation can preserve the legacy error-only behavior,
    /// but it cannot observe a positive ack. Strict callers therefore fail
    /// rather than treating a send-only fallback as accepted. Only
    /// `PickyAgentClientRouter` can correlate the daemon's ack/error stream.
    func sendAwaitingError(
        _ command: PickyCommandEnvelope,
        timeout: TimeInterval,
        requireAcknowledgement: Bool
    ) async throws -> PickyErrorEvent?
    func disconnect()
}

struct PickySessionRuntimeOptions: Equatable {
    let models: [PickySessionRuntimeModelOption]
    let allModels: [PickySessionRuntimeModelOption]
    let globalScope: PickyRuntimeModelScope?
    let projectScope: PickyRuntimeModelScope?
    let effectiveScope: PickyRuntimeModelScope?
    let thinkingLevels: [PickyMainAgentThinkingLevel]
    let currentModel: PickySessionRuntimeModelIdentity?

    init(
        models: [PickySessionRuntimeModelOption],
        allModels: [PickySessionRuntimeModelOption]? = nil,
        globalScope: PickyRuntimeModelScope? = nil,
        projectScope: PickyRuntimeModelScope? = nil,
        effectiveScope: PickyRuntimeModelScope? = nil,
        thinkingLevels: [PickyMainAgentThinkingLevel],
        currentModel: PickySessionRuntimeModelIdentity? = nil
    ) {
        self.models = models
        self.allModels = allModels ?? models
        self.globalScope = globalScope
        self.projectScope = projectScope
        self.effectiveScope = effectiveScope
        self.thinkingLevels = thinkingLevels
        self.currentModel = currentModel
    }
}

enum PickyRewindTargetRequestError: LocalizedError, Equatable {
    case timedOut
    case disconnected
    case daemonError(String)

    var errorDescription: String? {
        switch self {
        case .timedOut: "Timed out waiting for rewind targets"
        case .disconnected: "picky-agentd disconnected while waiting for rewind targets"
        case .daemonError(let message): message
        }
    }
}

extension PickyAgentClient {
    var asyncTaskControl: (any PickyAsyncTaskControlling)? { self as? any PickyAsyncTaskControlling }
    func listRewindTargets(sessionId: String) async throws -> [PickyRewindTarget] {
        let command = PickyCommandEnvelope(type: .listRewindTargets, sessionId: sessionId)
        // Subscribe synchronously BEFORE sending. Accessing `events` registers the subscriber
        // immediately (the router buffers per-subscriber), so a fast daemon reply cannot land
        // before we are wired up. Deferring this access into the Task would reintroduce the
        // missed-broadcast race the router explicitly warns about.
        let stream = events
        let eventTask = Task { () throws -> [PickyRewindTarget] in
            for await clientEvent in stream {
                guard case .protocolEvent(let envelope) = clientEvent else { continue }
                switch envelope.event {
                case .rewindTargetsSnapshot(let snapshotSessionId, let requestId, let targets)
                    where snapshotSessionId == sessionId && requestId == command.id:
                    return targets
                case .error(let error) where error.commandId == command.id:
                    throw PickyRewindTargetRequestError.daemonError(error.message)
                default:
                    continue
                }
            }
            throw PickyRewindTargetRequestError.disconnected
        }
        defer { eventTask.cancel() }
        try await send(command)
        return try await withThrowingTaskGroup(of: [PickyRewindTarget].self) { group in
            group.addTask { try await eventTask.value }
            group.addTask {
                try await Task.sleep(nanoseconds: 5_000_000_000)
                throw PickyRewindTargetRequestError.timedOut
            }
            let targets = try await group.next() ?? []
            group.cancelAll()
            return targets
        }
    }

    func listSessionRuntimeOptions(sessionId: String) async throws -> PickySessionRuntimeOptions {
        let command = PickyCommandEnvelope(type: .listSessionRuntimeOptions, sessionId: sessionId)
        let stream = events
        let eventTask = Task { () throws -> PickySessionRuntimeOptions in
            for await clientEvent in stream {
                guard case .protocolEvent(let envelope) = clientEvent else { continue }
                switch envelope.event {
                case .sessionRuntimeOptionsSnapshot(let responseSessionID, let requestID, let models, let allModels, let globalScope, let projectScope, let effectiveScope, let thinkingLevels, let currentModel)
                    where responseSessionID == sessionId && requestID == command.id:
                    return PickySessionRuntimeOptions(models: models, allModels: allModels, globalScope: globalScope, projectScope: projectScope, effectiveScope: effectiveScope, thinkingLevels: thinkingLevels, currentModel: currentModel)
                case .error(let error) where error.commandId == command.id:
                    throw PickyRewindTargetRequestError.daemonError(error.message)
                default: continue
                }
            }
            throw PickyRewindTargetRequestError.disconnected
        }
        defer { eventTask.cancel() }
        try await send(command)
        return try await withThrowingTaskGroup(of: PickySessionRuntimeOptions.self) { group in
            group.addTask { try await eventTask.value }
            group.addTask {
                try await Task.sleep(nanoseconds: 5_000_000_000)
                throw PickyRewindTargetRequestError.timedOut
            }
            let options = try await group.next() ?? PickySessionRuntimeOptions(models: [], thinkingLevels: [], currentModel: nil)
            group.cancelAll()
            return options
        }
    }

    func rewindSession(sessionId: String, entryId: String) async throws {
        try await send(PickyCommandEnvelope(type: .rewindSession, sessionId: sessionId, entryId: entryId))
    }

    func sendAwaitingError(
        _ command: PickyCommandEnvelope,
        timeout: TimeInterval = 1.0
    ) async throws -> PickyErrorEvent? {
        try await sendAwaitingError(command, timeout: timeout, requireAcknowledgement: false)
    }

    func sendAwaitingError(
        _ command: PickyCommandEnvelope,
        timeout: TimeInterval,
        requireAcknowledgement: Bool
    ) async throws -> PickyErrorEvent? {
        guard !requireAcknowledgement else {
            throw PickyStrictAcknowledgementError.unavailable
        }
        try await send(command)
        return nil
    }

    func broadcast(_ command: PickyCommandEnvelope) async throws -> Int {
        try await send(command)
        return 1
    }
}

struct PickyAgentSubmissionReceipt: Equatable {
    let sessionID: String
    let message: String
}

enum PickyClientEvent: Equatable {
    case connected
    case disconnected
    case protocolEvent(PickyEventEnvelope)
    /// Router-validated v2 membership cutover. This is an app-internal event,
    /// deliberately distinct from the daemon protocol event whose bootstrap
    /// correlation has already been consumed by the router. The Host's
    /// completion is authoritative for the whole session list.
    case sessionProjectionBootstrapCompletion(removedSessionIDs: Set<String>)
    case recoverableError(String)
}

struct PickyCommandRejection: LocalizedError, Equatable {
    let event: PickyErrorEvent
    var errorDescription: String? { event.message }
}

enum PickyStrictAcknowledgementError: LocalizedError, Equatable {
    case unavailable

    var errorDescription: String? {
        "This client cannot confirm that picky-agentd accepted the command."
    }
}

enum PickyAgentClientError: LocalizedError, Equatable {
    case disconnected
    case malformedEvent(String)

    var errorDescription: String? {
        switch self {
        case .disconnected: "picky-agentd is disconnected"
        case .malformedEvent(let message): "Malformed picky-agentd event: \(message)"
        }
    }
}

final class LocalStubPickyAgentClient: PickyAgentClient {
    private let continuation: AsyncStream<PickyClientEvent>.Continuation
    let events: AsyncStream<PickyClientEvent>

    nonisolated init() {
        var continuation: AsyncStream<PickyClientEvent>.Continuation!
        self.events = AsyncStream { continuation = $0 }
        self.continuation = continuation
    }

    func connect() async {
        pickyAgentClientLog("stub connected")
        continuation.yield(.connected)
    }

    func submit(_ submission: PickyAgentSubmission) async throws -> PickyAgentSubmissionReceipt {
        let stableSessionInput = [
            submission.context.source,
            submission.context.transcript ?? "",
            submission.context.activeApp?.bundleId ?? "unknown-app",
            submission.context.activeWindow?.title ?? "unknown-window"
        ].joined(separator: "|")
        let sessionID = "local-stub-\(abs(stableSessionInput.hashValue))"

        pickyAgentClientLog("stub submit context=\(submission.context.id) transcriptChars=\(submission.transcript.count) receipt=\(sessionID)")
        return PickyAgentSubmissionReceipt(
            sessionID: sessionID,
            message: "Task captured locally. picky-agentd integration will run this through Pi when the daemon is connected."
        )
    }

    func send(_ command: PickyCommandEnvelope) async throws {
        pickyAgentClientLog("stub send \(command.logSummary)")
    }
    func disconnect() {
        pickyAgentClientLog("stub disconnected")
        continuation.yield(.disconnected)
    }
}

protocol PickyWebSocketTask: AnyObject {
    func resume()
    func send(_ message: URLSessionWebSocketTask.Message) async throws
    func receive() async throws -> URLSessionWebSocketTask.Message
    func cancel(with closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?)
}

extension URLSessionWebSocketTask: PickyWebSocketTask {}

protocol PickyWebSocketTaskMaking {
    func makeWebSocketTask(url: URL, token: String) -> PickyWebSocketTask
}

struct URLSessionPickyWebSocketTaskFactory: PickyWebSocketTaskMaking {
    private static let maximumMessageSize = 16 * 1024 * 1024

    func makeWebSocketTask(url: URL, token: String) -> PickyWebSocketTask {
        var request = URLRequest(url: url)
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        let task = URLSession.shared.webSocketTask(with: request)
        task.maximumMessageSize = Self.maximumMessageSize
        return task
    }
}

final class WebSocketPickyAgentClient: PickyAgentClient {
    struct Configuration: Equatable {
        var host = "127.0.0.1"
        var port: Int
        var token: String
        /// Wait before the first reconnect attempt. Each further consecutive failure doubles it,
        /// up to `maxReconnectDelay`; a received `hello` starts over from this value.
        var reconnectDelay: TimeInterval = 1
        /// Grace period for commands issued immediately after `connect()`. URLSession's
        /// `resume()` returns before the websocket server's hello frame is received, so callers
        /// that spawn a fresh child daemon and immediately send the first command need `send` to
        /// wait briefly for the connection to become usable.
        var connectionReadyTimeout: TimeInterval = 5
        /// Ceiling for the reconnect backoff. Never lower than `reconnectDelay`.
        var maxReconnectDelay: TimeInterval = 30
        /// Wait between attempts until this client's first `hello`. At launch the socket is tried before the Host
        /// listens and again before the primary is ready; with the backoff alone, the attempt that would have
        /// connected sat out a 2 s wait, 1.8 s after the primary was ready (measured 2026-12-05). Never longer
        /// than `reconnectDelay`.
        var startupReconnectDelay: TimeInterval = 0.25
        /// How long after the first `connect()` the startup delay is used. A daemon that is still not up by then
        /// gets the backoff, from its first step. Zero turns the startup delay off.
        var startupReconnectWindow: TimeInterval = 10

        var url: URL {
            var components = URLComponents()
            components.scheme = "ws"
            components.host = host
            components.port = port
            components.path = "/"
            components.queryItems = [URLQueryItem(name: "token", value: token)]
            return components.url!
        }
    }

    private let configuration: Configuration
    private let factory: PickyWebSocketTaskMaking
    private let encoder = JSONEncoder.pickyAgentProtocolEncoder()
    private var task: PickyWebSocketTask?
    private var receiveLoop: Task<Void, Never>?
    private var connected = false
    /// Wallclock instant of the most recent `connect()` call. Used by the
    /// receive loop to report how long the WebSocket sat idle after
    /// `resume()` before the first frame arrived — a critical signal for
    /// diagnosing handshake stalls where TCP completes but the daemon never
    /// sends `hello`.
    private var connectStartedAt: Date?
    private var hasReceivedFirstFrame = false
    /// Monotonically increasing count of `connect()` invocations on this
    /// instance, including reconnects after a receive-loop drop. Surfaced in
    /// logs so the diagnostics bundle reveals reconnect storms (e.g. daemon
    /// crashing and being respawned).
    private var connectAttemptCount = 0
    /// Receive-loop drops since the last `hello`. Drives the reconnect backoff.
    private var consecutiveReconnectFailures = 0
    /// When this instance first tried to connect, and whether any attempt reached `hello`. Together they say
    /// whether the app is still starting (see `Configuration.startupReconnectDelay`).
    private var firstConnectUptime: TimeInterval?
    private var hasEverReceivedHello = false
    /// Seconds on a clock that never goes back (the wall clock can, right after boot), read for the startup window only.
    private let uptime: () -> TimeInterval
    private let reconnectSleep: (TimeInterval) async -> Void
    private let continuation: AsyncStream<PickyClientEvent>.Continuation
    let events: AsyncStream<PickyClientEvent>

    init(
        configuration: Configuration,
        factory: PickyWebSocketTaskMaking = URLSessionPickyWebSocketTaskFactory(),
        reconnectSleep: @escaping (TimeInterval) async -> Void = { delay in
            try? await Task.sleep(nanoseconds: UInt64(max(delay, 0) * 1_000_000_000))
        },
        uptime: @escaping () -> TimeInterval = { ProcessInfo.processInfo.systemUptime }
    ) {
        self.configuration = configuration
        self.factory = factory
        self.reconnectSleep = reconnectSleep
        self.uptime = uptime
        var continuation: AsyncStream<PickyClientEvent>.Continuation!
        self.events = AsyncStream { continuation = $0 }
        self.continuation = continuation
    }

    func connect() async {
        guard task == nil else { return }
        connectAttemptCount += 1
        if firstConnectUptime == nil { firstConnectUptime = uptime() }
        connectStartedAt = Date()
        hasReceivedFirstFrame = false
        pickyAgentClientLog("connecting ws://\(configuration.host):\(configuration.port) attempt=#\(connectAttemptCount)")
        let socket = factory.makeWebSocketTask(url: configuration.url, token: configuration.token)
        task = socket
        socket.resume()
        pickyAgentClientLog("socket resumed ws://\(configuration.host):\(configuration.port)")
        startReceiveLoop(socket)
    }

    func submit(_ submission: PickyAgentSubmission) async throws -> PickyAgentSubmissionReceipt {
        pickyAgentClientLog("submit context=\(submission.context.id) source=\(submission.context.source) transcriptChars=\(submission.transcript.count)")
        let command = PickyCommandEnvelope(type: .routeTask, context: submission.context)
        try await send(command)
        return PickyAgentSubmissionReceipt(sessionID: command.id, message: "")
    }

    func send(_ command: PickyCommandEnvelope) async throws {
        guard task != nil else {
            pickyAgentClientLog("send failed disconnected \(command.logSummary)")
            throw PickyAgentClientError.disconnected
        }
        if !connected {
            try await waitUntilConnectedForSend()
        }
        guard connected, let task else {
            pickyAgentClientLog("send failed disconnected \(command.logSummary)")
            throw PickyAgentClientError.disconnected
        }
        pickyAgentClientLog("send \(command.logSummary)")
        let data = try encoder.encode(command)
        let text = String(decoding: data, as: UTF8.self)
        try await task.send(.string(text))
    }

    private func waitUntilConnectedForSend() async throws {
        let timeout = max(configuration.connectionReadyTimeout, 0)
        let deadline = Date().addingTimeInterval(timeout)
        while !connected {
            if task == nil { throw PickyAgentClientError.disconnected }
            if timeout == 0 || Date() >= deadline { throw PickyAgentClientError.disconnected }
            let sleepSeconds = min(0.01, max(deadline.timeIntervalSinceNow, 0))
            try await Task.sleep(nanoseconds: UInt64(sleepSeconds * 1_000_000_000))
        }
    }

    func disconnect() {
        pickyAgentClientLog("disconnect requested")
        receiveLoop?.cancel()
        receiveLoop = nil
        task?.cancel(with: .goingAway, reason: nil)
        task = nil
        connected = false
        consecutiveReconnectFailures = 0
        continuation.yield(.disconnected)
    }

    /// Capped exponential backoff: `base`, `2 * base`, `4 * base`, ... never above `maximum`.
    /// `consecutiveFailures` is the number of drops since the last successful `hello`, minus one.
    static func reconnectDelay(base: TimeInterval, maximum: TimeInterval, consecutiveFailures: Int) -> TimeInterval {
        let ceiling = max(maximum, base)
        let doublings = Double(min(max(consecutiveFailures, 0), 32))
        return min(base * pow(2, doublings), ceiling)
    }

    /// The wait before the next attempt while the app is still starting: no `hello` yet on this instance and
    /// the startup window not over. `nil` afterwards, when the backoff applies.
    static func startupReconnectDelay(
        configuration: Configuration,
        hasEverReceivedHello: Bool,
        sinceFirstConnect: TimeInterval?
    ) -> TimeInterval? {
        guard !hasEverReceivedHello, let sinceFirstConnect, sinceFirstConnect < configuration.startupReconnectWindow else { return nil }
        return min(max(configuration.startupReconnectDelay, 0), configuration.reconnectDelay)
    }

    private func startReceiveLoop(_ socket: PickyWebSocketTask) {
        receiveLoop?.cancel()
        pickyAgentClientLog("receive loop started awaiting first frame")
        receiveLoop = Task { [weak self, weak socket] in
            guard let self, let socket else { return }
            while !Task.isCancelled {
                do {
                    let message = try await socket.receive()
                    // JSON decoding runs off the main actor; frames are still
                    // handled one at a time, so event order is unchanged.
                    let frame = try await Self.decodeFrame(message)
                    guard !Task.isCancelled else { return }
                    self.handle(frame)
                } catch is CancellationError {
                    return
                } catch {
                    let elapsedMs = self.connectStartedAt.map { Int(Date().timeIntervalSince($0) * 1000) } ?? -1
                    pickyAgentClientLog("receive loop disconnected error=\(error.localizedDescription) elapsedSinceConnectMs=\(elapsedMs) firstFrameSeen=\(self.hasReceivedFirstFrame)")
                    self.connected = false
                    self.task = nil
                    self.continuation.yield(.disconnected)
                    guard !Task.isCancelled else { return }
                    let delay: TimeInterval
                    let startupDelay = Self.startupReconnectDelay(
                        configuration: self.configuration,
                        hasEverReceivedHello: self.hasEverReceivedHello,
                        sinceFirstConnect: self.firstConnectUptime.map { self.uptime() - $0 }
                    )
                    if let startupDelay {
                        // Not counted as a failure: when the window ends the backoff starts from its first step.
                        delay = startupDelay
                    } else {
                        delay = Self.reconnectDelay(
                            base: self.configuration.reconnectDelay,
                            maximum: self.configuration.maxReconnectDelay,
                            consecutiveFailures: self.consecutiveReconnectFailures
                        )
                        self.consecutiveReconnectFailures += 1
                    }
                    pickyAgentClientLog("reconnecting in \(delay)s consecutiveFailures=\(self.consecutiveReconnectFailures) startup=\(startupDelay != nil)")
                    await self.reconnectSleep(delay)
                    if !Task.isCancelled { await self.connect() }
                    return
                }
            }
        }
    }

    private struct DecodedFrame {
        var bytes: Int
        var result: Result<PickyEventEnvelope, Error>
    }

    /// `@concurrent` is what moves this off the main actor: with approachable
    /// concurrency a plain `nonisolated async` function runs on its caller's
    /// actor, so the bootstrap's ~80 MB of snapshots was decoded on main.
    @concurrent nonisolated private static func decodeFrame(
        _ message: URLSessionWebSocketTask.Message
    ) async throws -> DecodedFrame {
        let data: Data
        switch message {
        case .string(let text):
            data = Data(text.utf8)
        case .data(let messageData):
            data = messageData
        @unknown default:
            throw PickyAgentClientError.malformedEvent("unsupported message kind")
        }
        let result = Result {
            try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: data)
        }
        return DecodedFrame(bytes: data.count, result: result)
    }

    private func handle(_ frame: DecodedFrame) {
        let messageBytes = frame.bytes
        if !hasReceivedFirstFrame {
            hasReceivedFirstFrame = true
            let elapsedMs = connectStartedAt.map { Int(Date().timeIntervalSince($0) * 1000) } ?? -1
            pickyAgentClientLog("first frame received bytes=\(messageBytes) elapsedSinceConnectMs=\(elapsedMs)")
        }

        do {
            let event = try frame.result.get()
            if !connected, case .hello = event.event {
                connected = true
                hasEverReceivedHello = true
                consecutiveReconnectFailures = 0
                let elapsedMs = connectStartedAt.map { Int(Date().timeIntervalSince($0) * 1000) } ?? -1
                pickyAgentClientLog("connected ws://\(configuration.host):\(configuration.port) elapsedSinceConnectMs=\(elapsedMs)")
                continuation.yield(.connected)
            } else if !connected {
                // Pre-`hello` frame: daemon sent something other than the
                // expected handshake greeting. Logging the envelope summary
                // here catches protocol-version mismatches that would
                // otherwise look like an indefinite stall.
                pickyAgentClientLog("pre-hello frame \(event.logSummary)")
            }
            pickyAgentClientLog("receive \(event.logSummary)")
            continuation.yield(.protocolEvent(event))
        } catch {
            pickyAgentClientLog("decode error=\(error.localizedDescription) bytes=\(messageBytes)")
            continuation.yield(.recoverableError(error.localizedDescription))
        }
    }
}

private func pickyAgentClientLog(_ message: String) {
    PickyLog.notice(.agentClient, prefix: "🔌 Picky agent client —", message: message)
}

private extension PickyCommandEnvelope {
    var logSummary: String {
        var parts = ["type=\(type.rawValue)", "id=\(id)"]
        if let sessionId { parts.append("session=\(sessionId)") }
        if let context {
            parts.append("context=\(context.id)")
            parts.append("source=\(context.source)")
            parts.append("transcriptChars=\(context.transcript?.count ?? 0)")
        }
        if let text { parts.append("textChars=\(text.count)") }
        if let source { parts.append("sourceChars=\(source.count)") }
        if let requestId { parts.append("request=\(requestId)") }
        if let providerId { parts.append("provider=\(providerId.rawValue)") }
        if let promptId { parts.append("prompt=\(promptId)") }
        if let artifactId { parts.append("artifact=\(artifactId)") }
        if let title { parts.append("titleChars=\(title.count)") }
        if let instructions { parts.append("instructionsChars=\(instructions.count)") }
        if let cwd { parts.append("cwd=\(cwd)") }
        if let errorMessage { parts.append("errorChars=\(errorMessage.count)") }
        if let enabled { parts.append("enabled=\(enabled)") }
        if let resourceKind { parts.append("resourceKind=\(resourceKind.rawValue)") }
        if let mainAgentModelPattern { parts.append("mainAgentModel=\(mainAgentModelPattern.isEmpty ? "<auto>" : mainAgentModelPattern)") }
        if let entryId { parts.append("entry=\(entryId)") }
        if let baselinePiMessageId { parts.append("baselinePiMessage=\(baselinePiMessageId)") }
        if let action { parts.append("action=\(action.rawValue)") }
        return parts.joined(separator: " ")
    }
}

private extension PickyEventEnvelope {
    var logSummary: String {
        switch event {
        case .asyncControlContext(let context):
            return "type=asyncControlContext id=\(id) session=\(context.sessionId) request=\(context.requestId)"
        case .asyncTaskCommandResult(let result):
            return "type=asyncTaskCommandResult id=\(id) request=\(result.requestId) outcome=\(result.outcome.rawValue)"
        case .hello:
            return "type=hello id=\(id)"
        case .quickReply(let reply):
            return "type=quickReply id=\(id) context=\(reply.contextId) textChars=\(reply.text.count)"
        case .mainTurnSettled(let contextId, _):
            return "type=mainTurnSettled id=\(id) context=\(contextId)"
        case .mainNarrationChunk(let chunk):
            return "type=mainNarrationChunk id=\(id) context=\(chunk.contextId) textChars=\(chunk.text.count)"
        case .mainVisualNarrationSegmentPrepared(let segment):
            return "type=mainVisualNarrationSegmentPrepared id=\(id) context=\(segment.identity.contextId) turn=\(segment.identity.turnToken) ordinal=\(segment.identity.ordinal)"
        case .mainVisualNarrationSegmentSentence(let sentence):
            return "type=mainVisualNarrationSegmentSentence id=\(id) context=\(sentence.identity.contextId) turn=\(sentence.identity.turnToken) ordinal=\(sentence.identity.ordinal) index=\(sentence.index) textChars=\(sentence.text.count)"
        case .mainVisualNarrationSegmentCommitted(let segment):
            return "type=mainVisualNarrationSegmentCommitted id=\(id) context=\(segment.identity.contextId) turn=\(segment.identity.turnToken) ordinal=\(segment.identity.ordinal) sentences=\(segment.sentenceCount) textChars=\(segment.text?.count ?? 0)"
        case .mainMessagesSnapshot(let messages):
            return "type=mainMessagesSnapshot id=\(id) messages=\(messages.count)"
        case .mainMessageAppended(let message):
            return "type=mainMessageAppended id=\(id) role=\(message.role.rawValue) textChars=\(message.text.count)"
        case .mainActivityUpdated(let activity):
            return "type=mainActivityUpdated id=\(id) kind=\(activity?.kind.rawValue ?? "cleared")"
        case .mainExtensionUiRequested(let request):
            return "type=mainExtensionUiRequested id=\(id) request=\(request.id) method=\(request.method)"
        case .mainQuestionAnswered(let answered):
            return "type=mainQuestionAnswered id=\(id) command=\(answered.commandId) request=\(answered.requestId)"
        case .mainExtensionUiCancelled(let requestId):
            return "type=mainExtensionUiCancelled id=\(id) request=\(requestId)"
        case .mainAgentModelsSnapshot(let models):
            return "type=mainAgentModelsSnapshot id=\(id) models=\(models.count)"
        case .mainTasksUpdated(let snapshot):
            return "type=mainTasksUpdated id=\(id) tasks=\(snapshot.tasks.count) decisions=\(snapshot.decisions.count)"
        case .mainTaskModelPresets(let automatic):
            return "type=mainTaskModelPresets id=\(id) automatic=\(automatic == nil ? 0 : 1)"
        case .alarmsUpdated(let alarms):
            return "type=alarmsUpdated id=\(id) alarms=\(alarms.count) active=\(alarms.filter { $0.state != .scheduled }.count)"
        case .alarmCommandResult(let commandId):
            return "type=alarmCommandResult id=\(id) command=\(commandId)"
        case .cronJobCommandResult(let result):
            return "type=cronJobCommandResult id=\(id) command=\(result.commandId) ok=\(result.ok ? 1 : 0) code=\(result.errorCode ?? "none")"
        case .sessionRuntimeOptionsSnapshot(let sessionId, let requestId, let models, let allModels, let globalScope, let projectScope, let effectiveScope, let thinkingLevels, let currentModel):
            return "type=sessionRuntimeOptionsSnapshot id=\(id) session=\(sessionId) request=\(requestId) models=\(models.count) allModels=\(allModels?.count ?? models.count) global=\(globalScope?.mode.rawValue ?? "unknown") project=\(projectScope?.mode.rawValue ?? "none") effective=\(effectiveScope?.mode.rawValue ?? "unknown") thinkingLevels=\(thinkingLevels.count) currentModel=\(currentModel?.provider ?? "none")/\(currentModel?.modelId ?? "none")"
        case .piOAuthStatus(let status):
            return "type=piOAuthStatus id=\(id) request=\(status.requestId) provider=\(status.providerId.rawValue) configured=\(status.configured ? 1 : 0)"
        case .piOAuthUrlRequested(let request):
            return "type=piOAuthUrlRequested id=\(id) request=\(request.requestId) provider=\(request.providerId.rawValue) hasUserCode=\(request.userCode == nil ? 0 : 1)"
        case .piOAuthPromptRequested(let request):
            return "type=piOAuthPromptRequested id=\(id) request=\(request.requestId) provider=\(request.providerId.rawValue) prompt=\(request.promptId) type=\(request.promptType.rawValue)"
        case .piAuthenticationReloaded(let result):
            return "type=piAuthenticationReloaded id=\(id) request=\(result.requestId) handles=\(result.reloadedHandleCount)"
        case .mainAgentSessionInfoUpdated(let sessionFilePath, let cwd):
            return "type=mainAgentSessionInfoUpdated id=\(id) hasSessionFile=\(sessionFilePath != nil ? 1 : 0) hasCwd=\(cwd != nil ? 1 : 0)"
        case .sessionProjectionTransaction(let transaction):
            return "type=sessionProjectionTransaction id=\(id) session=\(transaction.sessionId) revision=\(transaction.revision) mutations=\(transaction.mutations.count) dormant=1"
        case .sessionProjectionSnapshot(let snapshot):
            return "type=sessionProjectionSnapshot id=\(id) session=\(snapshot.sessionId) revision=\(snapshot.revision) complete=\(snapshot.complete ? 1 : 0) dormant=1"
        case .sessionProjectionBootstrapComplete(let completion):
            return "type=sessionProjectionBootstrapComplete id=\(id) epoch=\(completion.epoch) bootstrap=\(completion.bootstrapId) sessions=\(completion.sessionIds.count) dormant=1"
        case .sessionResourcesReloaded(let sessionId):
            return "type=sessionResourcesReloaded id=\(id) session=\(sessionId)"
        case .pluginsReloaded(let summary):
            return "type=pluginsReloaded id=\(id) request=\(summary.requestId ?? "none") picky=\(summary.pickyReloaded ? 1 : 0) reloaded=\(summary.pickleReloadedCount) aborted=\(summary.pickleAbortedCount) deferred=\(summary.pickleDeferredCount)"
        case .hubStatisticsResult(let result):
            return "type=hubStatisticsResult id=\(id) command=\(result.commandId) ok=\(result.ok ? 1 : 0) records=\(result.snapshot?.records.count ?? 0) samples=\(result.snapshot?.usageSamples.count ?? 0)"
        case .subagentsResult(let result):
            return "type=subagentsResult id=\(id) command=\(result.commandId) ok=\(result.ok ? 1 : 0) roles=\(result.state?.roles.count ?? 0)"
        case .usageLimitsResult(let result):
            return "type=usageLimitsResult id=\(id) command=\(result.commandId) ok=\(result.ok ? 1 : 0) providers=\(result.snapshot?.providers.count ?? 0)"
        case .packageUpdatesAvailable(let updates):
            return "type=packageUpdatesAvailable id=\(id) command=\(updates.commandId) sources=\(updates.sources.count)"
        case .packageConflicts(let result):
            return "type=packageConflicts id=\(id) command=\(result.commandId) conflicts=\(result.conflicts.count)"
        case .packageOperationProgress(let progress):
            return "type=packageOperationProgress id=\(id) request=\(progress.requestId) operation=\(progress.operation.rawValue) sourceChars=\(progress.source.count) messageChars=\(progress.message.count)"
        case .packageOperationCompleted(let result):
            return "type=packageOperationCompleted id=\(id) request=\(result.requestId) operation=\(result.operation.rawValue) sourceChars=\(result.source.count) ok=\(result.ok ? 1 : 0) errorChars=\(result.errorMessage?.count ?? 0)"
        case .memoryList(let result):
            return "type=memoryList id=\(id) command=\(result.commandId) ok=\(result.ok ? 1 : 0) entries=\(result.snapshot?.entries.count ?? 0) readErrors=\(result.snapshot?.readErrors.count ?? 0)"
        case .memoryOperationCompleted(let result):
            return "type=memoryOperationCompleted id=\(id) command=\(result.commandId) operation=\(result.operation.rawValue) ok=\(result.ok ? 1 : 0) code=\(result.errorCode ?? "none")"
        case .memoryDreamingState(let result):
            return "type=memoryDreamingState id=\(id) command=\(result.commandId ?? "none") ok=\(result.ok ? 1 : 0) enabled=\(result.state.enabled ? 1 : 0) running=\(result.state.running == nil ? 0 : 1) proposed=\(result.state.proposal?.changes.count ?? 0)"
        case .mcpServerList(let result):
            return "type=mcpServerList id=\(id) command=\(result.commandId) ok=\(result.ok ? 1 : 0) servers=\(result.servers.count) configErrors=\(result.configErrors.count)"
        case .mcpServersChanged:
            return "type=mcpServersChanged id=\(id)"
        case .mcpServerProposalsChanged(let proposals):
            return "type=mcpServerProposalsChanged id=\(id) proposals=\(proposals.count)"
        case .mcpServerOperationCompleted(let result):
            return "type=mcpServerOperationCompleted id=\(id) request=\(result.requestId) operation=\(result.operation.rawValue) ok=\(result.ok ? 1 : 0) code=\(result.errorCode ?? "none")"
        case .connectorList(let result):
            return "type=connectorList id=\(id) command=\(result.commandId) ok=\(result.ok ? 1 : 0) connectors=\(result.connectors.count)"
        case .connectorAuthUrlRequested(let request):
            return "type=connectorAuthUrlRequested id=\(id) request=\(request.requestId) connector=\(request.connectorId.rawValue)"
        case .connectorOperationCompleted(let result):
            return "type=connectorOperationCompleted id=\(id) request=\(result.requestId) operation=\(result.operation.rawValue) connector=\(result.connectorId.rawValue) ok=\(result.ok ? 1 : 0) code=\(result.errorCode ?? "none")"
        case .connectorsChanged(let connectorId):
            return "type=connectorsChanged id=\(id) connector=\(connectorId?.rawValue ?? "none")"
        case .pluginResourceList(let result):
            return "type=pluginResourceList id=\(id) command=\(result.commandId) ok=\(result.ok ? 1 : 0) live=\(result.live ? 1 : 0) resources=\(result.resources.count) folderResources=\(result.folder?.resources.count ?? 0)"
        case .pluginResourceOperationCompleted(let result):
            return "type=pluginResourceOperationCompleted id=\(id) request=\(result.requestId) ok=\(result.ok ? 1 : 0) code=\(result.errorCode ?? "none")"
        case .extensionUiRequest(let request):
            return "type=extensionUiRequest id=\(id) session=\(request.sessionId) request=\(request.id) method=\(request.method)"
        case .pointerOverlayRequested(let request):
            return "type=pointerOverlayRequested id=\(id) request=\(request.id) screen=\(request.screenId ?? "primary")"
        case .annotationOverlayRequested(let request):
            return "type=annotationOverlayRequested id=\(id) request=\(request.id) mode=\(request.mode.rawValue) annotations=\(request.annotations.count)"
        case .pickleCompletionNotice(let notice):
            return "type=pickleCompletionNotice id=\(id) session=\(notice.sessionId) completion=\(notice.completionId)"
        case .externalEntryRequested(let request):
            return "type=externalEntryRequested id=\(id) request=\(request.requestId) kind=\(request.kind.rawValue) cwd=\(request.cwd ?? "none")"
        case .externalEntryAccepted(let event):
            return "type=externalEntryAccepted id=\(id) command=\(event.commandId) kind=\(event.kind.rawValue) context=\(event.contextId) session=\(event.sessionId ?? "none")"
        case .pushToTalkControlRequested(let request):
            return "type=pushToTalkControlRequested id=\(id) request=\(request.requestId) action=\(request.action.rawValue)"
        case .feedbackSubmissionRequested(let request):
            return "type=feedbackSubmissionRequested id=\(id) request=\(request.requestId) category=\(request.category.rawValue) messageChars=\(request.message.count) attachments=\(request.attachmentPaths.count)"
        case .appControlRequested(let request):
            // Never the messenger token: only which channel and where the token comes from.
            return "type=appControlRequested id=\(id) request=\(request.requestId) action=\(request.action.rawValue) targetChars=\(request.target?.count ?? 0) messenger=\(request.messenger?.channel ?? "-") token=\(request.messenger?.token != nil ? "given" : request.messenger?.tokenFromClipboard == true ? "clipboard" : "-")"
        case .pickySettingsRequested(let request):
            return "type=pickySettingsRequested id=\(id) request=\(request.requestId) action=\(request.action.rawValue) key=\(request.key ?? "none")"
        case .deviceControlSignal(.cancelled(let requestID)):
            return "type=deviceControlCancelled id=\(id) request=\(requestID)"
        case .deviceControlSignal(.turnEnded(let sessionID)):
            return "type=deviceControlTurnEnded id=\(id) session=\(sessionID)"
        case .deviceControlRequested(let event):
            return "type=deviceControlRequested id=\(id) request=\(event.requestId) steps=\(event.request.steps.count)"
        case .coreSettingsSnapshot(let snapshot):
            return "type=coreSettingsSnapshot id=\(id) revision=\(snapshot.revision) unset=\(snapshot.unsetKeys.count)"
        case .dockLayoutSnapshot(let snapshot):
            return "type=dockLayoutSnapshot id=\(id) revision=\(snapshot.revision) seeded=\(snapshot.seeded) entries=\(snapshot.layout.entries.count)"
        case .pickleFoldersSnapshot(let snapshot):
            return "type=pickleFoldersSnapshot id=\(id) revision=\(snapshot.revision) seeded=\(snapshot.seeded) pinned=\(snapshot.pinned.count) recent=\(snapshot.recent.count)"
        case .inbox(let event):
            switch event {
            case .snapshot(let snapshot): return "type=inboxSnapshot id=\(id) revision=\(snapshot.revision) items=\(snapshot.items.count)"
            case .arrived(let item): return "type=inboxItemArrived id=\(id) item=\(item.id) state=\(item.state.rawValue)"
            case .commandResult(let result): return "type=inboxCommandResult id=\(id) command=\(result.commandId) item=\(result.item?.id ?? "none")"
            }
        case .localCalendar(.changed):
            return "type=localCalendarChanged id=\(id)"
        case .localCalendar(.commandResult(let result)):
            return "type=localCalendarCommandResult id=\(id) command=\(result.commandId) events=\(result.events?.count ?? 0)"
        case .meeting(let event):
            switch event {
            case .snapshot(let snapshot): return "type=meetingsSnapshot id=\(id) revision=\(snapshot.revision) meetings=\(snapshot.meetings.count)"
            case .commandResult(let result): return "type=meetingCommandResult id=\(id) command=\(result.commandId) meeting=\(result.meeting?.id ?? "none")"
            case .captureRequested(let request): return "type=meetingCaptureRequested id=\(id) meeting=\(request.meetingId) generation=\(request.generation) action=\(request.action.rawValue)"
            case .transcriptionRequested(let request): return "type=meetingTranscriptionRequested id=\(id) meeting=\(request.meetingId) generation=\(request.generation) run=\(request.runId) files=\(request.audio.count)"
            case .transcriptionCancelled(let request): return "type=meetingTranscriptionCancelled id=\(id) meeting=\(request.meetingId) run=\(request.runId ?? "all")"
            case .recoveryRequested(let request): return "type=meetingRecoveryRequested id=\(id) meetings=\(request.meetings.count)"
            case .replyChunk(let chunk): return "type=meetingReplyChunk id=\(id) meeting=\(chunk.meetingId) generation=\(chunk.generation) turn=\(chunk.turn) index=\(chunk.index) kind=\(chunk.kind.rawValue)"
            }
        case .vault(let event):
            // Item names and targets are the user's own words, and the one event that carries a value (`valueStoreRequested`) must never
            // print it: the log keeps ids and counts.
            switch event {
            case .snapshot(let snapshot): return "type=vaultSnapshot id=\(id) revision=\(snapshot.revision) items=\(snapshot.items.count) grants=\(snapshot.grants.count) notices=\(snapshot.notices.count)"
            case .commandResult(let result): return "type=vaultCommandResult id=\(id) command=\(result.commandId) item=\(result.item?.id ?? "none") uses=\(result.uses?.count ?? 0)"
            case .valueRequested(let request): return "type=vaultValueRequested id=\(id) request=\(request.requestId) item=\(request.itemId)"
            case .otpEnrollRequested(let request): return "type=vaultOtpEnrollRequested id=\(id) request=\(request.requestId) item=\(request.itemId)"
            case .valueStoreRequested(let request): return "type=vaultValueStoreRequested id=\(id) request=\(request.requestId) item=\(request.itemId) field=\(request.field)"
            }
        case .githubConnectorUpdated(let update):
            // The one-time login code stays out of the log.
            return "type=githubConnectorUpdated id=\(id) revision=\(update.revision) state=\(update.state.rawValue) watching=\(update.watching ? 1 : 0)"
        case .githubPullRequestsUpdated(let update):
            // Titles and logins are other people's words: the log keeps counts only.
            return "type=githubPullRequestsUpdated id=\(id) revision=\(update.revision) full=\(update.full ? 1 : 0) sessions=\(update.sessions.count) watching=\(update.watching ? 1 : 0)"
        case .githubPullRequestDetail(let detail):
            return "type=githubPullRequestDetail id=\(id) session=\(detail.sessionId) number=\(detail.number) threads=\(detail.threads.count) jobs=\(detail.ciJobs.count)"
        case .githubActionResult(let result):
            return "type=githubActionResult id=\(id) command=\(result.commandId) session=\(result.sessionId) number=\(result.number) kind=\(result.kind.rawValue) ok=\(result.ok ? 1 : 0)"
        case .githubResponseStylesUpdated(let update):
            // Names and instructions are the user's own words: the log keeps counts only.
            return "type=githubResponseStylesUpdated id=\(id) revision=\(update.revision) styles=\(update.styles.count) language=\(update.language.rawValue)"
        case .githubResponsePreview(let preview):
            return "type=githubResponsePreview id=\(id) command=\(preview.commandId) example=\(preview.example ? 1 : 0)"
        case .repositoryResult(let part):
            // The body is a slice of a git document (file text, diffs); the log keeps its size only.
            return "type=repositoryResult id=\(id) command=\(part.commandId) part=\(part.part) final=\(part.final ? 1 : 0) bytes=\(part.body.utf8.count)"
        case .repositoryRemoteResult(let result):
            // git's output can hold remote URLs; the log keeps its size only.
            return "type=repositoryRemoteResult id=\(id) command=\(result.commandId) exit=\(result.exitCode) bytes=\(result.output.utf8.count)"
        case .sessionProjectionRemoved(let sessionId):
            return "type=sessionProjectionRemoved id=\(id) session=\(sessionId)"
        case .debugAppRequested(let request):
            // Never log the injected text itself; its length is enough to debug routing.
            return "type=debugAppRequested id=\(id) request=\(request.requestId) command=\(request.commandId) action=\(request.action.rawValue) textChars=\(request.text?.count ?? 0)"
        case .slashCommandsSnapshot(let sessionId, let requestId, let commands):
            return "type=slashCommandsSnapshot id=\(id) session=\(sessionId) request=\(requestId ?? "none") commands=\(commands.count)"
        case .autocompleteCapabilitiesSnapshot(let snapshot):
            return "type=autocompleteCapabilitiesSnapshot id=\(id) session=\(snapshot.sessionId) request=\(snapshot.requestId) generation=\(snapshot.generation) triggers=\(snapshot.triggerCharacters.count)"
        case .autocompleteSuggestionsSnapshot(let snapshot):
            return "type=autocompleteSuggestionsSnapshot id=\(id) session=\(snapshot.sessionId) request=\(snapshot.requestId) generation=\(snapshot.generation) revision=\(snapshot.draftRevision) suggestions=\(snapshot.items.count)"
        case .autocompleteCompletionApplied(let completion):
            return "type=autocompleteCompletionApplied id=\(id) session=\(completion.sessionId) request=\(completion.requestId) generation=\(completion.generation) revision=\(completion.draftRevision) lines=\(completion.lines.count)"
        case .rewindTargetsSnapshot(let sessionId, let requestId, let targets):
            return "type=rewindTargetsSnapshot id=\(id) session=\(sessionId) request=\(requestId ?? "none") targets=\(targets.count)"
        case .toolHistoryDetailResult(let result):
            return "type=toolHistoryDetailResult id=\(id) session=\(result.sessionId) request=\(result.requestId) status=\(result.status.rawValue)"
        case .sessionRewound(let sessionId, let editorText, let removedIds, let removedMessageCount, let undoAvailable):
            return "type=sessionRewound id=\(id) session=\(sessionId) editorTextChars=\(editorText?.count ?? 0) removed=\(removedIds.count) removedMessages=\(removedMessageCount.map(String.init) ?? "none") undo=\(undoAvailable)"
        case .sessionRewindUndone(let sessionId, let restoredIds):
            return "type=sessionRewindUndone id=\(id) session=\(sessionId) restored=\(restoredIds.count)"
        case .sessionReplyWritingUpdated(let sessionId, let writing):
            return "type=sessionReplyWritingUpdated id=\(id) session=\(sessionId) writing=\(writing)"
        case .sessionToolCallPreparingUpdated(let sessionId, let preparing):
            return "type=sessionToolCallPreparingUpdated id=\(id) session=\(sessionId) preparing=\(preparing)"
        case .sessionAutoRetryUpdated(let sessionId, let retry):
            return "type=sessionAutoRetryUpdated id=\(id) session=\(sessionId) attempt=\(retry.map { "\($0.attempt)/\($0.maxAttempts)" } ?? "none") code=\(retry?.errorCode ?? "none")"
        case .terminalSessionSyncOutcome(let outcome):
            return "type=terminalSessionSyncOutcome id=\(id) session=\(outcome.sessionId) baselineFound=\(outcome.baselineFound) imported=\(outcome.importedMessageCount)"
        case .pickleSessionUpdated(let commandId, let session, let revision):
            return "type=pickleSessionUpdated id=\(id) command=\(commandId) session=\(session.id) revision=\(revision.map(String.init) ?? "none")"
        case .error(let error):
            return "type=error id=\(id) command=\(error.commandId ?? "none") code=\(error.code)"
        case .ack(let ack):
            return "type=ack id=\(id) command=\(ack.commandId)"
        case .commandFanout(let fanout):
            return "type=commandFanout id=\(id) command=\(fanout.commandId) daemons=\(fanout.daemonCount)"
        case .unknown(let type):
            return "type=unknown(\(type)) id=\(id)"
        }
    }
}
