//
//  PickyAgentClientRouterTests.swift
//  PickyTests
//

import Foundation
import Testing
@testable import Picky

@MainActor
private final class RouterArchiveStore: PickySessionArchiveStoring {
    var archivedSessionIDs = Set<String>()
    var manuallyArchivedSessionIDs = Set<String>()
}

@MainActor
private final class StubAgentClient: PickyAgentClient {
    let id: String
    let events: AsyncStream<PickyClientEvent>
    private let continuation: AsyncStream<PickyClientEvent>.Continuation
    private(set) var connectCalls = 0
    private(set) var disconnectCalls = 0
    private(set) var sentCommands: [PickyCommandEnvelope] = []
    /// Optional hook fired while `send` is in flight. Tests use it to emit a
    /// daemon `type="error"` event for the in-flight command before `send`
    /// returns — mirroring agentd's behavior of unicasting rejections on the
    /// same socket in the same turn. After the hook runs, `Task.yield()` is
    /// called so the router's event forwarder gets a chance to observe the
    /// emitted error before the caller proceeds to await its rejection.
    var onSendInject: ((PickyCommandEnvelope) -> Void)?
    /// Optional asynchronous hook for tests that must keep a send suspended
    /// until another lifecycle action has completed.
    var onSendSuspend: ((PickyCommandEnvelope) async -> Void)?
    /// Optional error the stub throws from `send`. Lets tests simulate
    /// transport failure (websocket disconnected, encoding error, etc.) so we
    /// can verify that `sendAwaitingError` propagates the throw to its caller
    /// instead of swallowing it as silent success.
    var sendShouldThrow: Error?
    /// Error thrown, once, after `onSendSuspend` returns. Kept separate from
    /// `sendShouldThrow` so tests can model a transport that dies while a
    /// send is suspended without changing the pre-send failure behavior.
    var sendShouldThrowAfterSuspend: Error?

    init(id: String) {
        self.id = id
        var continuation: AsyncStream<PickyClientEvent>.Continuation!
        self.events = AsyncStream { continuation = $0 }
        self.continuation = continuation
    }

    func connect() async { connectCalls += 1; continuation.yield(.connected) }
    func submit(_ submission: PickyAgentSubmission) async throws -> PickyAgentSubmissionReceipt {
        PickyAgentSubmissionReceipt(sessionID: "\(id)-receipt", message: "")
    }
    func send(_ command: PickyCommandEnvelope) async throws {
        if let sendShouldThrow { throw sendShouldThrow }
        sentCommands.append(command)
        if let onSendInject {
            onSendInject(command)
            // Only yield when the test asked for an in-flight injection:
            // a forced actor turn lets the router's event forwarder pick
            // up the freshly emitted event before the caller proceeds.
            // Yielding unconditionally would change scheduling for the
            // many existing tests that rely on `send` being effectively
            // synchronous.
            await Task.yield()
        }
        if let onSendSuspend {
            await onSendSuspend(command)
        }
        // One-shot: the first send that finishes its suspension after this is set fails.
        if let error = sendShouldThrowAfterSuspend {
            sendShouldThrowAfterSuspend = nil
            throw error
        }
    }
    func disconnect() { disconnectCalls += 1; continuation.yield(.disconnected) }
    func emit(_ event: PickyClientEvent) { continuation.yield(event) }
}

@MainActor
private final class CapabilityRegistrationSuspension {
    private var continuations: [CheckedContinuation<Void, Never>] = []

    func wait() async {
        await withCheckedContinuation { continuations.append($0) }
    }

    func resume() {
        let suspended = continuations
        continuations.removeAll()
        for continuation in suspended { continuation.resume() }
    }
}

@MainActor
private final class RouterErrorRecorder {
    private(set) var errorsByCommandId: [String: PickyErrorEvent] = [:]

    func record(_ event: PickyClientEvent) {
        guard case .protocolEvent(let envelope) = event,
              case .error(let error) = envelope.event,
              let commandId = error.commandId else { return }
        errorsByCommandId[commandId] = error
    }

    func error(for commandId: String) -> PickyErrorEvent? {
        errorsByCommandId[commandId]
    }
}

private func makeStubAgentdPackage(at url: URL) throws {
    try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
    try "{}".write(to: url.appendingPathComponent("package.json"), atomically: true, encoding: .utf8)
    let dist = url.appendingPathComponent("dist", isDirectory: true)
    try FileManager.default.createDirectory(at: dist, withIntermediateDirectories: true)
    try "console.log('stub');\n".write(to: dist.appendingPathComponent("index.js"), atomically: true, encoding: .utf8)
}

private func projectionSnapshotEvent(sessionID: String, epoch: String) -> PickyClientEvent {
    let json = #"{"id":"projection-\#(sessionID)","protocolVersion":"2026-08-25","timestamp":"2026-08-25T00:00:00.000Z","type":"sessionProjectionSnapshot","sessionId":"\#(sessionID)","epoch":"\#(epoch)","revision":1,"complete":true,"omittedFields":[],"projection":{"id":"\#(sessionID)","title":"Projection","status":"running","cwd":"/tmp/ws","createdAt":"2026-08-25T00:00:00.000Z","updatedAt":"2026-08-25T00:00:00.000Z"}}"#
    return .protocolEvent(try! JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: Data(json.utf8)))
}

private func projectionCompletionEvent(epoch: String, bootstrapID: String, sessionIDs: [String], partial: Bool = false) -> PickyClientEvent {
    let ids = String(data: try! JSONEncoder().encode(sessionIDs), encoding: .utf8)!
    let partialField = partial ? #","partial":true"# : ""
    let json = #"{"id":"projection-complete-\#(bootstrapID)","protocolVersion":"2026-08-25","timestamp":"2026-08-25T00:00:00.000Z","type":"sessionProjectionBootstrapComplete","epoch":"\#(epoch)","bootstrapId":"\#(bootstrapID)","sessionIds":\#(ids)\#(partialField)}"#
    return .protocolEvent(try! JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: Data(json.utf8)))
}

private func makeSessionProjectionSnapshotEvent(
    _ session: PickyAgentSession,
    envelopeID: String? = nil,
    revision: Int = 1
) -> PickyEventEnvelope {
    let projection = String(decoding: try! JSONEncoder.pickyAgentProtocolEncoder().encode(session), as: UTF8.self)
    let json = """
    {"sessionId":"\(session.id)","epoch":"router-epoch","revision":\(revision),"complete":true,"omittedFields":[],"projection":\(projection)}
    """
    let snapshot = try! JSONDecoder.pickyAgentProtocolDecoder().decode(
        PickySessionProjectionSnapshot.self,
        from: Data(json.utf8)
    )
    return PickyEventEnvelope(
        id: envelopeID ?? "event-session-\(session.id)-\(revision)",
        protocolVersion: pickyAgentProtocolVersion,
        timestamp: Date(),
        event: .sessionProjectionSnapshot(snapshot)
    )
}

/// The registry-backed CLI read model the router queries through
/// `pickleSessionSummariesProvider`. The router no longer keeps its own
/// session cache, so tests that need the router to know a Pickle's status or
/// cwd publish it here instead of relying on a forwarded projection event.
private func makeProjectedSession(
    id: String,
    title: String = "Pickle",
    status: PickySessionStatus = .running,
    cwd: String = "/tmp/ws",
    finalAnswer: String? = nil,
    titleOrigin: String? = nil
) -> PickyAgentSession {
    PickyAgentSession(
        id: id,
        title: title,
        titleOrigin: titleOrigin,
        status: status,
        cwd: cwd,
        createdAt: Date(),
        updatedAt: Date(),
        finalAnswer: finalAnswer,
        logs: [],
        tools: [],
        artifacts: [],
        changedFiles: []
    )
}

private func makeSessionUpdatedEvent(
    id: String,
    title: String = "Pickle",
    status: PickySessionStatus = .running,
    finalAnswer: String? = nil,
    revision: Int = 1
) -> PickyEventEnvelope {
    makeSessionProjectionSnapshotEvent(
        makeProjectedSession(id: id, title: title, status: status, finalAnswer: finalAnswer),
        revision: revision
    )
}

private func makePickleBridgeRequestEvent(
    operation: String,
    sessionId: String? = nil,
    text: String? = nil,
    prompt: String? = nil,
    cwd: String? = nil,
    completionId: String? = nil,
    title: String? = nil,
    status: String? = nil,
    summary: String? = nil,
    notifyMainOnCompletion: Bool? = nil,
    notifyMacOSOnCompletion: Bool? = nil,
    groupAction: String? = nil,
    groupId: String? = nil,
    name: String? = nil,
    sessionIds: [String]? = nil,
    archived: Bool? = nil,
    callerContext: PickyCliCallerContext? = nil
) throws -> PickyEventEnvelope {
    var fields = "\"operation\": \"\(operation)\""
    if let callerContext {
        let encoded = try JSONEncoder().encode(callerContext)
        fields += ", \"callerContext\": \(String(decoding: encoded, as: UTF8.self))"
    }
    if let sessionId { fields += ", \"sessionId\": \"\(sessionId)\"" }
    if let text { fields += ", \"text\": \"\(text)\"" }
    if let prompt { fields += ", \"prompt\": \"\(prompt)\"" }
    if let cwd { fields += ", \"cwd\": \"\(cwd)\"" }
    if let completionId { fields += ", \"completionId\": \"\(completionId)\"" }
    if let title { fields += ", \"title\": \"\(title)\"" }
    if let status { fields += ", \"status\": \"\(status)\"" }
    if let summary { fields += ", \"summary\": \"\(summary)\"" }
    if let notifyMainOnCompletion { fields += ", \"notifyMainOnCompletion\": \(notifyMainOnCompletion ? "true" : "false")" }
    if let notifyMacOSOnCompletion { fields += ", \"notifyMacOSOnCompletion\": \(notifyMacOSOnCompletion ? "true" : "false")" }
    if let groupAction { fields += ", \"groupAction\": \"\(groupAction)\"" }
    if let groupId { fields += ", \"groupId\": \"\(groupId)\"" }
    if let name { fields += ", \"name\": \"\(name)\"" }
    if let sessionIds {
        let encoded = try JSONEncoder().encode(sessionIds)
        fields += ", \"sessionIds\": \(String(decoding: encoded, as: UTF8.self))"
    }
    if let archived { fields += ", \"archived\": \(archived ? "true" : "false")" }
    let json = """
    {
      "id": "event-bridge",
      "protocolVersion": "2026-07-23",
      "timestamp": "2026-05-01T00:00:00.000Z",
      "type": "pickleBridgeRequested",
      "requestId": "bridge-request-1",
      \(fields)
    }
    """
    return try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: Data(json.utf8))
}

private func makeExternalEntryRequestEvent(
    requestId: String = "external-entry-1",
    kind: String = "submitMain",
    text: String? = "hello from cli",
    title: String? = nil,
    instructions: String? = nil,
    cwd: String? = nil
) throws -> PickyEventEnvelope {
    let payload: [String: Any] = [
        "id": "event-external-entry",
        "protocolVersion": "2026-07-23",
        "timestamp": "2026-05-01T00:00:00.000Z",
        "type": "externalEntryRequested",
        "requestId": requestId,
        "kind": kind,
    ].merging([
        "text": text as Any,
        "title": title as Any,
        "instructions": instructions as Any,
        "cwd": cwd as Any,
    ].filter { ($0.value as? String) != nil }, uniquingKeysWith: { _, new in new })
    let data = try JSONSerialization.data(withJSONObject: payload)
    return try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: data)
}

private func makePushToTalkControlRequestEvent(
    requestId: String = "ptt-control-1",
    action: String = "press"
) throws -> PickyEventEnvelope {
    let payload: [String: Any] = [
        "id": "event-ptt-control",
        "protocolVersion": "2026-07-23",
        "timestamp": "2026-05-01T00:00:00.000Z",
        "type": "pushToTalkControlRequested",
        "requestId": requestId,
        "action": action,
    ]
    let data = try JSONSerialization.data(withJSONObject: payload)
    return try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: data)
}

private func makeDebugAppRequestEvent(
    requestId: String = "debug-request-1",
    commandId: String = "cmd-debug-1",
    action: String = "snapshot",
    text: String? = nil
) throws -> PickyEventEnvelope {
    var payload: [String: Any] = [
        "id": "event-debug-app",
        "protocolVersion": "2026-07-23",
        "timestamp": "2026-05-01T00:00:00.000Z",
        "type": "debugAppRequested",
        "requestId": requestId,
        "commandId": commandId,
        "action": action,
    ]
    if let text { payload["text"] = text }
    let data = try JSONSerialization.data(withJSONObject: payload)
    return try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: data)
}

private func makePickySettingsRequestEvent(
    requestId: String = "settings-control-1",
    action: String = "set",
    key: String? = "cursor.visible",
    value: Any? = true,
    toggle: Bool? = nil,
    displayId: String? = nil,
    caller: String? = nil
) throws -> PickyEventEnvelope {
    var payload: [String: Any] = [
        "id": "event-settings-control",
        "protocolVersion": "2026-07-23",
        "timestamp": "2026-05-01T00:00:00.000Z",
        "type": "pickySettingsRequested",
        "requestId": requestId,
        "action": action,
    ]
    if let key { payload["key"] = key }
    if let value { payload["value"] = value }
    if let toggle { payload["toggle"] = toggle }
    if let displayId { payload["displayId"] = displayId }
    if let caller { payload["caller"] = caller }
    let data = try JSONSerialization.data(withJSONObject: payload)
    return try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: data)
}

private func makePickleHandoffRequestEvent(empty: Bool = false) throws -> PickyEventEnvelope {
    let payload = empty
        ? #""empty": true,"#
        : #""title": "조사 피클", "instructions": "Sentry 확인","#
    let json = """
    {
      "id": "event-handoff",
      "protocolVersion": "2026-07-23",
      "timestamp": "2026-05-01T00:00:00.000Z",
      "type": "pickleHandoffRequested",
      "requestId": "handoff-request-1",
      "context": {
        "id": "context-handoff",
        "source": "text",
        "capturedAt": "2026-05-01T00:00:00.000Z",
        "transcript": "Sentry 봐줘",
        "cwd": "/tmp/product/backend",
        "screenshots": [],
        "inkMarks": [],
        "warnings": []
      },
      \(payload)
      "cwd": "/tmp/product/backend"
    }
    """
    return try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: Data(json.utf8))
}

@MainActor
private func waitUntil(timeout: TimeInterval = 10, _ predicate: @escaping @MainActor () -> Bool) async throws {
    let deadline = Date().addingTimeInterval(timeout)
    while Date() < deadline {
        if predicate() { return }
        try await Task.sleep(nanoseconds: 5_000_000)
    }
    Issue.record("Timed out waiting for condition")
}

@Suite(.serialized)
@MainActor
struct PickyAgentClientRouterTests {
    /// One connection, to the Host: it routes by session, so the router has no
    /// per-session client to hand out.
    @Test func everySessionIdReachesTheOneHostClient() {
        let primary = StubAgentClient(id: "host")
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let pool = PickyAgentDaemonPool(
            configuration: PickyAgentDaemonPool.Configuration(token: "tok", appSupportRoot: root)
        )
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        #expect((router.client(for: nil) as? StubAgentClient)?.id == "host")
        #expect((router.client(for: "unknown-session") as? StubAgentClient)?.id == "host")
    }

    @Test func connectIsIdempotentForSharedHUDAndCompanionOwners() async throws {
        let primary = StubAgentClient(id: "primary")
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let pool = PickyAgentDaemonPool(
            configuration: PickyAgentDaemonPool.Configuration(token: "tok", appSupportRoot: root)
        )
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)

        await router.connect()
        await router.connect()

        #expect(primary.connectCalls == 1)
    }

    /// The daemon gates macOS-only broadcasts on the registered profile. The
    /// app must claim `desktop` itself instead of relying on the daemon's
    /// legacy capability inference.
    @Test func declaresDesktopProfileWhenRegisteringAppCapabilities() async throws {
        let primary = StubAgentClient(id: "primary")
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let pool = PickyAgentDaemonPool(configuration: .init(token: "tok", appSupportRoot: root))
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)

        await router.connect()
        try await waitUntil { primary.sentCommands.contains { $0.type == .registerAppCapabilities } }

        let registration = try #require(primary.sentCommands.first { $0.type == .registerAppCapabilities })
        #expect(registration.profile == .desktop)
        let encoded = try JSONSerialization.jsonObject(
            with: JSONEncoder.pickyAgentProtocolEncoder().encode(registration)
        ) as? [String: Any]
        #expect(encoded?["profile"] as? String == "desktop")
    }

    @Test func gatesLegacyCommandsUntilCapabilityRegistrationIsSent() async throws {
        let primary = StubAgentClient(id: "primary")
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let pool = PickyAgentDaemonPool(configuration: .init(token: "tok", appSupportRoot: root))
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool, supportsSessionProjectionV2: true)
        let suspension = CapabilityRegistrationSuspension()
        primary.onSendSuspend = { command in
            if command.type == .registerAppCapabilities {
                await suspension.wait()
            }
        }

        await router.connect()
        try await waitUntil { primary.sentCommands.map(\.type) == [.registerAppCapabilities] }

        let legacyCommand = PickyCommandEnvelope(id: "cmd-legacy-after-connect", type: .listMainMessages)
        async let sent: Void = router.send(legacyCommand)
        await Task.yield()
        #expect(primary.sentCommands.map(\.type) == [.registerAppCapabilities])

        suspension.resume()
        try await sent
        #expect(primary.sentCommands.map(\.type) == [.registerAppCapabilities, .listMainMessages])
    }

    /// A daemon that never completes registration must fail the gated command
    /// instead of parking it forever.
    @Test func failsGatedCommandWhenCapabilityRegistrationNeverCompletes() async throws {
        let primary = StubAgentClient(id: "primary")
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let pool = PickyAgentDaemonPool(configuration: .init(token: "tok", appSupportRoot: root))
        let router = PickyAgentClientRouter(
            primaryClient: primary,
            pool: pool,
            supportsSessionProjectionV2: true,
            capabilityRegistrationTimeoutNanoseconds: 50_000_000
        )
        let suspension = CapabilityRegistrationSuspension()
        primary.onSendSuspend = { command in
            if command.type == .registerAppCapabilities {
                await suspension.wait()
            }
        }

        await router.connect()
        try await waitUntil { primary.sentCommands.map(\.type) == [.registerAppCapabilities] }

        await #expect(throws: PickyAgentClientRouterError.self) {
            try await router.send(PickyCommandEnvelope(id: "cmd-gated", type: .listMainMessages))
        }
        #expect(primary.sentCommands.map(\.type) == [.registerAppCapabilities])

        suspension.resume()
    }

    /// A daemon that rejects every registration must not loop through
    /// reconnects forever; the retry budget has to survive the successful send
    /// that always precedes the rejection.
    @Test func stopsReconnectingAfterRepeatedCapabilityRegistrationRejections() async throws {
        let primary = StubAgentClient(id: "primary")
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let pool = PickyAgentDaemonPool(configuration: .init(token: "tok", appSupportRoot: root))
        let router = PickyAgentClientRouter(
            primaryClient: primary,
            pool: pool,
            supportsSessionProjectionV2: true,
            capabilityRegistrationRetryBackoffNanoseconds: 1_000_000
        )

        await router.connect()

        // One more rejection than the retry budget allows.
        for attempt in 1...4 {
            try await waitUntil { primary.sentCommands.filter { $0.type == .registerAppCapabilities }.count == attempt }
            let registrationID = try #require(primary.sentCommands.last(where: { $0.type == .registerAppCapabilities })?.id)
            primary.emit(.protocolEvent(makeErrorEnvelope(
                commandId: registrationID,
                message: "Socket dialect is locked to v1; cannot change to v2"
            )))
            if attempt == 4 { break }
            try await waitUntil { primary.disconnectCalls == attempt }
        }

        // The budget is spent, so the fourth rejection must not reconnect again.
        try await Task.sleep(nanoseconds: 100_000_000)
        #expect(primary.disconnectCalls == 3)
        #expect(primary.sentCommands.filter { $0.type == .registerAppCapabilities }.count == 4)
    }

    @Test func reRegistersAppCapabilitiesWhenPrimaryReconnects() async throws {
        let primary = StubAgentClient(id: "primary")
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let pool = PickyAgentDaemonPool(
            configuration: PickyAgentDaemonPool.Configuration(token: "tok", appSupportRoot: root)
        )
        let router = PickyAgentClientRouter(
            primaryClient: primary,
            pool: pool,
            supportsSessionProjectionV2: true
        )

        await router.connect()
        try await waitUntil { primary.sentCommands.contains { $0.type == .registerAppCapabilities } }
        let registrationsBeforeReconnect = primary.sentCommands.filter { $0.type == .registerAppCapabilities }.count

        primary.emit(.connected)
        try await waitUntil { primary.sentCommands.filter { $0.type == .registerAppCapabilities }.count > registrationsBeforeReconnect }

        let registrations = primary.sentCommands.filter { $0.type == .registerAppCapabilities }
        #expect(registrations.count == registrationsBeforeReconnect + 1)
        #expect(registrations.last?.capabilities == ["pickleHandoff", "pickleBridge", "externalEntry", "pushToTalkControl", "settingsControl", "debugControl", "sessionProjectionV2"])
    }

    /// Starts a v2 router over one stub client and waits for its registration. The returned
    /// closure answers with the registration of the current connection.
    private func makeV2Router() async throws -> (router: PickyAgentClientRouter, host: StubAgentClient, registration: () throws -> PickyCommandEnvelope) {
        let host = StubAgentClient(id: "host")
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let pool = PickyAgentDaemonPool(configuration: .init(token: "tok", appSupportRoot: root))
        let router = PickyAgentClientRouter(primaryClient: host, pool: pool, supportsSessionProjectionV2: true)
        await router.connect()
        try await waitUntil { host.sentCommands.contains { $0.type == .registerAppCapabilities } }
        return (router, host, { try #require(host.sentCommands.last { $0.type == .registerAppCapabilities }) })
    }

    @Test func acceptsOnlyCurrentCorrelatedBootstrapCompletionOnce() async throws {
        let (router, primary, registration) = try await makeV2Router()
        var completions: [Set<String>] = []
        router.onSessionProjectionBootstrapCompletion = { removed in completions.append(removed) }
        let current = try registration()
        primary.emit(projectionSnapshotEvent(sessionID: "keep", epoch: "epoch-1"))
        primary.emit(projectionSnapshotEvent(sessionID: "stale", epoch: "epoch-1"))
        primary.emit(projectionCompletionEvent(epoch: "epoch-1", bootstrapID: current.id, sessionIDs: ["keep"]))
        try await waitUntil { completions.count == 1 }
        #expect(completions == [["stale"]])

        primary.emit(projectionCompletionEvent(epoch: "epoch-1", bootstrapID: current.id, sessionIDs: ["keep"]))
        primary.emit(projectionCompletionEvent(epoch: "other", bootstrapID: current.id, sessionIDs: ["keep"]))
        primary.emit(projectionCompletionEvent(epoch: "epoch-1", bootstrapID: "wrong", sessionIDs: ["keep"]))
        try await Task.sleep(nanoseconds: 20_000_000)
        #expect(completions.count == 1)
    }

    /// The Host marks a completion partial when a daemon did not answer in time, so its
    /// list may omit live sessions. Nothing is removed, and the completion still counts once.
    @Test func partialBootstrapCompletionRemovesNothingAndIsNotApplied() async throws {
        let (router, primary, registration) = try await makeV2Router()
        var completions: [Set<String>] = []
        router.onSessionProjectionBootstrapCompletion = { removed in completions.append(removed) }
        let current = try registration()
        primary.emit(projectionSnapshotEvent(sessionID: "slow-daemon-session", epoch: "epoch-1"))
        primary.emit(projectionSnapshotEvent(sessionID: "keep", epoch: "epoch-1"))
        primary.emit(projectionCompletionEvent(epoch: "epoch-1", bootstrapID: current.id, sessionIDs: ["keep"], partial: true))
        // A later full completion for the same registration is a duplicate, so the card survives it too.
        primary.emit(projectionCompletionEvent(epoch: "epoch-1", bootstrapID: current.id, sessionIDs: ["keep"]))
        try await Task.sleep(nanoseconds: 30_000_000)
        #expect(completions.isEmpty)

        // The next registration prunes what the Host no longer lists.
        primary.emit(.connected)
        try await waitUntil { primary.sentCommands.filter { $0.type == .registerAppCapabilities }.count == 2 }
        let second = try registration()
        primary.emit(projectionSnapshotEvent(sessionID: "keep", epoch: "epoch-2"))
        primary.emit(projectionCompletionEvent(epoch: "epoch-2", bootstrapID: second.id, sessionIDs: ["keep"]))
        try await waitUntil { completions.count == 1 }
        #expect(completions == [["slow-daemon-session"]])
    }

    /// The Host closes a connection with 4000 when its membership changes. The client reconnects and
    /// registers again; until that registration's completion arrives every card stays.
    @Test func droppedConnectionKeepsEveryCardUntilTheNextRegistrationCompletes() async throws {
        let (router, primary, registration) = try await makeV2Router()
        var completions: [Set<String>] = []
        router.onSessionProjectionBootstrapCompletion = { removed in completions.append(removed) }
        let first = try registration()
        primary.emit(projectionSnapshotEvent(sessionID: "keep", epoch: "host-epoch-1"))
        primary.emit(projectionSnapshotEvent(sessionID: "gone", epoch: "host-epoch-1"))
        primary.emit(projectionCompletionEvent(epoch: "host-epoch-1", bootstrapID: first.id, sessionIDs: ["keep", "gone"]))
        try await waitUntil { completions.count == 1 }

        primary.emit(.disconnected)
        // A completion of the dropped registration changes nothing, even if the Host answers late.
        primary.emit(projectionCompletionEvent(epoch: "host-epoch-1", bootstrapID: first.id, sessionIDs: ["keep"]))
        try await Task.sleep(nanoseconds: 20_000_000)
        #expect(completions == [[]])

        primary.emit(.connected)
        try await waitUntil { primary.sentCommands.filter { $0.type == .registerAppCapabilities }.count == 2 }
        let second = try registration()
        #expect(second.id != first.id)
        primary.emit(projectionSnapshotEvent(sessionID: "keep", epoch: "host-epoch-2"))
        primary.emit(projectionCompletionEvent(epoch: "host-epoch-2", bootstrapID: second.id, sessionIDs: ["keep"]))
        try await waitUntil { completions.count == 2 }
        #expect(completions[1] == ["gone"])
    }

    @Test func orderedCompletionAppliesAfterEarlierSnapshotWithoutResurrectingRemovedSession() async throws {
        let primary = StubAgentClient(id: "primary")
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let pool = PickyAgentDaemonPool(configuration: .init(token: "tok", appSupportRoot: root))
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool, supportsSessionProjectionV2: true)
        let storage = PickyRegistrySessionProjectionStorage()
        let viewModel = PickySessionListViewModel(
            client: router,
            notificationCenter: PickyNoopNotificationCenter(),
            sessionProjectionStorage: storage
        )
        let stream = router.events
        let applicationTask = Task { @MainActor in
            for await event in stream {
                viewModel.apply(event)
                if case .sessionProjectionBootstrapCompletion = event { return }
            }
        }
        defer { router.disconnect(); applicationTask.cancel() }

        await router.connect()
        try await waitUntil { primary.sentCommands.contains { $0.type == .registerAppCapabilities } }
        let registration = try #require(primary.sentCommands.last { $0.type == .registerAppCapabilities })
        primary.emit(projectionSnapshotEvent(sessionID: "removed", epoch: "epoch-1"))
        primary.emit(projectionCompletionEvent(epoch: "epoch-1", bootstrapID: registration.id, sessionIDs: []))
        await applicationTask.value

        #expect(storage.session(id: "removed") == nil)
    }

    @Test func mixedEpochSnapshotsPoisonBootstrapUntilReconnect() async throws {
        let (router, primary, registration) = try await makeV2Router()
        var completions: [Set<String>] = []
        router.onSessionProjectionBootstrapCompletion = { removed in completions.append(removed) }
        let firstRegistration = try registration()
        primary.emit(projectionSnapshotEvent(sessionID: "stale", epoch: "epoch-1"))
        primary.emit(projectionSnapshotEvent(sessionID: "stale", epoch: "epoch-2"))
        primary.emit(projectionCompletionEvent(epoch: "epoch-1", bootstrapID: firstRegistration.id, sessionIDs: []))
        try await Task.sleep(nanoseconds: 20_000_000)
        #expect(completions.isEmpty)

        primary.emit(.connected)
        try await waitUntil { primary.sentCommands.filter { $0.type == .registerAppCapabilities }.count == 2 }
        let secondRegistration = try registration()
        primary.emit(projectionSnapshotEvent(sessionID: "stale", epoch: "epoch-3"))
        primary.emit(projectionCompletionEvent(epoch: "epoch-3", bootstrapID: secondRegistration.id, sessionIDs: []))
        try await waitUntil { completions.count == 1 }
        #expect(completions == [["stale"]])
    }

    @Test func keepsV1DialectWhenTheInjectedSessionProjectionConsumerDoesNotSupportV2() async throws {
        let primary = StubAgentClient(id: "primary")
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let pool = PickyAgentDaemonPool(
            configuration: PickyAgentDaemonPool.Configuration(token: "tok", appSupportRoot: root)
        )
        let router = PickyAgentClientRouter(
            primaryClient: primary,
            pool: pool,
            supportsSessionProjectionV2: false
        )

        await router.connect()
        try await waitUntil { primary.sentCommands.contains { $0.type == .registerAppCapabilities } }

        let registration = try #require(primary.sentCommands.first { $0.type == .registerAppCapabilities })
        #expect(registration.capabilities == ["pickleHandoff", "pickleBridge", "externalEntry", "pushToTalkControl", "settingsControl", "debugControl"])
        #expect(!(registration.capabilities?.contains("sessionProjectionV2") ?? false))
    }

    @Test func sendsCompleteExternalEntryWithCapturedContextWhenProviderResolves() async throws {
        let primary = StubAgentClient(id: "primary")
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let pool = PickyAgentDaemonPool(
            configuration: PickyAgentDaemonPool.Configuration(token: "tok", appSupportRoot: root)
        )
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        router.externalEntryContextProvider = { request in
            #expect(request.text == "hello from cli")
            #expect(request.kind == .submitMain)
            return PickyContextPacket(
                id: "context-cli-stub",
                source: "cli",
                capturedAt: Date(timeIntervalSince1970: 0),
                transcript: request.text,
                selectedText: nil,
                cwd: "/tmp/cli-cwd",
                activeApp: nil,
                activeWindow: nil,
                browser: nil,
                screenshots: [],
                inkMarks: [],
                warnings: []
            )
        }

        await router.connect()
        primary.emit(.protocolEvent(try makeExternalEntryRequestEvent()))

        try await waitUntil { primary.sentCommands.contains { $0.type == .completeExternalEntryRequest } }
        let completion = try #require(primary.sentCommands.first { $0.type == .completeExternalEntryRequest })
        #expect(completion.requestId == "external-entry-1")
        #expect(completion.errorMessage == nil)
        #expect(completion.context?.id == "context-cli-stub")
        #expect(completion.context?.source == "cli")
    }

    @Test func sendsCompleteExternalEntryWithErrorMessageWhenProviderThrows() async throws {
        let primary = StubAgentClient(id: "primary")
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let pool = PickyAgentDaemonPool(
            configuration: PickyAgentDaemonPool.Configuration(token: "tok", appSupportRoot: root)
        )
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        struct StubFailure: LocalizedError { var errorDescription: String? { "capture refused" } }
        router.externalEntryContextProvider = { _ in throw StubFailure() }

        await router.connect()
        primary.emit(.protocolEvent(try makeExternalEntryRequestEvent()))

        try await waitUntil { primary.sentCommands.contains { $0.type == .completeExternalEntryRequest } }
        let completion = try #require(primary.sentCommands.first { $0.type == .completeExternalEntryRequest })
        #expect(completion.requestId == "external-entry-1")
        #expect(completion.context == nil)
        #expect(completion.errorMessage == "capture refused")
    }

    @Test func sendsCompletePushToTalkControlWhenHandlerRuns() async throws {
        let primary = StubAgentClient(id: "primary")
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let pool = PickyAgentDaemonPool(
            configuration: PickyAgentDaemonPool.Configuration(token: "tok", appSupportRoot: root)
        )
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        var observedAction: PickyPushToTalkControlAction?
        router.pushToTalkControlHandler = { request in
            observedAction = request.action
        }

        await router.connect()
        primary.emit(.protocolEvent(try makePushToTalkControlRequestEvent(action: "press")))

        try await waitUntil { primary.sentCommands.contains { $0.type == .completePushToTalkControlRequest } }
        let completion = try #require(primary.sentCommands.first { $0.type == .completePushToTalkControlRequest })
        #expect(observedAction == .press)
        #expect(completion.requestId == "ptt-control-1")
        #expect(completion.errorMessage == nil)
    }

    @Test func sendsCompletePickySettingsRequestWithHandlerResult() async throws {
        let primary = StubAgentClient(id: "primary")
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let pool = PickyAgentDaemonPool(
            configuration: PickyAgentDaemonPool.Configuration(token: "tok", appSupportRoot: root)
        )
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        router.pickySettingsControlHandler = { request in
            #expect(request.action == .set)
            #expect(request.key == "cursor.visible")
            #expect(request.value == .bool(true))
            #expect(request.caller == "mainAgent")
            return .object(["key": .string("cursor.visible"), "value": .bool(true)])
        }

        await router.connect()
        primary.emit(.protocolEvent(try makePickySettingsRequestEvent(caller: "mainAgent")))

        try await waitUntil { primary.sentCommands.contains { $0.type == .completePickySettingsRequest } }
        let completion = try #require(primary.sentCommands.first { $0.type == .completePickySettingsRequest })
        #expect(completion.requestId == "settings-control-1")
        #expect(completion.result == .object(["key": .string("cursor.visible"), "value": .bool(true)]))
        #expect(completion.errorCode == nil)
        #expect(completion.errorMessage == nil)
    }

    @Test func sendsCompleteDebugAppWithHandlerResult() async throws {
        let primary = StubAgentClient(id: "primary")
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let pool = PickyAgentDaemonPool(
            configuration: PickyAgentDaemonPool.Configuration(token: "tok", appSupportRoot: root)
        )
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        var observed: PickyDebugAppRequest?
        router.debugChannel.appRequestHandler = { request in
            observed = request
            return .object(["schemaVersion": .number(1)])
        }

        await router.connect()
        primary.emit(.protocolEvent(try makeDebugAppRequestEvent(action: "text", text: "run the build")))

        try await waitUntil { primary.sentCommands.contains { $0.type == .completeDebugApp } }
        let completion = try #require(primary.sentCommands.first { $0.type == .completeDebugApp })
        #expect(observed?.commandId == "cmd-debug-1")
        #expect(observed?.action == .text)
        #expect(observed?.text == "run the build")
        #expect(completion.requestId == "debug-request-1")
        #expect(completion.result == .object(["schemaVersion": .number(1)]))
        #expect(completion.errorCode == nil)
    }

    @Test func sendsCompleteDebugAppWithStructuredErrorWhenHandlerRefuses() async throws {
        let primary = StubAgentClient(id: "primary")
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let pool = PickyAgentDaemonPool(
            configuration: PickyAgentDaemonPool.Configuration(token: "tok", appSupportRoot: root)
        )
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        router.debugChannel.appRequestHandler = { _ in throw PickyDebugControlError.busy("push-to-talk is held") }

        await router.connect()
        primary.emit(.protocolEvent(try makeDebugAppRequestEvent(action: "text", text: "hello")))

        try await waitUntil { primary.sentCommands.contains { $0.type == .completeDebugApp } }
        let completion = try #require(primary.sentCommands.first { $0.type == .completeDebugApp })
        #expect(completion.result == nil)
        #expect(completion.errorCode == "debug.busy")
        #expect(completion.errorMessage?.contains("push-to-talk is held") == true)
    }

    @Test func failsDebugAppRequestBoundedWhenNoHandlerIsWired() async throws {
        let primary = StubAgentClient(id: "primary")
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let pool = PickyAgentDaemonPool(
            configuration: PickyAgentDaemonPool.Configuration(token: "tok", appSupportRoot: root)
        )
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)

        await router.connect()
        primary.emit(.protocolEvent(try makeDebugAppRequestEvent()))

        try await waitUntil { primary.sentCommands.contains { $0.type == .completeDebugApp } }
        let completion = try #require(primary.sentCommands.first { $0.type == .completeDebugApp })
        #expect(completion.result == nil)
        #expect(completion.errorMessage?.isEmpty == false)
    }

    @Test func publishesDebugTraceRecordsOnThePrimaryConnection() async throws {
        let primary = StubAgentClient(id: "primary")
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let pool = PickyAgentDaemonPool(
            configuration: PickyAgentDaemonPool.Configuration(token: "tok", appSupportRoot: root)
        )
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        let record = PickyDebugTraceRecord(
            source: .app,
            name: "interaction.textSubmitted",
            timestamp: Date(timeIntervalSince1970: 0),
            monotonicMs: 1,
            inputId: "11111111-1111-1111-1111-111111111111",
            commandId: "cmd-debug-1"
        )

        await router.connect()
        let delivered = await router.debugChannel.publish([record])
        let emptyDelivered = await router.debugChannel.publish([])

        let published = primary.sentCommands.filter { $0.type == .publishDebugTrace }
        #expect(published.count == 1)
        #expect(published.first?.records == [record])
        // The recorder counts its own loss, so delivery has to be reported back.
        #expect(delivered)
        #expect(emptyDelivered)
    }

    @Test func sendsCompletePushToTalkControlWithErrorMessageWhenHandlerThrows() async throws {
        let primary = StubAgentClient(id: "primary")
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let pool = PickyAgentDaemonPool(
            configuration: PickyAgentDaemonPool.Configuration(token: "tok", appSupportRoot: root)
        )
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        struct StubFailure: LocalizedError { var errorDescription: String? { "button refused" } }
        router.pushToTalkControlHandler = { _ in throw StubFailure() }

        await router.connect()
        primary.emit(.protocolEvent(try makePushToTalkControlRequestEvent(action: "release")))

        try await waitUntil { primary.sentCommands.contains { $0.type == .completePushToTalkControlRequest } }
        let completion = try #require(primary.sentCommands.first { $0.type == .completePushToTalkControlRequest })
        #expect(completion.requestId == "ptt-control-1")
        #expect(completion.errorMessage == "button refused")
    }

    /// The app registers once per connection. Spawning a child opens no second connection, so
    /// ask-back requests from that child and their answers travel over the one registered client.
    @Test func spawningAChildRegistersNothingMoreAndReturnsTheHostClient() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let agentd = root.appendingPathComponent("agentd", isDirectory: true)
        try makeStubAgentdPackage(at: agentd)
        let primary = StubAgentClient(id: "primary")
        let poolFactory = StubChildDaemonSpawner()
        let pool = PickyAgentDaemonPool(
            configuration: PickyAgentDaemonPool.Configuration(
                token: "tok",
                appSupportRoot: root,
                environment: ["PICKY_AGENTD_ROOT": agentd.path, "PATH": "/usr/bin"],
                bundleResourceURL: nil
            ),
            factory: poolFactory
        )
        let router = PickyAgentClientRouter(
            primaryClient: primary,
            pool: pool,
            supportsSessionProjectionV2: true
        )
        await router.connect()
        try await waitUntil { primary.sentCommands.contains { $0.type == .registerAppCapabilities } }

        async let spawned: PickyAgentClient = router.spawnChildClient(sessionId: "pickle-capability", cwd: "/tmp/ws")
        _ = try await poolFactory.waitForRunner(sessionId: "pickle-capability")
        poolFactory.emitReady(for: "pickle-capability")
        let client = try await spawned
        // A running child is not spawned again.
        let again = try await router.spawnChildClient(sessionId: "pickle-capability", cwd: "/tmp/ws")

        #expect((client as? StubAgentClient) === primary)
        #expect((again as? StubAgentClient) === primary)
        #expect(poolFactory.allRunners.count == 1)
        try await Task.sleep(nanoseconds: 20_000_000)
        let registrations = primary.sentCommands.filter { $0.type == .registerAppCapabilities }
        #expect(registrations.count == 1)
        #expect(registrations.first?.capabilities == ["pickleHandoff", "pickleBridge", "externalEntry", "pushToTalkControl", "settingsControl", "debugControl", "sessionProjectionV2"])
        #expect(registrations.first?.profile == .desktop)
    }

    @Test func queuesChildInputUntilSessionLeavesQueued() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let agentd = root.appendingPathComponent("agentd", isDirectory: true)
        try makeStubAgentdPackage(at: agentd)
        let primary = StubAgentClient(id: "primary")
        let poolFactory = StubChildDaemonSpawner()
        let pool = PickyAgentDaemonPool(
            configuration: PickyAgentDaemonPool.Configuration(
                token: "tok",
                appSupportRoot: root,
                environment: ["PICKY_AGENTD_ROOT": agentd.path, "PATH": "/usr/bin"],
                bundleResourceURL: nil
            ),
            factory: poolFactory
        )
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        var projectionSessions: [PickyAgentSession] = []
        router.pickleSessionSummariesProvider = { projectionSessions }

        async let spawned: PickyAgentClient = router.spawnChildClient(sessionId: "pickle-boot", cwd: "/tmp/ws")
        _ = try await poolFactory.waitForRunner(sessionId: "pickle-boot")
        poolFactory.emitReady(for: "pickle-boot")
        let spawnedClient = try await spawned
        let child = try #require(spawnedClient as? StubAgentClient)

        projectionSessions = [makeProjectedSession(id: "pickle-boot", status: .queued)]
        router.sessionProjectionStorageDidChange()

        try await router.send(PickyCommandEnvelope(id: "cmd-follow-queued", type: .followUp, sessionId: "pickle-boot", text: "too early"))
        #expect(!child.sentCommands.contains { $0.id == "cmd-follow-queued" })

        projectionSessions = [makeProjectedSession(id: "pickle-boot", status: .running)]
        router.sessionProjectionStorageDidChange()
        try await waitUntil { child.sentCommands.contains { $0.id == "cmd-follow-queued" } }
    }

    /// Under the v2 dialect the router never sees v1 session events, so boot
    /// state must clear from registry publications. Otherwise the first message
    /// typed into a freshly created Pickle stays queued forever.
    @Test func drainsQueuedChildCommandFromProjectionPublicationUnderV2() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let agentd = root.appendingPathComponent("agentd", isDirectory: true)
        try makeStubAgentdPackage(at: agentd)
        let primary = StubAgentClient(id: "primary")
        let poolFactory = StubChildDaemonSpawner()
        let pool = PickyAgentDaemonPool(
            configuration: PickyAgentDaemonPool.Configuration(
                token: "tok",
                appSupportRoot: root,
                environment: ["PICKY_AGENTD_ROOT": agentd.path, "PATH": "/usr/bin"],
                bundleResourceURL: nil
            ),
            factory: poolFactory
        )
        let router = PickyAgentClientRouter(
            primaryClient: primary,
            pool: pool,
            supportsSessionProjectionV2: true
        )
        var projectionSessions: [PickyAgentSession] = []
        router.pickleSessionSummariesProvider = { projectionSessions }

        async let spawned: PickyAgentClient = router.spawnChildClient(sessionId: "pickle-boot", cwd: "/tmp/ws")
        _ = try await poolFactory.waitForRunner(sessionId: "pickle-boot")
        poolFactory.emitReady(for: "pickle-boot")
        let childClient = try await spawned as? StubAgentClient

        // The empty Pickle is still booting, so the first message is queued.
        try await router.send(PickyCommandEnvelope(id: "cmd-first", type: .steer, sessionId: "pickle-boot", text: "start please"))
        #expect(childClient?.sentCommands.contains { $0.id == "cmd-first" } != true)

        // The registry publishes the session as ready; only v2 frames exist.
        projectionSessions = [PickyAgentSession(
            id: "pickle-boot",
            title: "Empty pickle",
            status: .waiting_for_input,
            cwd: "/tmp/ws",
            createdAt: Date(),
            updatedAt: Date(),
            lastSummary: nil,
            logs: [],
            tools: [],
            artifacts: [],
            changedFiles: [],
            messages: []
        )]
        router.sessionProjectionStorageDidChange()

        try await waitUntil { childClient?.sentCommands.contains { $0.id == "cmd-first" } == true }
    }

    @Test func handlesPrimaryPickleHandoffRequestBySpawningChildAndCompletingPrimaryRequest() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let agentd = root.appendingPathComponent("agentd", isDirectory: true)
        try makeStubAgentdPackage(at: agentd)
        let primary = StubAgentClient(id: "primary")
        let poolFactory = StubChildDaemonSpawner()
        let pool = PickyAgentDaemonPool(
            configuration: PickyAgentDaemonPool.Configuration(
                token: "tok",
                appSupportRoot: root,
                environment: ["PICKY_AGENTD_ROOT": agentd.path, "PATH": "/usr/bin"],
                bundleResourceURL: nil
            ),
            factory: poolFactory
        )
        let router = PickyAgentClientRouter(
            primaryClient: primary,
            pool: pool,
            handoffPickleSessionIdFactory: { "pickle-handoff" },
            notificationPreferencesProvider: PickyStubNotificationPreferences(notificationPreferences: PickyNotificationPreferences(
                notifyMainOnCompletionForNewPickles: true,
                notifyMacOSOnCompletionForNewPickles: true
            )),
            supportsSessionProjectionV2: true
        )
        var projectionSessions: [PickyAgentSession] = []
        router.pickleSessionSummariesProvider = { projectionSessions }

        await router.connect()
        try await waitUntil {
            primary.sentCommands.contains { $0.type == .registerAppCapabilities && $0.capabilities?.contains("sessionProjectionV2") == true }
        }
        async let runner = poolFactory.waitForRunner(sessionId: "pickle-handoff")
        primary.emit(.protocolEvent(try makePickleHandoffRequestEvent()))
        _ = try await runner
        poolFactory.emitReady(for: "pickle-handoff")
        try await waitUntil { primary.sentCommands.contains(where: { $0.type == .createPickleFromHandoff }) }
        try await Task.sleep(nanoseconds: 50_000_000)
        #expect(!primary.sentCommands.contains(where: { $0.type == .completePickleHandoff }))

        let childCommand = try #require(primary.sentCommands.first { $0.type == .createPickleFromHandoff })
        #expect(childCommand.sessionId == "pickle-handoff")
        #expect(childCommand.context?.id == "context-handoff")
        #expect(childCommand.title == "조사 피클")
        #expect(childCommand.instructions == "Sentry 확인")
        #expect(childCommand.cwd == "/tmp/product/backend")
        #expect(childCommand.notifyMainOnCompletion == true)
        #expect(childCommand.notifyMacOSOnCompletion == true)

        projectionSessions = [PickyAgentSession(
            id: "pickle-handoff",
            title: "조사 피클",
            status: .running,
            cwd: "/tmp/product/backend",
            createdAt: Date(),
            updatedAt: Date(),
            logs: [],
            tools: [],
            artifacts: [],
            changedFiles: []
        )]
        router.sessionProjectionStorageDidChange()
        try await waitUntil { primary.sentCommands.contains(where: { $0.type == .completePickleHandoff }) }
        let completion = try #require(primary.sentCommands.first(where: { $0.type == .completePickleHandoff }))
        #expect(completion.requestId == "handoff-request-1")
        #expect(completion.sessionId == "pickle-handoff")
        #expect(completion.title == "조사 피클")
        #expect(completion.cwd == "/tmp/product/backend")
    }

    @Test func handlesBlankPickleHandoffRequestByCreatingAnEmptySessionWithoutRunningAnything() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let agentd = root.appendingPathComponent("agentd", isDirectory: true)
        try makeStubAgentdPackage(at: agentd)
        let primary = StubAgentClient(id: "primary")
        let poolFactory = StubChildDaemonSpawner()
        let pool = PickyAgentDaemonPool(
            configuration: PickyAgentDaemonPool.Configuration(
                token: "tok",
                appSupportRoot: root,
                environment: ["PICKY_AGENTD_ROOT": agentd.path, "PATH": "/usr/bin"],
                bundleResourceURL: nil
            ),
            factory: poolFactory
        )
        let router = PickyAgentClientRouter(
            primaryClient: primary,
            pool: pool,
            handoffPickleSessionIdFactory: { "pickle-blank" },
            notificationPreferencesProvider: PickyStubNotificationPreferences(notificationPreferences: PickyNotificationPreferences(
                notifyMainOnCompletionForNewPickles: true,
                notifyMacOSOnCompletionForNewPickles: false
            )),
            supportsSessionProjectionV2: true
        )
        var projectionSessions: [PickyAgentSession] = []
        router.pickleSessionSummariesProvider = { projectionSessions }

        await router.connect()
        try await waitUntil {
            primary.sentCommands.contains { $0.type == .registerAppCapabilities && $0.capabilities?.contains("sessionProjectionV2") == true }
        }
        async let runner = poolFactory.waitForRunner(sessionId: "pickle-blank")
        primary.emit(.protocolEvent(try makePickleHandoffRequestEvent(empty: true)))
        _ = try await runner
        poolFactory.emitReady(for: "pickle-blank")
        try await waitUntil { primary.sentCommands.contains(where: { $0.type == .createEmptyPickleSession }) }

        let childCommands = primary.sentCommands
        #expect(!childCommands.contains(where: { $0.type == .createPickleFromHandoff }))
        let childCommand = try #require(childCommands.first { $0.type == .createEmptyPickleSession })
        #expect(childCommand.sessionId == "pickle-blank")
        #expect(childCommand.context?.cwd == "/tmp/product/backend")
        #expect(childCommand.instructions == nil)
        #expect(childCommand.notifyMainOnCompletion == true)
        #expect(childCommand.notifyMacOSOnCompletion == false)

        projectionSessions = [PickyAgentSession(
            id: "pickle-blank",
            title: "Untitled",
            status: .waiting_for_input,
            cwd: "/tmp/product/backend",
            createdAt: Date(),
            updatedAt: Date(),
            logs: [],
            tools: [],
            artifacts: [],
            changedFiles: []
        )]
        router.sessionProjectionStorageDidChange()
        try await waitUntil { primary.sentCommands.contains(where: { $0.type == .completePickleHandoff }) }
        let completion = try #require(primary.sentCommands.first(where: { $0.type == .completePickleHandoff }))
        #expect(completion.requestId == "handoff-request-1")
        #expect(completion.sessionId == "pickle-blank")
        #expect(completion.errorMessage == nil)
    }

    /// An ask-back request from a child daemon reaches the app over the one connection, and its
    /// answer goes back over that same client, where the Host routes it by `requestId`.
    @Test func handlesChildPickleCompletionBridgeRequestByNotifyingMainAndAnsweringOnTheHostClient() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let agentd = root.appendingPathComponent("agentd", isDirectory: true)
        try makeStubAgentdPackage(at: agentd)
        let primary = StubAgentClient(id: "primary")
        let poolFactory = StubChildDaemonSpawner()
        let pool = PickyAgentDaemonPool(
            configuration: PickyAgentDaemonPool.Configuration(
                token: "tok",
                appSupportRoot: root,
                environment: ["PICKY_AGENTD_ROOT": agentd.path, "PATH": "/usr/bin"],
                bundleResourceURL: nil
            ),
            factory: poolFactory
        )
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        router.completionNotificationCoordinator = PickyCompletionNotificationCoordinator(
            notificationCenter: PickyNoopNotificationCenter(),
            deliverMain: { envelope in try await router.deliverCompletionToPrimary(envelope) }
        )
        await router.connect()

        async let spawned: PickyAgentClient = router.spawnChildClient(sessionId: "pickle-completion", cwd: "/tmp/ws")
        _ = try await poolFactory.waitForRunner(sessionId: "pickle-completion")
        poolFactory.emitReady(for: "pickle-completion")
        _ = try await spawned
        let child = primary

        child.emit(.protocolEvent(try makePickleBridgeRequestEvent(
            operation: "notifyMainOfPickleCompletion",
            sessionId: "pickle-completion",
            prompt: "Pickle finished prompt",
            cwd: "/tmp/ws",
            completionId: "pickle-completion:12",
            title: "Pickle completion",
            status: "completed",
            summary: "Finished cleanly",
            notifyMainOnCompletion: true,
            notifyMacOSOnCompletion: false
        )))

        try await waitUntil { primary.sentCommands.contains { $0.type == .notifyMainOfPickleCompletion } }
        let notify = try #require(primary.sentCommands.first { $0.type == .notifyMainOfPickleCompletion })
        #expect(notify.sessionId == "pickle-completion")
        #expect(notify.prompt == "Pickle finished prompt")
        #expect(notify.cwd == "/tmp/ws")
        #expect(notify.completionId == "pickle-completion:12")
        #expect(notify.status == .completed)
        #expect(notify.summary == "Finished cleanly")
        #expect(notify.notifyMainOnCompletion == true)
        #expect(notify.notifyMacOSOnCompletion == false)
        // The answer waits for the owner's acknowledgement of the delivery.
        #expect(!primary.sentCommands.contains { $0.type == .completePickleBridgeRequest })

        primary.emit(.protocolEvent(makeAckEnvelope(commandId: notify.id)))
        try await waitUntil { primary.sentCommands.contains { $0.type == .completePickleBridgeRequest } }
        let ack = try #require(primary.sentCommands.first { $0.type == .completePickleBridgeRequest })
        #expect(ack.requestId == "bridge-request-1")
        #expect(ack.delivered == true)

        let bellUpdate = Task { try await router.send(PickyCommandEnvelope(type: .setNotifyMainOnCompletion, sessionId: "pickle-completion", enabled: false)) }
        try await waitUntil {
            child.sentCommands.contains {
                $0.type == .setNotifyMainOnCompletion
                    && $0.sessionId == "pickle-completion"
                    && $0.enabled == false
            }
        }
        let childBell = try #require(child.sentCommands.last(where: { $0.type == .setNotifyMainOnCompletion }))
        child.emit(.protocolEvent(makeAckEnvelope(commandId: childBell.id)))
        try await bellUpdate.value
    }

    /// Releasing a Pickle's child stops that daemon and nothing else: the one connection to the
    /// Host, which every other Pickle shares, stays up.
    @Test func releaseChildAsksPoolToTerminateAndKeepsTheConnection() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let agentd = root.appendingPathComponent("agentd", isDirectory: true)
        try makeStubAgentdPackage(at: agentd)
        let primary = StubAgentClient(id: "primary")
        let poolFactory = StubChildDaemonSpawner()
        let pool = PickyAgentDaemonPool(
            configuration: PickyAgentDaemonPool.Configuration(
                token: "tok",
                appSupportRoot: root,
                environment: ["PICKY_AGENTD_ROOT": agentd.path, "PATH": "/usr/bin"],
                bundleResourceURL: nil
            ),
            factory: poolFactory
        )
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)

        async let spawned: PickyAgentClient = router.spawnChildClient(sessionId: "pickle-r", cwd: "/tmp/ws")
        _ = try await poolFactory.waitForRunner(sessionId: "pickle-r")
        poolFactory.emitReady(for: "pickle-r")
        let client = try await spawned
        let stubClient = client as? StubAgentClient

        router.releaseChild(sessionId: "pickle-r")
        #expect(stubClient?.disconnectCalls == 0)
        #expect(pool.endpoint(for: "pickle-r") == nil)
        try await waitUntil { poolFactory.runners["pickle-r"]?.terminationCount == 1 }
    }

    @Test func sendFailsExplicitlyWhenKnownChildEndpointIsMissing() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let agentd = root.appendingPathComponent("agentd", isDirectory: true)
        try makeStubAgentdPackage(at: agentd)
        let primary = StubAgentClient(id: "primary")
        let poolFactory = StubChildDaemonSpawner()
        let pool = PickyAgentDaemonPool(
            configuration: PickyAgentDaemonPool.Configuration(
                token: "tok",
                appSupportRoot: root,
                environment: ["PICKY_AGENTD_ROOT": agentd.path, "PATH": "/usr/bin"],
                bundleResourceURL: nil
            ),
            factory: poolFactory
        )
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)

        async let spawned: PickyAgentClient = router.spawnChildClient(sessionId: "pickle-missing", cwd: "/tmp/ws")
        _ = try await poolFactory.waitForRunner(sessionId: "pickle-missing")
        poolFactory.emitReady(for: "pickle-missing")
        _ = try await spawned
        router.releaseChild(sessionId: "pickle-missing")

        do {
            try await router.send(PickyCommandEnvelope(type: .steer, sessionId: "pickle-missing", text: "continue"))
            Issue.record("Expected missing child endpoint error")
        } catch let error as PickyAgentClientRouterError {
            #expect(error == .missingChildEndpoint(sessionId: "pickle-missing"))
        }
        #expect(primary.sentCommands.isEmpty)
    }

    @Test func concurrentInlineHistoryLoadsThroughRouterKeepCompleteArgumentsAndResults() async throws {
        let primary = StubAgentClient(id: "primary")
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let pool = PickyAgentDaemonPool(
            configuration: .init(token: "tok", appSupportRoot: root)
        )
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        let client: any PickyAgentClient = router
        defer { router.disconnect() }
        await router.connect()
        try await waitUntil { primary.sentCommands.contains { $0.type == .registerAppCapabilities } }

        primary.onSendInject = { [weak primary] command in
            guard command.type == .getToolHistoryDetail,
                  let sessionID = command.sessionId, let toolID = command.toolCallId,
                  let file = command.expectedSessionFile, let part = command.part else { return }
            let result = PickyToolHistoryDetailResult(
                sessionId: sessionID, requestId: command.id, toolCallId: toolID,
                expectedSessionFile: file, part: part, status: .ready,
                text: command.cursor == nil ? "\(toolID)-\(part.rawValue)-" : "tail",
                nextCursor: command.cursor == nil ? "page-2" : nil
            )
            // Reply during send: subscriptions must exist before any request leaves.
            primary?.emit(.protocolEvent(PickyEventEnvelope(
                id: "reply-\(command.id)", protocolVersion: pickyAgentProtocolVersion,
                timestamp: Date(), event: .toolHistoryDetailResult(result)
            )))
        }

        let tools = (0..<8).map { PickyToolActivity(toolCallId: "tool-\($0)", name: "write", status: "succeeded") }
        let snapshot = PickyToolHistorySnapshot(tools: tools, sessionFilePath: "/tmp/history.jsonl")
        let history = PickyToolHistoryViewerModel(title: "History", snapshot: snapshot, scope: .session,
            refresh: { snapshot }) { toolID, file, part, cursor in
                try await client.getToolHistoryDetail(sessionId: "session", toolCallId: toolID,
                    expectedSessionFile: file, part: part, cursor: cursor)
            }
        var loads: [Task<Void, Never>] = []
        for tool in tools {
            let arguments = try #require(history.inlineArguments(toolCallID: tool.id))
            let result = try #require(history.inlineDetail(toolCallID: tool.id))
            loads.append(arguments.load(part: .arguments))
            loads.append(result.load(part: .result))
        }
        for load in loads { await load.value }
        for tool in tools {
            let arguments = try #require(history.inlineArguments(toolCallID: tool.id))
            let result = try #require(history.inlineDetail(toolCallID: tool.id))
            #expect(arguments.state == .ready)
            #expect(result.state == .ready)
            #expect(arguments.text == "\(tool.id)-arguments-tail")
            #expect(result.text == "\(tool.id)-result-tail")
        }
    }

    @Test func toolDetailForAReleasedChildDoesNotRespawnIt() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let agentd = root.appendingPathComponent("agentd", isDirectory: true)
        try makeStubAgentdPackage(at: agentd)
        let primary = StubAgentClient(id: "primary")
        let poolFactory = StubChildDaemonSpawner()
        let pool = PickyAgentDaemonPool(
            configuration: PickyAgentDaemonPool.Configuration(
                token: "tok",
                appSupportRoot: root,
                environment: ["PICKY_AGENTD_ROOT": agentd.path, "PATH": "/usr/bin"],
                bundleResourceURL: nil
            ),
            factory: poolFactory
        )
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        await router.connect()

        async let spawned: PickyAgentClient = router.spawnChildClient(sessionId: "pickle-restored", cwd: "/tmp/ws")
        let firstRunner = try await poolFactory.waitForRunner(sessionId: "pickle-restored")
        poolFactory.emitReady(for: "pickle-restored")
        _ = try await spawned
        let liveCommand = PickyCommandEnvelope(toolHistorySessionID: "pickle-restored", toolCallId: "tool", expectedSessionFile: "/tmp/source.jsonl", part: .arguments)
        try await router.send(liveCommand)
        #expect(primary.sentCommands.contains(liveCommand))
        router.releaseChild(sessionId: "pickle-restored")
        primary.emit(.protocolEvent(makeSessionUpdatedEvent(id: "pickle-restored", status: .completed)))
        await Task.yield()

        let command = PickyCommandEnvelope(toolHistorySessionID: "pickle-restored", toolCallId: "tool", expectedSessionFile: "/tmp/source.jsonl", part: .result)
        try await router.send(command)
        // Read-only history of a released child is never a reason to start its daemon again.
        #expect(poolFactory.runners["pickle-restored"] === firstRunner)
        #expect(firstRunner.launchCount == 1)
        #expect(primary.sentCommands.contains(command))
        router.disconnect()
    }

    @Test func sendRespawnsRetiredChildSessionFromCacheBeforeForwardingInput() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let agentd = root.appendingPathComponent("agentd", isDirectory: true)
        try makeStubAgentdPackage(at: agentd)
        let primary = StubAgentClient(id: "primary")
        let poolFactory = StubChildDaemonSpawner()
        let pool = PickyAgentDaemonPool(
            configuration: PickyAgentDaemonPool.Configuration(
                token: "tok",
                appSupportRoot: root,
                environment: ["PICKY_AGENTD_ROOT": agentd.path, "PATH": "/usr/bin"],
                bundleResourceURL: nil
            ),
            factory: poolFactory
        )
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        router.pickleSessionSummariesProvider = {
            [makeProjectedSession(id: "pickle-restored", status: .completed)]
        }
        await router.connect()

        async let spawned: PickyAgentClient = router.spawnChildClient(sessionId: "pickle-restored", cwd: "/tmp/ws")
        let firstRunner = try await poolFactory.waitForRunner(sessionId: "pickle-restored")
        poolFactory.emitReady(for: "pickle-restored")
        _ = try await spawned
        router.releaseChild(sessionId: "pickle-restored")
        // The Host allows one live daemon per session, so the respawn follows the released child's exit.
        firstRunner.emitTermination(exitCode: 0)
        router.sessionProjectionStorageDidChange()
        await Task.yield()

        async let sent: Void = router.send(PickyCommandEnvelope(type: .followUp, sessionId: "pickle-restored", text: "continue"))
        let deadline = Date().addingTimeInterval(2)
        while Date() < deadline {
            if let runner = poolFactory.runners["pickle-restored"], runner !== firstRunner, runner.launchCount > 0 {
                // The child is being started; the follow-up has not been sent yet.
                #expect(!primary.sentCommands.contains { $0.type == .followUp })
                poolFactory.emitReady(for: "pickle-restored")
                break
            }
            try await Task.sleep(nanoseconds: 5_000_000)
        }
        try await sent

        let respawned = try #require(poolFactory.runners["pickle-restored"])
        #expect(respawned !== firstRunner)
        #expect(respawned.launchCount == 1)
        #expect(primary.sentCommands.last?.type == .followUp)
        #expect(primary.sentCommands.last?.sessionId == "pickle-restored")
    }

    /// A child that exited on its own (no release) keeps its card, and the next follow-up starts
    /// it again before the input is sent. The Host holds the command while the child starts.
    @Test func sendRespawnsExitedChildSessionBeforeForwardingInput() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let agentd = root.appendingPathComponent("agentd", isDirectory: true)
        try makeStubAgentdPackage(at: agentd)
        let primary = StubAgentClient(id: "primary")
        let poolFactory = StubChildDaemonSpawner()
        let pool = PickyAgentDaemonPool(
            configuration: PickyAgentDaemonPool.Configuration(
                token: "tok",
                appSupportRoot: root,
                environment: ["PICKY_AGENTD_ROOT": agentd.path, "PATH": "/usr/bin"],
                bundleResourceURL: nil
            ),
            factory: poolFactory
        )
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        router.pickleSessionSummariesProvider = {
            [makeProjectedSession(id: "pickle-exited", status: .completed, cwd: "/tmp/exited-ws")]
        }
        await router.connect()

        async let spawned: PickyAgentClient = router.spawnChildClient(sessionId: "pickle-exited", cwd: "/tmp/exited-ws")
        let firstRunner = try await poolFactory.waitForRunner(sessionId: "pickle-exited")
        poolFactory.emitReady(for: "pickle-exited")
        _ = try await spawned
        router.sessionProjectionStorageDidChange()
        firstRunner.emitTermination(exitCode: 9)
        try await waitUntil { pool.endpoint(for: "pickle-exited") == nil }

        async let sent: Void = router.send(PickyCommandEnvelope(type: .followUp, sessionId: "pickle-exited", text: "again"))
        let deadline = Date().addingTimeInterval(2)
        while Date() < deadline {
            if let runner = poolFactory.runners["pickle-exited"], runner !== firstRunner, runner.launchCount > 0 {
                #expect(!primary.sentCommands.contains { $0.type == .followUp })
                poolFactory.emitReady(for: "pickle-exited")
                break
            }
            try await Task.sleep(nanoseconds: 5_000_000)
        }
        try await sent
        router.sessionProjectionStorageDidChange()

        let respawned = try #require(poolFactory.runners["pickle-exited"])
        #expect(respawned !== firstRunner)
        try await waitUntil { primary.sentCommands.contains { $0.type == .followUp && $0.sessionId == "pickle-exited" } }
    }

    @Test func queuesInputWhileRestoredChildSessionIsBootingEvenWhenCachedStatusIsCompleted() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let agentd = root.appendingPathComponent("agentd", isDirectory: true)
        try makeStubAgentdPackage(at: agentd)
        let primary = StubAgentClient(id: "primary")
        let poolFactory = StubChildDaemonSpawner()
        let pool = PickyAgentDaemonPool(
            configuration: PickyAgentDaemonPool.Configuration(
                token: "tok",
                appSupportRoot: root,
                environment: ["PICKY_AGENTD_ROOT": agentd.path, "PATH": "/usr/bin"],
                bundleResourceURL: nil
            ),
            factory: poolFactory
        )
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        router.pickleSessionSummariesProvider = {
            [makeProjectedSession(id: "pickle-boot-completed", status: .completed)]
        }
        await router.connect()

        async let spawned: PickyAgentClient = router.spawnChildClient(sessionId: "pickle-boot-completed", cwd: "/tmp/ws")
        _ = try await poolFactory.waitForRunner(sessionId: "pickle-boot-completed")
        router.sessionProjectionStorageDidChange()
        await Task.yield()

        try await router.send(PickyCommandEnvelope(type: .followUp, sessionId: "pickle-boot-completed", text: "continue"))
        poolFactory.emitReady(for: "pickle-boot-completed")
        _ = try await spawned
        router.sessionProjectionStorageDidChange()

        let deadline = Date().addingTimeInterval(2)
        while Date() < deadline, !primary.sentCommands.contains(where: { $0.type == .followUp }) {
            try await Task.sleep(nanoseconds: 5_000_000)
        }
        let drainedFollowUp = primary.sentCommands.contains { command in
            command.type == .followUp && command.sessionId == "pickle-boot-completed"
        }
        #expect(drainedFollowUp)
    }


    @Test func pickleBridgeListReadsV2ProjectionStorageAfterBootstrap() async throws {
        let primary = StubAgentClient(id: "primary")
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let pool = PickyAgentDaemonPool(
            configuration: PickyAgentDaemonPool.Configuration(token: "tok", appSupportRoot: root)
        )
        let router = PickyAgentClientRouter(
            primaryClient: primary,
            pool: pool,
            supportsSessionProjectionV2: true
        )
        let storage = PickyRegistrySessionProjectionStorage()
        let viewModel = PickySessionListViewModel(client: router, sessionProjectionStorage: storage)
        router.pickleSessionSummariesProvider = { storage.sessionSummariesForCLI() }
        viewModel.onSessionProjectionStorageChanged = { router.sessionProjectionStorageDidChange() }
        viewModel.start()
        defer { viewModel.stop() }

        try await waitUntil {
            primary.sentCommands.contains { $0.type == .registerAppCapabilities && $0.capabilities?.contains("sessionProjectionV2") == true }
        }
        let snapshotJSON = """
        {
          "sessionId":"v2-bridge-pickle","epoch":"bridge-epoch","revision":1,"complete":true,"omittedFields":[],
          "projection":{"id":"v2-bridge-pickle","title":"V2 Bridge","status":"running","cwd":"/tmp/v2","createdAt":"2026-08-25T00:00:00.000Z","updatedAt":"2026-08-25T00:00:01.000Z","finalAnswer":"Available to CLI","archived":true,"archivedAt":"2026-08-25T00:00:02.000Z"}
        }
        """
        let snapshot = try JSONDecoder.pickyAgentProtocolDecoder().decode(
            PickySessionProjectionSnapshot.self,
            from: Data(snapshotJSON.utf8)
        )
        primary.emit(.protocolEvent(PickyEventEnvelope(
            id: "v2-bridge-bootstrap",
            protocolVersion: pickyAgentProtocolVersion,
            timestamp: Date(),
            event: .sessionProjectionSnapshot(snapshot)
        )))
        try await waitUntil { storage.session(id: "v2-bridge-pickle") != nil }

        primary.emit(.protocolEvent(try makePickleBridgeRequestEvent(operation: "listSessions")))
        try await waitUntil {
            primary.sentCommands.contains {
                $0.type == .completePickleBridgeRequest
                    && $0.sessions?.contains(where: { $0.id == "v2-bridge-pickle" }) == true
            }
        }
        let session = try #require(primary.sentCommands.last { $0.type == .completePickleBridgeRequest }?.sessions?.first)
        #expect(session.finalAnswer == "Available to CLI")
        #expect(session.archived == true)
        #expect(session.archivedAt != nil)
    }

    @Test func pickleBridgeRoutesV2ProjectionSessionsForAllSessionCommands() async throws {
        let primary = StubAgentClient(id: "primary")
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let pool = PickyAgentDaemonPool(
            configuration: PickyAgentDaemonPool.Configuration(token: "tok", appSupportRoot: root)
        )
        let session = PickyAgentSession(
            id: "v2-command-pickle",
            title: "V2 command",
            status: .running,
            cwd: "/tmp/v2",
            createdAt: Date(),
            updatedAt: Date(),
            logs: [],
            tools: [],
            artifacts: [],
            changedFiles: []
        )
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        router.pickleSessionSummariesProvider = { [session] }
        await router.connect()

        primary.onSendInject = { command in
            if command.type == .abort || command.type == .setSessionArchived {
                primary.emit(.protocolEvent(makeAckEnvelope(commandId: command.id)))
            }
        }
        for (operation, commandType) in [("steer", PickyCommandType.steer), ("followUp", .followUp), ("abort", .abort)] {
            primary.emit(.protocolEvent(try makePickleBridgeRequestEvent(
                operation: operation,
                sessionId: session.id,
                text: commandType == .abort ? nil : "continue"
            )))
            try await waitUntil {
                primary.sentCommands.contains { $0.type == commandType && $0.sessionId == session.id }
                    && primary.sentCommands.contains { $0.type == .completePickleBridgeRequest && $0.session?.id == session.id }
            }
        }

        for archived in [true, false] {
            primary.emit(.protocolEvent(try makePickleBridgeRequestEvent(
                operation: "setArchived",
                sessionId: session.id,
                archived: archived
            )))
            try await waitUntil {
                primary.sentCommands.contains { $0.type == .setSessionArchived && $0.sessionId == session.id && $0.archived == archived }
                    && primary.sentCommands.contains { $0.type == .completePickleBridgeRequest && $0.delivered == true }
            }
        }
    }

    /// Regression: the list reply used to carry every Pickle's full tool and log
    /// history, which grew past the daemon's websocket frame limit and crashed it.
    @Test func pickleBridgeListOmitsActivityHistoriesButKeepsCliFields() async throws {
        let primary = StubAgentClient(id: "primary")
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let pool = PickyAgentDaemonPool(
            configuration: PickyAgentDaemonPool.Configuration(token: "tok", appSupportRoot: root)
        )
        var session = PickyAgentSession(
            id: "history-pickle",
            title: "History",
            status: .completed,
            cwd: "/tmp/history",
            createdAt: Date(),
            updatedAt: Date(),
            lastSummary: "summary",
            logs: [String(repeating: "log ", count: 1_000)],
            tools: [PickyToolActivity(toolCallId: "tool-1", name: "bash", status: "succeeded", resultPreview: String(repeating: "x", count: 10_000))],
            artifacts: [],
            changedFiles: []
        )
        session.finalAnswer = "Available to CLI"
        session.archived = true
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        router.pickleSessionSummariesProvider = { [session] }
        await router.connect()

        primary.emit(.protocolEvent(try makePickleBridgeRequestEvent(operation: "listSessions")))
        try await waitUntil {
            primary.sentCommands.contains { $0.type == .completePickleBridgeRequest && $0.sessions?.first?.id == "history-pickle" }
        }
        let listed = try #require(primary.sentCommands.last { $0.type == .completePickleBridgeRequest }?.sessions?.first)
        #expect(listed.tools.isEmpty)
        #expect(listed.logs.isEmpty)
        #expect(listed.title == "History")
        #expect(listed.cwd == "/tmp/history")
        #expect(listed.status == .completed)
        #expect(listed.lastSummary == "summary")
        #expect(listed.finalAnswer == "Available to CLI")
        #expect(listed.archived == true)
        // Commands that act on one Pickle still see its full live state.
        #expect(router.pickleSessionSummary(id: "history-pickle")?.tools.count == 1)
    }

    @Test func pickleBridgeListIncludesDockGroupsWithCachedSessions() async throws {
        let primary = StubAgentClient(id: "primary")
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let pool = PickyAgentDaemonPool(
            configuration: PickyAgentDaemonPool.Configuration(token: "tok", appSupportRoot: root)
        )
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        router.dockGroupsProvider = {
            [PickyDockGroupPayload(
                id: "research",
                name: "Research",
                color: 6,
                memberSessionIds: ["grouped-pickle"],
                collapsed: false
            )]
        }

        await router.connect()
        primary.emit(.protocolEvent(makeSessionUpdatedEvent(id: "grouped-pickle")))
        primary.emit(.protocolEvent(try makePickleBridgeRequestEvent(operation: "listSessions")))

        try await waitUntil {
            primary.sentCommands.contains { $0.type == .completePickleBridgeRequest && $0.groups?.first?.id == "research" }
        }
        let groups = try #require(primary.sentCommands.last { $0.type == .completePickleBridgeRequest }?.groups)
        #expect(groups == [PickyDockGroupPayload(
            id: "research",
            name: "Research",
            color: 6,
            memberSessionIds: ["grouped-pickle"],
            collapsed: false
        )])
    }

    @Test func pickleBridgeRoutesGroupManagementToAppOwnerAndReturnsUpdatedGroups() async throws {
        let primary = StubAgentClient(id: "primary")
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let pool = PickyAgentDaemonPool(
            configuration: PickyAgentDaemonPool.Configuration(token: "tok", appSupportRoot: root)
        )
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        var received: PickyDockGroupManagementRequest?
        router.dockGroupsManager = { request in
            received = request
            return [PickyDockGroupPayload(
                id: "research",
                name: "Research",
                color: 6,
                memberSessionIds: request.sessionIds,
                collapsed: false
            )]
        }

        await router.connect()
        primary.emit(.protocolEvent(try makePickleBridgeRequestEvent(
            operation: "manageGroups",
            groupAction: "addMembers",
            groupId: "research",
            sessionIds: ["pickle-1", "pickle-2"]
        )))

        try await waitUntil {
            primary.sentCommands.contains { $0.type == .completePickleBridgeRequest && $0.groups?.first?.memberSessionIds == ["pickle-1", "pickle-2"] }
        }
        #expect(received == PickyDockGroupManagementRequest(
            action: .addMembers,
            groupId: "research",
            name: nil,
            sessionIds: ["pickle-1", "pickle-2"]
        ))
    }

    @Test func pickleBridgeRoutesArchiveAndDeleteThroughTheOwningClient() async throws {
        let primary = StubAgentClient(id: "primary")
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let pool = PickyAgentDaemonPool(
            configuration: PickyAgentDaemonPool.Configuration(token: "tok", appSupportRoot: root)
        )
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        var deletedSessionIDs: [String] = []
        router.pickleDeletionCleanupHandler = { deletedSessionIDs.append($0) }
        primary.onSendInject = { command in
            if command.type == .deleteSession || command.type == .setSessionArchived {
                primary.emit(.protocolEvent(makeAckEnvelope(commandId: command.id)))
            }
        }

        await router.connect()
        primary.emit(.protocolEvent(makeSessionUpdatedEvent(id: "pickle-manage")))
        primary.emit(.protocolEvent(try makePickleBridgeRequestEvent(
            operation: "setArchived",
            sessionId: "pickle-manage",
            archived: true
        )))
        try await waitUntil {
            primary.sentCommands.contains { $0.type == .setSessionArchived && $0.sessionId == "pickle-manage" && $0.archived == true }
                && primary.sentCommands.contains { $0.type == .completePickleBridgeRequest && $0.delivered == true }
        }

        primary.emit(.protocolEvent(try makePickleBridgeRequestEvent(
            operation: "delete",
            sessionId: "pickle-manage"
        )))
        try await waitUntil {
            deletedSessionIDs == ["pickle-manage"]
                && primary.sentCommands.contains { command in
                    command.type == .completePickleBridgeRequest
                        && command.delivered == true
                        && command.sessions?.contains(where: { $0.id == "pickle-manage" }) == false
                }
        }
    }

    @Test func pickleBridgeNotificationChangeWritesThroughTheOwningChild() async throws {
        let sessionID = "notify-child"
        let setup = try await setUpRouterWithChildren(sessionIds: [sessionID])
        defer { setup.router.disconnect(); setup.pool.terminateAllChildren() }
        let child = try #require(setup.children.first)
        setup.router.pickleSessionSummariesProvider = {
            [PickyAgentSession(
                id: sessionID, title: "Notify", status: .running, cwd: "/tmp/notify",
                createdAt: Date(), updatedAt: Date(), logs: [], tools: [], artifacts: [], changedFiles: [],
                notifyMainOnCompletion: true, notifyMacOSOnCompletion: false
            )]
        }
        child.onSendInject = { command in
            if command.type == .setNotifyMacOSOnCompletion || command.type == .setNotifyMainOnCompletion {
                child.emit(.protocolEvent(makeAckEnvelope(commandId: command.id)))
            }
        }

        setup.primary.emit(.protocolEvent(try makePickleBridgeRequestEvent(
            operation: "setNotifications",
            sessionId: sessionID,
            notifyMacOSOnCompletion: true
        )))

        try await waitUntil { setup.primary.sentCommands.contains { $0.type == .completePickleBridgeRequest } }
        let reply = try #require(setup.primary.sentCommands.last { $0.type == .completePickleBridgeRequest })
        #expect(reply.errorMessage == nil)
        #expect(reply.session?.notifyMacOSOnCompletion == true)
        #expect(reply.session?.notifyMainOnCompletion == true)
        #expect(child.sentCommands.contains { $0.type == .setNotifyMacOSOnCompletion && $0.sessionId == sessionID && $0.enabled == true })
        #expect(!child.sentCommands.contains { $0.type == .setNotifyMainOnCompletion })
    }

    @Test func explicitArchivedDeletionUsesExistingOwnerWithoutRespawningRetiredRuntime() async throws {
        let sessionID = "archived-delete"
        let setup = try await setUpRouterWithChildren(sessionIds: [sessionID])
        defer { setup.router.disconnect(); setup.pool.terminateAllChildren() }
        let child = try #require(setup.children.first)
        child.onSendInject = { command in
            if command.type == .deleteSession {
                child.emit(.protocolEvent(makeAckEnvelope(commandId: command.id)))
            }
        }

        let command = PickyCommandEnvelope(type: .deleteSession, sessionId: sessionID)
        let rejection = try await setup.router.sendAwaitingError(command, timeout: 0.1, requireAcknowledgement: true)
        #expect(rejection == nil)
        #expect(child.sentCommands.contains { $0.id == command.id })
        setup.router.releaseChild(sessionId: sessionID)
        #expect(setup.pool.endpoint(for: sessionID) == nil)
    }

    @Test func pickleBridgeDoesNotFinalizeDeletionWhenChildRejectsIt() async throws {
        let primary = StubAgentClient(id: "primary")
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let pool = PickyAgentDaemonPool(
            configuration: PickyAgentDaemonPool.Configuration(token: "tok", appSupportRoot: root)
        )
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        var deletedSessionIDs: [String] = []
        router.pickleDeletionCleanupHandler = { deletedSessionIDs.append($0) }
        primary.onSendInject = { command in
            if command.type == .deleteSession {
                primary.emit(.protocolEvent(makeErrorEnvelope(commandId: command.id, message: "delete rejected")))
            }
        }

        await router.connect()
        primary.emit(.protocolEvent(makeSessionUpdatedEvent(id: "pickle-rejected")))
        primary.emit(.protocolEvent(try makePickleBridgeRequestEvent(
            operation: "delete",
            sessionId: "pickle-rejected"
        )))

        try await waitUntil {
            primary.sentCommands.contains { command in
                command.type == .completePickleBridgeRequest
                    && command.errorMessage?.contains("delete rejected") == true
            }
        }
        #expect(deletedSessionIDs.isEmpty)
    }

    @Test func pickleBridgeReleasesChildOnlyAfterAcknowledgedAndFinalizedDeletion() async throws {
        let sessionID = "pickle-delete-success"
        let setup = try await setUpRouterWithChildren(sessionIds: [sessionID])
        let child = try #require(setup.children.first)
        var finalizedSessionIDs: [String] = []
        setup.router.pickleDeletionCleanupHandler = { deletedSessionID in
            #expect(deletedSessionID == sessionID)
            #expect(setup.pool.endpoint(for: sessionID) != nil)
            finalizedSessionIDs.append(deletedSessionID)
        }
        child.onSendInject = { command in
            if command.type == .deleteSession {
                child.emit(.protocolEvent(makeAckEnvelope(commandId: command.id)))
            }
        }

        setup.primary.emit(.protocolEvent(try makePickleBridgeRequestEvent(operation: "delete", sessionId: sessionID)))

        try await waitUntil {
            finalizedSessionIDs == [sessionID]
                && setup.pool.endpoint(for: sessionID) == nil
                && setup.primary.sentCommands.contains {
                    $0.type == .completePickleBridgeRequest && $0.delivered == true
                }
        }
    }

    @Test func pickleBridgeKeepsChildWhenPermanentDeletionIsRejected() async throws {
        let sessionID = "pickle-delete-rejected"
        let setup = try await setUpRouterWithChildren(sessionIds: [sessionID])
        let child = try #require(setup.children.first)
        var finalizedSessionIDs: [String] = []
        setup.router.pickleDeletionCleanupHandler = { finalizedSessionIDs.append($0) }
        child.onSendInject = { command in
            if command.type == .deleteSession {
                child.emit(.protocolEvent(makeErrorEnvelope(commandId: command.id, message: "delete rejected")))
            }
        }

        setup.primary.emit(.protocolEvent(try makePickleBridgeRequestEvent(operation: "delete", sessionId: sessionID)))

        try await waitUntil {
            setup.primary.sentCommands.contains {
                $0.type == .completePickleBridgeRequest && $0.errorMessage?.contains("delete rejected") == true
            }
        }
        #expect(finalizedSessionIDs.isEmpty)
        #expect(setup.pool.endpoint(for: sessionID) != nil)
    }

    @Test func pickleBridgeWaitsBeyondFiveSecondsForStrictDeletionAcknowledgement() async throws {
        let sessionID = "pickle-delete-slow-ack"
        let setup = try await setUpRouterWithChildren(sessionIds: [sessionID])
        defer { setup.router.disconnect(); setup.pool.terminateAllChildren() }
        let child = try #require(setup.children.first)
        var finalized = false
        setup.router.pickleDeletionCleanupHandler = { _ in finalized = true }
        child.onSendInject = { command in
            guard command.type == .deleteSession else { return }
            Task { @MainActor in
                try? await Task.sleep(nanoseconds: 5_200_000_000)
                child.emit(.protocolEvent(makeAckEnvelope(commandId: command.id)))
            }
        }
        setup.primary.emit(.protocolEvent(try makePickleBridgeRequestEvent(operation: "delete", sessionId: sessionID)))
        try await waitUntil { child.sentCommands.contains { $0.type == .deleteSession } }
        #expect(!finalized)
        try await waitUntil(timeout: 8) {
            finalized && setup.primary.sentCommands.contains { $0.type == .completePickleBridgeRequest && $0.delivered == true }
        }
    }

    @Test func pickleBridgeKeepsChildWhenPermanentDeletionAcknowledgementTimesOut() async throws {
        let sessionID = "pickle-delete-timeout"
        let setup = try await setUpRouterWithChildren(sessionIds: [sessionID], permanentDeletionAcknowledgementTimeout: 0.01)
        let child = try #require(setup.children.first)
        var finalizedSessionIDs: [String] = []
        setup.router.pickleDeletionCleanupHandler = { finalizedSessionIDs.append($0) }

        setup.primary.emit(.protocolEvent(try makePickleBridgeRequestEvent(operation: "delete", sessionId: sessionID)))

        try await waitUntil {
            setup.primary.sentCommands.contains {
                $0.type == .completePickleBridgeRequest && $0.errorMessage?.contains("Timed out waiting for child Pickle command acknowledgement") == true
            }
        }
        #expect(finalizedSessionIDs.isEmpty)
        #expect(setup.pool.endpoint(for: sessionID) != nil)
    }

    @Test func pickleBridgeKeepsChildWhenPermanentDeletionFinalizationFails() async throws {
        struct FinalizationFailure: LocalizedError {
            var errorDescription: String? { "local deletion cleanup failed" }
        }

        let sessionID = "pickle-delete-finalize-failure"
        let setup = try await setUpRouterWithChildren(sessionIds: [sessionID])
        let child = try #require(setup.children.first)
        setup.router.pickleDeletionCleanupHandler = { _ in throw FinalizationFailure() }
        child.onSendInject = { command in
            if command.type == .deleteSession {
                child.emit(.protocolEvent(makeAckEnvelope(commandId: command.id)))
            }
        }

        setup.primary.emit(.protocolEvent(try makePickleBridgeRequestEvent(operation: "delete", sessionId: sessionID)))

        try await waitUntil {
            setup.primary.sentCommands.contains {
                $0.type == .completePickleBridgeRequest && $0.errorMessage == "local deletion cleanup failed"
            }
        }
        #expect(setup.pool.endpoint(for: sessionID) != nil)
    }

    @Test func pickleRenameCommitsThroughLiveChildOwnerAndReportsPersistedTitle() async throws {
        let sessionID = "pickle-rename-live"
        let setup = try await setUpRouterWithChildren(sessionIds: [sessionID])
        defer { setup.router.disconnect(); setup.pool.terminateAllChildren() }
        let child = try #require(setup.children.first)
        let projection = RouterProjectionBox(sessions: [makeProjectedSession(id: sessionID, title: "Old name")], revision: 6)
        setup.router.pickleSessionSummariesProvider = { projection.sessions }
        setup.router.cliSessions.projectedSessionRevisionProvider = { _ in projection.revision }
        child.onSendInject = { [weak router = setup.router] command in
            guard command.type == .renameSession else { return }
            let committed = makeProjectedSession(id: sessionID, title: command.title ?? "")
            projection.sessions = [committed]
            projection.revision = 7
            router?.sessionProjectionStorageDidChange()
            child.emit(.protocolEvent(makePickleSessionUpdatedEnvelope(commandId: command.id, session: committed, revision: 7)))
            child.emit(.protocolEvent(makeAckEnvelope(commandId: command.id)))
        }

        setup.primary.emit(.protocolEvent(try makePickleBridgeRequestEvent(
            operation: "rename",
            sessionId: sessionID,
            title: "Research results",
            callerContext: makeRouterCallerContext(sessionId: sessionID)
        )))

        try await waitUntil {
            setup.primary.sentCommands.contains {
                $0.type == .completePickleBridgeRequest && $0.session?.title == "Research results"
            }
        }
        let rename = try #require(child.sentCommands.last { $0.type == .renameSession })
        #expect(rename.sessionId == sessionID)
        #expect(rename.callerContext?.bindingId == "binding-1")
        // A rename is metadata, so it must never reach the session as input.
        #expect(!child.sentCommands.contains { $0.type == .steer || $0.type == .followUp })
        #expect(setup.primary.sentCommands.last { $0.type == .completePickleBridgeRequest }?.errorMessage == nil)
    }

    @Test func pickleRenameForStoppedChildWritesStoredMetadataThroughPrimaryWithoutRespawn() async throws {
        let sessionID = "pickle-rename-offline"
        let setup = try await setUpRouterWithChildren(sessionIds: [sessionID])
        defer { setup.router.disconnect(); setup.pool.terminateAllChildren() }
        let projection = RouterProjectionBox(sessions: [
            makeProjectedSession(id: sessionID, title: "Old name", status: .completed),
        ])
        setup.router.pickleSessionSummariesProvider = { projection.sessions }
        setup.router.cliSessions.projectedSessionRevisionProvider = { _ in projection.revision }
        setup.router.releaseChild(sessionId: sessionID)
        setup.reportChildProcessExit(sessionId: sessionID)
        setup.primary.onSendInject = { [weak router = setup.router, weak primary = setup.primary] command in
            guard command.type == .renameStoredPickle else { return }
            let committed = makeProjectedSession(id: sessionID, title: command.title ?? "", status: .completed)
            projection.sessions = [committed]
            projection.revision = 4
            router?.sessionProjectionStorageDidChange()
            primary?.emit(.protocolEvent(makePickleSessionUpdatedEnvelope(commandId: command.id, session: committed, revision: 4)))
            primary?.emit(.protocolEvent(makeAckEnvelope(commandId: command.id)))
        }

        setup.primary.emit(.protocolEvent(try makePickleBridgeRequestEvent(
            operation: "rename",
            sessionId: sessionID,
            title: "Archived plan"
        )))

        try await waitUntil {
            setup.primary.sentCommands.contains {
                $0.type == .completePickleBridgeRequest && $0.session?.title == "Archived plan"
            }
        }
        #expect(setup.primary.sentCommands.contains { $0.type == .renameStoredPickle && $0.sessionId == sessionID })
        #expect(!setup.primary.sentCommands.contains { $0.type == .renameSession })
        // Renaming a stopped Pickle must not bring its daemon back.
        #expect(setup.pool.endpoint(for: sessionID) == nil)
        #expect(setup.pool.activeChildSessionIds.isEmpty)
    }

    @Test func offlineRenameRefusesAConcurrentChildSpawnForTheSameSession() async throws {
        let sessionID = "pickle-rename-gate"
        let setup = try await setUpRouterWithChildren(sessionIds: [sessionID])
        defer { setup.router.disconnect(); setup.pool.terminateAllChildren() }
        let projection = RouterProjectionBox(sessions: [
            makeProjectedSession(id: sessionID, title: "Old name", status: .completed),
        ])
        setup.router.pickleSessionSummariesProvider = { projection.sessions }
        setup.router.cliSessions.projectedSessionRevisionProvider = { _ in projection.revision }
        setup.router.releaseChild(sessionId: sessionID)
        setup.reportChildProcessExit(sessionId: sessionID)
        let spawnProbe = RouterSpawnProbe()
        setup.primary.onSendSuspend = { [weak router = setup.router, weak primary = setup.primary] command in
            guard command.type == .renameStoredPickle, let router else { return }
            // The primary has not answered yet, so the offline rename still
            // holds this session's gate.
            do {
                _ = try await router.spawnChildClient(sessionId: sessionID, cwd: "/tmp/ws")
                spawnProbe.succeeded = true
            } catch {
                spawnProbe.error = error
            }
            let committed = makeProjectedSession(id: sessionID, title: command.title ?? "", status: .completed)
            projection.sessions = [committed]
            projection.revision = 9
            router.sessionProjectionStorageDidChange()
            primary?.emit(.protocolEvent(makePickleSessionUpdatedEnvelope(commandId: command.id, session: committed, revision: 9)))
            primary?.emit(.protocolEvent(makeAckEnvelope(commandId: command.id)))
        }

        setup.primary.emit(.protocolEvent(try makePickleBridgeRequestEvent(
            operation: "rename",
            sessionId: sessionID,
            title: "Renamed while stopped"
        )))

        try await waitUntil {
            setup.primary.sentCommands.contains {
                $0.type == .completePickleBridgeRequest && $0.session?.title == "Renamed while stopped"
            }
        }
        #expect(!spawnProbe.succeeded)
        #expect(spawnProbe.error as? PickyCliSessionError
            == .sessionOperationBusy(sessionId: sessionID, operation: "offlineRename"))
        #expect(setup.pool.endpoint(for: sessionID) == nil)
    }

    @Test func resolveCallerValidatesWithOwningChildAndReturnsItsProjectedPickle() async throws {
        let sessionID = "pickle-whoami"
        let setup = try await setUpRouterWithChildren(sessionIds: [sessionID])
        defer { setup.router.disconnect(); setup.pool.terminateAllChildren() }
        let child = try #require(setup.children.first)
        setup.router.pickleSessionSummariesProvider = { [makeProjectedSession(id: sessionID, title: "Research")] }
        setup.router.dockGroupsProvider = {
            [PickyDockGroupPayload(id: "group-1", name: "Research", color: 0, memberSessionIds: [sessionID], collapsed: false)]
        }
        child.onSendInject = { command in
            guard command.type == .validateCliCaller else { return }
            child.emit(.protocolEvent(makeAckEnvelope(commandId: command.id)))
        }

        setup.primary.emit(.protocolEvent(try makePickleBridgeRequestEvent(
            operation: "resolveCaller",
            callerContext: makeRouterCallerContext(sessionId: sessionID)
        )))

        try await waitUntil {
            setup.primary.sentCommands.contains {
                $0.type == .completePickleBridgeRequest && $0.session?.id == sessionID
            }
        }
        let completion = try #require(setup.primary.sentCommands.last { $0.type == .completePickleBridgeRequest })
        #expect(completion.groups?.first?.id == "group-1")
        // The CLI treats a reply without `delivered` as "nothing happened".
        #expect(completion.delivered == true)
        // Only the owning daemon holds the binding; the Host routes a command that names the session to it.
        #expect(child.sentCommands.contains { $0.type == .validateCliCaller && $0.callerContext?.sessionId == sessionID })
    }

    @Test func resolveCallerFailsWhenPickleGroupsCannotBeRead() async throws {
        // `whoami` answers with the caller's group, so an unreadable group
        // source has to surface as an error instead of a confident "no group".
        let sessionID = "pickle-whoami-no-groups"
        let setup = try await setUpRouterWithChildren(sessionIds: [sessionID])
        defer { setup.router.disconnect(); setup.pool.terminateAllChildren() }
        let child = try #require(setup.children.first)
        setup.router.pickleSessionSummariesProvider = { [makeProjectedSession(id: sessionID, title: "Research")] }
        setup.router.dockGroupsProvider = nil
        child.onSendInject = { command in
            guard command.type == .validateCliCaller else { return }
            child.emit(.protocolEvent(makeAckEnvelope(commandId: command.id)))
        }

        setup.primary.emit(.protocolEvent(try makePickleBridgeRequestEvent(
            operation: "resolveCaller",
            callerContext: makeRouterCallerContext(sessionId: sessionID)
        )))

        try await waitUntil {
            setup.primary.sentCommands.contains {
                $0.type == .completePickleBridgeRequest && $0.errorMessage?.isEmpty == false
            }
        }
        let completion = try #require(setup.primary.sentCommands.last { $0.type == .completePickleBridgeRequest })
        #expect(completion.session == nil)
        #expect(completion.delivered != true)
    }

    @Test func renameReportsTheOwnerCommitWhenALaterRenameSupersedesItInTheProjection() async throws {
        // The projection moves straight to a newer name, so the committed text
        // never shows up there. The reply must still describe what the owner
        // persisted, and the revision the owner reported is what proves the
        // write reached the app.
        let sessionID = "pickle-rename-superseded"
        let setup = try await setUpRouterWithChildren(sessionIds: [sessionID])
        defer { setup.router.disconnect(); setup.pool.terminateAllChildren() }
        let child = try #require(setup.children.first)
        let projection = RouterProjectionBox(sessions: [makeProjectedSession(id: sessionID, title: "Old name")], revision: 4)
        setup.router.pickleSessionSummariesProvider = { projection.sessions }
        setup.router.cliSessions.projectedSessionRevisionProvider = { _ in projection.revision }
        child.onSendInject = { [weak router = setup.router] command in
            guard command.type == .renameSession else { return }
            let committed = makeProjectedSession(id: sessionID, title: command.title ?? "", titleOrigin: "user")
            projection.sessions = [makeProjectedSession(id: sessionID, title: "Even newer name", titleOrigin: "user")]
            projection.revision = 12
            router?.sessionProjectionStorageDidChange()
            child.emit(.protocolEvent(makePickleSessionUpdatedEnvelope(commandId: command.id, session: committed, revision: 11)))
            child.emit(.protocolEvent(makeAckEnvelope(commandId: command.id)))
        }

        let startedAt = Date()
        setup.primary.emit(.protocolEvent(try makePickleBridgeRequestEvent(
            operation: "rename",
            sessionId: sessionID,
            title: "Research results"
        )))

        try await waitUntil {
            setup.primary.sentCommands.contains { $0.type == .completePickleBridgeRequest }
        }
        let completion = try #require(setup.primary.sentCommands.last { $0.type == .completePickleBridgeRequest })
        #expect(completion.session?.title == "Research results")
        #expect(completion.errorMessage == nil)
        // Waiting for text that will never be projected would have cost the
        // full projection timeout instead.
        #expect(Date().timeIntervalSince(startedAt) < 2)
    }

    @Test func resolveCallerFailsWithoutValidatingWhenTheSessionIsNotProjected() async throws {
        let setup = try await setUpRouterWithChildren(sessionIds: [])
        defer { setup.router.disconnect(); setup.pool.terminateAllChildren() }
        setup.router.pickleSessionSummariesProvider = { [] }

        setup.primary.emit(.protocolEvent(try makePickleBridgeRequestEvent(
            operation: "resolveCaller",
            callerContext: makeRouterCallerContext(sessionId: "ghost-session")
        )))

        try await waitUntil {
            setup.primary.sentCommands.contains {
                $0.type == .completePickleBridgeRequest && $0.errorMessage?.contains("ghost-session") == true
            }
        }
        #expect(!setup.primary.sentCommands.contains { $0.type == .validateCliCaller })
        #expect(setup.pool.activeChildSessionIds.isEmpty)
    }

    @Test func resolveCallerForMainAgentValidatesOnPrimaryAndReturnsNoPickle() async throws {
        let setup = try await setUpRouterWithChildren(sessionIds: [])
        defer { setup.router.disconnect(); setup.pool.terminateAllChildren() }
        setup.router.pickleSessionSummariesProvider = { [] }
        setup.router.dockGroupsProvider = { [] }
        setup.primary.onSendInject = { [weak primary = setup.primary] command in
            guard command.type == .validateCliCaller else { return }
            primary?.emit(.protocolEvent(makeAckEnvelope(commandId: command.id)))
        }

        setup.primary.emit(.protocolEvent(try makePickleBridgeRequestEvent(
            operation: "resolveCaller",
            callerContext: makeRouterCallerContext(sessionId: PickyCliCallerContext.mainAgentSessionID)
        )))

        try await waitUntil {
            setup.primary.sentCommands.contains { $0.type == .completePickleBridgeRequest }
        }
        let completion = try #require(setup.primary.sentCommands.last { $0.type == .completePickleBridgeRequest })
        #expect(completion.errorMessage == nil)
        #expect(completion.session == nil)
        #expect(completion.groups != nil)
        #expect(setup.primary.sentCommands.contains { $0.type == .validateCliCaller })
    }

    @Test func pickleRenameRejectsUnusableTitlesBeforeTouchingTheOwner() async throws {
        let sessionID = "pickle-rename-invalid"
        let setup = try await setUpRouterWithChildren(sessionIds: [sessionID])
        defer { setup.router.disconnect(); setup.pool.terminateAllChildren() }
        let child = try #require(setup.children.first)
        setup.router.pickleSessionSummariesProvider = { [makeProjectedSession(id: sessionID, title: "Old name")] }

        setup.primary.emit(.protocolEvent(try makePickleBridgeRequestEvent(
            operation: "rename",
            sessionId: sessionID,
            title: "   "
        )))

        try await waitUntil {
            setup.primary.sentCommands.contains {
                $0.type == .completePickleBridgeRequest && $0.errorMessage?.isEmpty == false
            }
        }
        #expect(!child.sentCommands.contains { $0.type == .renameSession })
    }

    @Test func typedNameCommandRenamesAStoppedPickleWithoutRespawningItsDaemon() async throws {
        // `/name` used to travel as a steer, which respawned the Pickle's child
        // daemon just to change a label.
        let sessionID = "pickle-typed-name"
        let setup = try await setUpRouterWithChildren(sessionIds: [sessionID])
        defer { setup.router.disconnect(); setup.pool.terminateAllChildren() }
        let projection = RouterProjectionBox(
            sessions: [makeProjectedSession(id: sessionID, title: "Old name", status: .completed)],
            revision: 1
        )
        setup.router.pickleSessionSummariesProvider = { projection.sessions }
        setup.router.cliSessions.projectedSessionRevisionProvider = { _ in projection.revision }
        setup.router.releaseChild(sessionId: sessionID)
        setup.reportChildProcessExit(sessionId: sessionID)
        setup.primary.onSendInject = { [weak router = setup.router, weak primary = setup.primary] command in
            guard command.type == .renameStoredPickle else { return }
            let committed = makeProjectedSession(id: sessionID, title: command.title ?? "", status: .completed, titleOrigin: "user")
            projection.sessions = [committed]
            projection.revision = 2
            router?.sessionProjectionStorageDidChange()
            primary?.emit(.protocolEvent(makePickleSessionUpdatedEnvelope(commandId: command.id, session: committed, revision: 2)))
            primary?.emit(.protocolEvent(makeAckEnvelope(commandId: command.id)))
        }

        try await setup.router.send(PickyCommandEnvelope(type: .steer, sessionId: sessionID, text: "/name Renamed by command"))

        let rename = try #require(setup.primary.sentCommands.last { $0.type == .renameStoredPickle })
        #expect(rename.title == "Renamed by command")
        #expect(!setup.primary.sentCommands.contains { $0.type == .steer || $0.type == .followUp })
        #expect(setup.pool.endpoint(for: sessionID) == nil)
        #expect(setup.pool.activeChildSessionIds.isEmpty)

        // Invalid names are rejected before the input path can respawn the child.
        for text in ["/name   ", "/name\nForbidden", "/name Name\n", "\n/name\tName\t"] {
            await #expect(throws: PickyCliSessionError.self) {
                try await setup.router.send(PickyCommandEnvelope(type: .steer, sessionId: sessionID, text: text))
            }
        }
        #expect(!setup.primary.sentCommands.contains { $0.type == .steer })
        #expect(setup.pool.endpoint(for: sessionID) == nil)
    }

    @Test func selfRenameOfAPrimaryHostedPickleCommitsThroughThePrimaryWithItsCallerContext() async throws {
        // A Pickle that never got its own child daemon (CLI, handoff, pinned)
        // is hosted by the primary, so `--self` from inside it must still find
        // an owner.
        let sessionID = "pickle-rename-primary-self"
        let setup = try await setUpRouterWithChildren(sessionIds: [])
        defer { setup.router.disconnect(); setup.pool.terminateAllChildren() }
        let projection = RouterProjectionBox(sessions: [makeProjectedSession(id: sessionID, title: "Old name")], revision: 2)
        setup.router.pickleSessionSummariesProvider = { projection.sessions }
        setup.router.cliSessions.projectedSessionRevisionProvider = { _ in projection.revision }
        setup.primary.onSendInject = { [weak router = setup.router, weak primary = setup.primary] command in
            guard command.type == .renameSession else { return }
            let committed = makeProjectedSession(id: sessionID, title: command.title ?? "", titleOrigin: "user")
            projection.sessions = [committed]
            projection.revision = 3
            router?.sessionProjectionStorageDidChange()
            primary?.emit(.protocolEvent(makePickleSessionUpdatedEnvelope(commandId: command.id, session: committed, revision: 3)))
            primary?.emit(.protocolEvent(makeAckEnvelope(commandId: command.id)))
        }

        setup.primary.emit(.protocolEvent(try makePickleBridgeRequestEvent(
            operation: "rename",
            sessionId: sessionID,
            title: "Research results",
            callerContext: makeRouterCallerContext(sessionId: sessionID)
        )))

        try await waitUntil {
            setup.primary.sentCommands.contains {
                $0.type == .completePickleBridgeRequest && $0.session?.title == "Research results"
            }
        }
        let rename = try #require(setup.primary.sentCommands.last { $0.type == .renameSession })
        // The owner, not the app, validates the binding, so the context has to
        // travel with the command.
        #expect(rename.callerContext == makeRouterCallerContext(sessionId: sessionID))
        #expect(!setup.primary.sentCommands.contains { $0.type == .renameStoredPickle })
        #expect(setup.primary.sentCommands.last { $0.type == .completePickleBridgeRequest }?.errorMessage == nil)
    }

    @Test func renameToTheNameAlreadyShownStillCommitsThroughTheOwner() async throws {
        // Confirming the current name is how it becomes user-assigned, and the
        // owner is the only place that decision is durable. Answering from the
        // app's cache would also skip the caller check.
        let sessionID = "pickle-rename-same-name"
        let setup = try await setUpRouterWithChildren(sessionIds: [sessionID])
        defer { setup.router.disconnect(); setup.pool.terminateAllChildren() }
        let child = try #require(setup.children.first)
        setup.router.pickleSessionSummariesProvider = { [makeProjectedSession(id: sessionID, title: "Research results")] }
        // The owner pins the name at revision 2; the app is already there, so
        // the commit is confirmed without another projection publication.
        setup.router.cliSessions.projectedSessionRevisionProvider = { _ in 2 }
        child.onSendInject = { command in
            guard command.type == .renameSession else { return }
            let committed = makeProjectedSession(id: sessionID, title: "Research results", titleOrigin: "user")
            child.emit(.protocolEvent(makePickleSessionUpdatedEnvelope(commandId: command.id, session: committed, revision: 2)))
            child.emit(.protocolEvent(makeAckEnvelope(commandId: command.id)))
        }

        setup.primary.emit(.protocolEvent(try makePickleBridgeRequestEvent(
            operation: "rename",
            sessionId: sessionID,
            title: "Research results",
            callerContext: makeRouterCallerContext(sessionId: sessionID)
        )))

        try await waitUntil {
            setup.primary.sentCommands.contains { $0.type == .completePickleBridgeRequest }
        }
        #expect(child.sentCommands.contains { $0.type == .renameSession && $0.title == "Research results" })
        let completion = try #require(setup.primary.sentCommands.last { $0.type == .completePickleBridgeRequest })
        #expect(completion.errorMessage == nil)
        // The reply reports what the owner committed, including the origin it
        // recorded, not the pre-rename projection.
        #expect(completion.session?.titleOrigin == "user")
    }

    @Test func offlineRenameIsRefusedUntilTheStoppedChildProcessHasActuallyExited() async throws {
        let sessionID = "pickle-rename-still-exiting"
        let setup = try await setUpRouterWithChildren(sessionIds: [sessionID], childExitConfirmationTimeout: 0.2)
        defer { setup.router.disconnect(); setup.pool.terminateAllChildren() }
        setup.router.pickleSessionSummariesProvider = {
            [makeProjectedSession(id: sessionID, title: "Old name", status: .completed)]
        }
        // Released, so no endpoint and no client remain, but the daemon process
        // has not reported exit and can still be writing its session file.
        setup.router.releaseChild(sessionId: sessionID)

        setup.primary.emit(.protocolEvent(try makePickleBridgeRequestEvent(
            operation: "rename",
            sessionId: sessionID,
            title: "Written too early"
        )))

        try await waitUntil {
            setup.primary.sentCommands.contains {
                $0.type == .completePickleBridgeRequest && $0.errorMessage?.isEmpty == false
            }
        }
        #expect(!setup.primary.sentCommands.contains { $0.type == .renameStoredPickle })
        #expect(setup.pool.hasLiveChildProcess(sessionId: sessionID))
    }

    @Test func unansweredOfflineRenameKeepsTheSessionLockedUntilTheOwnerFinallyReplies() async throws {
        let sessionID = "pickle-rename-unanswered"
        let setup = try await setUpRouterWithChildren(sessionIds: [sessionID], renameAcknowledgementTimeout: 0.2)
        defer { setup.router.disconnect(); setup.pool.terminateAllChildren() }
        let projection = RouterProjectionBox(sessions: [
            makeProjectedSession(id: sessionID, title: "Old name", status: .completed),
        ])
        setup.router.pickleSessionSummariesProvider = { projection.sessions }
        setup.router.cliSessions.projectedSessionRevisionProvider = { _ in projection.revision }
        setup.router.releaseChild(sessionId: sessionID)
        setup.reportChildProcessExit(sessionId: sessionID)

        setup.primary.emit(.protocolEvent(try makePickleBridgeRequestEvent(
            operation: "rename",
            sessionId: sessionID,
            title: "Never acknowledged"
        )))

        try await waitUntil {
            setup.primary.sentCommands.contains {
                $0.type == .completePickleBridgeRequest && $0.errorMessage?.isEmpty == false
            }
        }
        let unanswered = try #require(setup.primary.sentCommands.last { $0.type == .renameStoredPickle })
        // The primary may still be writing that record, so nothing else may
        // touch this session yet.
        let spawnProbe = RouterSpawnProbe()
        do {
            _ = try await setup.router.spawnChildClient(sessionId: sessionID, cwd: "/tmp/ws")
            spawnProbe.succeeded = true
        } catch {
            spawnProbe.error = error
        }
        #expect(!spawnProbe.succeeded)
        #expect(spawnProbe.error as? PickyCliSessionError
            == .sessionOperationBusy(sessionId: sessionID, operation: "offlineRename"))

        // A late reply is still a definitive outcome; it reopens the session.
        setup.primary.onSendInject = { [weak router = setup.router, weak primary = setup.primary] command in
            guard command.type == .renameStoredPickle else { return }
            let committed = makeProjectedSession(id: sessionID, title: command.title ?? "", status: .completed)
            projection.sessions = [committed]
            projection.revision = 5
            router?.sessionProjectionStorageDidChange()
            primary?.emit(.protocolEvent(makePickleSessionUpdatedEnvelope(commandId: command.id, session: committed, revision: 5)))
            primary?.emit(.protocolEvent(makeAckEnvelope(commandId: command.id)))
        }
        setup.primary.emit(.protocolEvent(makeAckEnvelope(commandId: unanswered.id)))

        setup.primary.emit(.protocolEvent(try makePickleBridgeRequestEvent(
            operation: "rename",
            sessionId: sessionID,
            title: "Renamed after the late reply"
        )))
        try await waitUntil {
            setup.primary.sentCommands.contains {
                $0.type == .completePickleBridgeRequest && $0.session?.title == "Renamed after the late reply"
            }
        }
    }

    @Test func handlesPickleBridgeListAndSteerThroughChildProjectionProvider() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let agentd = root.appendingPathComponent("agentd", isDirectory: true)
        try makeStubAgentdPackage(at: agentd)
        let primary = StubAgentClient(id: "primary")
        let poolFactory = StubChildDaemonSpawner()
        let pool = PickyAgentDaemonPool(
            configuration: PickyAgentDaemonPool.Configuration(
                token: "tok",
                appSupportRoot: root,
                environment: ["PICKY_AGENTD_ROOT": agentd.path, "PATH": "/usr/bin"],
                bundleResourceURL: nil
            ),
            factory: poolFactory
        )
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        // The registry projection, not the router, owns Pickle summaries.
        router.pickleSessionSummariesProvider = {
            [makeProjectedSession(id: "pickle-bridge", title: "Bridge", status: .running, finalAnswer: "done")]
        }

        await router.connect()
        try await Task.sleep(nanoseconds: 20_000_000)
        async let spawned: PickyAgentClient = router.spawnChildClient(sessionId: "pickle-bridge", cwd: "/tmp/ws")
        _ = try await poolFactory.waitForRunner(sessionId: "pickle-bridge")
        poolFactory.emitReady(for: "pickle-bridge")
        _ = try await spawned
        let sawChildSession = Task<Bool, Never> {
            for await event in router.events {
                if case .protocolEvent(let envelope) = event,
                   case .sessionProjectionSnapshot(let snapshot) = envelope.event,
                   snapshot.sessionId == "pickle-bridge" {
                    return true
                }
            }
            return false
        }
        primary.emit(.protocolEvent(makeSessionUpdatedEvent(id: "pickle-bridge", title: "Bridge", finalAnswer: "done")))
        #expect(await sawChildSession.value)
        // The registry commit, not the forwarded frame, is what tells the router
        // the freshly spawned child has finished booting.
        router.sessionProjectionStorageDidChange()

        primary.emit(.protocolEvent(try makePickleBridgeRequestEvent(operation: "listSessions")))
        try await waitUntil { primary.sentCommands.contains(where: { $0.type == .completePickleBridgeRequest && $0.sessions?.first?.id == "pickle-bridge" }) }

        primary.emit(.protocolEvent(try makePickleBridgeRequestEvent(operation: "steer", sessionId: "pickle-bridge", text: "delta")))
        try await waitUntil { primary.sentCommands.contains(where: { $0.type == .steer && $0.text == "delta" }) }
        try await waitUntil { primary.sentCommands.filter { $0.type == .completePickleBridgeRequest }.count >= 2 }
    }

    @Test func queuedDrainReportsUnsentCommandWhenChildExitsDuringFirstSend() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let agentd = root.appendingPathComponent("agentd", isDirectory: true)
        try makeStubAgentdPackage(at: agentd)
        let primary = StubAgentClient(id: "primary")
        let poolFactory = StubChildDaemonSpawner()
        let pool = PickyAgentDaemonPool(
            configuration: PickyAgentDaemonPool.Configuration(
                token: "tok",
                appSupportRoot: root,
                environment: ["PICKY_AGENTD_ROOT": agentd.path, "PATH": "/usr/bin"],
                bundleResourceURL: nil
            ),
            factory: poolFactory
        )
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        var projectionSessions: [PickyAgentSession] = []
        router.pickleSessionSummariesProvider = { projectionSessions }
        let errorRecorder = RouterErrorRecorder()
        let eventStream = router.events
        let errorObserver = Task {
            for await event in eventStream {
                errorRecorder.record(event)
            }
        }

        async let spawned: PickyAgentClient = router.spawnChildClient(sessionId: "pickle-drain-exit", cwd: "/tmp/ws")
        let runner = try await poolFactory.waitForRunner(sessionId: "pickle-drain-exit")
        poolFactory.emitReady(for: "pickle-drain-exit")
        let child = try #require(try await spawned as? StubAgentClient)
        projectionSessions = [makeProjectedSession(id: "pickle-drain-exit", status: .queued)]
        router.sessionProjectionStorageDidChange()
        await Task.yield()

        let first = PickyCommandEnvelope(id: "cmd-drain-first", type: .followUp, sessionId: "pickle-drain-exit", text: "first")
        let second = PickyCommandEnvelope(id: "cmd-drain-second", type: .steer, sessionId: "pickle-drain-exit", text: "second")
        child.onSendSuspend = { command in
            guard command.id == first.id else { return }
            runner.emitTermination(exitCode: 9)
            // Keep the first send in flight until the child-exit callback
            // has examined the drain. The first send was already accepted by
            // the Host, so it is not an error; the rest of the queue is.
            try? await waitUntil { pool.endpoint(for: "pickle-drain-exit") == nil }
        }

        // Enqueue both commands synchronously. `Task.yield()` does not
        // guarantee that an `async let` has entered `sendAwaitingError`, which
        // made full-suite load occasionally drain only one command.
        try await router.send(first)
        try await router.send(second)
        projectionSessions = [makeProjectedSession(id: "pickle-drain-exit", status: .running)]
        router.sessionProjectionStorageDidChange()

        try await waitUntil { errorRecorder.error(for: second.id) != nil }
        #expect(errorRecorder.error(for: second.id)?.commandId == second.id)
        #expect(errorRecorder.error(for: second.id)?.code == "child_unavailable")
        #expect(errorRecorder.error(for: first.id) == nil)
        #expect(child.sentCommands.filter { $0.id == first.id }.count == 1)
        #expect(!child.sentCommands.contains { $0.id == second.id })

        router.disconnect()
        await errorObserver.value
    }

    @Test func oldDrainCannotMutateRespawnedChildGeneration() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let agentd = root.appendingPathComponent("agentd", isDirectory: true)
        try makeStubAgentdPackage(at: agentd)
        let primary = StubAgentClient(id: "primary")
        let poolFactory = StubChildDaemonSpawner()
        let pool = PickyAgentDaemonPool(
            configuration: PickyAgentDaemonPool.Configuration(
                token: "tok",
                appSupportRoot: root,
                environment: ["PICKY_AGENTD_ROOT": agentd.path, "PATH": "/usr/bin"],
                bundleResourceURL: nil
            ),
            factory: poolFactory
        )
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        let sessionId = "pickle-generation-race"
        var projectionSessions: [PickyAgentSession] = []
        router.pickleSessionSummariesProvider = { projectionSessions }
        let errorRecorder = RouterErrorRecorder()
        let eventStream = router.events
        let errorObserver = Task {
            for await event in eventStream {
                errorRecorder.record(event)
            }
        }

        async let initialSpawn: PickyAgentClient = router.spawnChildClient(sessionId: sessionId, cwd: "/tmp/ws")
        let oldRunner = try await poolFactory.waitForRunner(sessionId: sessionId)
        poolFactory.emitReady(for: sessionId)
        let oldChild = try #require(try await initialSpawn as? StubAgentClient)
        projectionSessions = [makeProjectedSession(id: sessionId, status: .queued)]
        router.sessionProjectionStorageDidChange()
        await Task.yield()

        let oldFirst = PickyCommandEnvelope(id: "old-drain-first", type: .followUp, sessionId: sessionId, text: "old first")
        let oldSecond = PickyCommandEnvelope(id: "old-drain-second", type: .steer, sessionId: sessionId, text: "old second")
        var allowOldSendToUnwind = false
        var allowNewSendToComplete = false
        // One connection serves both generations, so one hook tells the two drains' sends apart.
        oldChild.onSendSuspend = { command in
            switch command.id {
            case oldFirst.id:
                oldRunner.emitTermination(exitCode: 9)
                try? await waitUntil { pool.endpoint(for: sessionId) == nil }
                while !allowOldSendToUnwind { await Task.yield() }
                oldChild.sendShouldThrowAfterSuspend = PickyAgentClientError.disconnected
            case "new-drain-first":
                while !allowNewSendToComplete { await Task.yield() }
            default:
                break
            }
        }

        // Enqueue synchronously so the test does not depend on when an
        // `async let` begins executing under full-suite load.
        try await router.send(oldFirst)
        try await router.send(oldSecond)
        projectionSessions = [makeProjectedSession(id: sessionId, status: .running)]
        router.sessionProjectionStorageDidChange()
        try await waitUntil { pool.endpoint(for: sessionId) == nil }

        async let respawn: PickyAgentClient = router.spawnChildClient(sessionId: sessionId, cwd: "/tmp/ws")
        try await waitUntil {
            poolFactory.runners[sessionId] !== oldRunner && (poolFactory.runners[sessionId]?.launchCount ?? 0) > 0
        }
        poolFactory.emitReady(for: sessionId)
        let newChild = try #require(try await respawn as? StubAgentClient)
        let newRunner = try #require(poolFactory.runners[sessionId])
        projectionSessions = [makeProjectedSession(id: sessionId, status: .queued)]
        router.sessionProjectionStorageDidChange()
        await Task.yield()

        let newFirst = PickyCommandEnvelope(id: "new-drain-first", type: .followUp, sessionId: sessionId, text: "new first")
        let newSecond = PickyCommandEnvelope(id: "new-drain-second", type: .steer, sessionId: sessionId, text: "new second")
        try await router.send(newFirst)
        try await router.send(newSecond)
        projectionSessions = [makeProjectedSession(id: sessionId, status: .running)]
        router.sessionProjectionStorageDidChange()
        try await waitUntil { newChild.sentCommands.contains { $0.id == newFirst.id } }

        // Let the old send throw only after the same session id owns a new,
        // suspended drain. Its cleanup must neither requeue old commands nor
        // erase the new drain's active remainder.
        allowOldSendToUnwind = true
        try await waitUntil {
            errorRecorder.error(for: oldFirst.id) != nil && errorRecorder.error(for: oldSecond.id) != nil
        }
        #expect(errorRecorder.error(for: oldFirst.id)?.code == "child_unavailable")
        #expect(errorRecorder.error(for: oldSecond.id)?.code == "child_unavailable")
        // The old drain's accepted command is not sent again, and its unsent one never goes out.
        #expect(newChild.sentCommands.filter { $0.id == oldFirst.id }.count == 1)
        #expect(!newChild.sentCommands.contains { $0.id == oldSecond.id })

        newRunner.emitTermination(exitCode: 9)
        try await waitUntil { errorRecorder.error(for: newSecond.id) != nil }
        #expect(errorRecorder.error(for: newSecond.id)?.code == "child_unavailable")
        #expect(errorRecorder.error(for: newSecond.id)?.commandId == newSecond.id)

        allowNewSendToComplete = true
        await Task.yield()
        router.disconnect()
        await errorObserver.value
    }

    @Test func queuedBootingChildCommandReportsErrorWhenChildExitsBeforeDispatch() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let agentd = root.appendingPathComponent("agentd", isDirectory: true)
        try makeStubAgentdPackage(at: agentd)
        let primary = StubAgentClient(id: "primary")
        let poolFactory = StubChildDaemonSpawner()
        let pool = PickyAgentDaemonPool(
            configuration: PickyAgentDaemonPool.Configuration(
                token: "tok",
                appSupportRoot: root,
                environment: ["PICKY_AGENTD_ROOT": agentd.path, "PATH": "/usr/bin"],
                bundleResourceURL: nil
            ),
            factory: poolFactory
        )
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        let errorRecorder = RouterErrorRecorder()
        let eventStream = router.events
        let errorObserver = Task {
            for await event in eventStream { errorRecorder.record(event) }
        }

        async let spawned: PickyAgentClient = router.spawnChildClient(sessionId: "pickle-exit", cwd: "/tmp/ws")
        let runner = try await poolFactory.waitForRunner(sessionId: "pickle-exit")
        poolFactory.emitReady(for: "pickle-exit")
        let child = try #require(try await spawned as? StubAgentClient)

        let command = PickyCommandEnvelope(id: "cmd-dropped-on-exit", type: .followUp, sessionId: "pickle-exit", text: "continue")
        // Await admission to the boot queue before terminating the child.
        // Task.yield() never guaranteed that an async let had started sending.
        try await router.send(command)
        runner.emitTermination(exitCode: 9)

        try await waitUntil { errorRecorder.error(for: command.id) != nil }
        #expect(errorRecorder.error(for: command.id)?.commandId == command.id)
        #expect(errorRecorder.error(for: command.id)?.code == "child_unavailable")
        #expect(!child.sentCommands.contains { $0.id == command.id })
        router.disconnect()
        await errorObserver.value
    }

    @Test func sendAwaitingErrorReturnsRejectionWhenDaemonEmitsMatchingError() async throws {
        let primary = StubAgentClient(id: "primary")
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let pool = PickyAgentDaemonPool(
            configuration: PickyAgentDaemonPool.Configuration(token: "tok", appSupportRoot: root)
        )
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        let client: any PickyAgentClient = router
        defer { router.disconnect() }
        await router.connect()
        try await waitUntil { primary.sentCommands.contains { $0.type == .registerAppCapabilities } }

        let command = PickyCommandEnvelope(type: .steer, sessionId: "session-X", text: "hello")
        async let awaiter: PickyErrorEvent? = client.sendAwaitingError(
            command,
            timeout: 2.0,
            requireAcknowledgement: true
        )

        try await waitUntil { primary.sentCommands.contains { $0.id == command.id } }
        primary.emit(.protocolEvent(makeErrorEnvelope(commandId: command.id, message: "Unknown session: session-X")))

        let rejection = try await awaiter
        #expect(rejection?.commandId == command.id)
        #expect(rejection?.message == "Unknown session: session-X")
        #expect(rejection?.code == "bad_message")
    }

    @Test func sendAwaitingErrorReturnsNilOnTimeoutWhenNoMatchingErrorArrives() async throws {
        let primary = StubAgentClient(id: "primary")
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let pool = PickyAgentDaemonPool(
            configuration: PickyAgentDaemonPool.Configuration(token: "tok", appSupportRoot: root)
        )
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        await router.connect()
        try await waitUntil { primary.sentCommands.contains { $0.type == .registerAppCapabilities } }

        let command = PickyCommandEnvelope(type: .steer, sessionId: "session-Y", text: "hi")
        let rejection = try await router.sendAwaitingError(command, timeout: 0.05)

        #expect(rejection == nil)
        #expect(primary.sentCommands.contains { $0.id == command.id })
    }

    @Test func sendAwaitingErrorRequiresAckForStrictCommands() async throws {
        let primary = StubAgentClient(id: "primary")
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let pool = PickyAgentDaemonPool(
            configuration: PickyAgentDaemonPool.Configuration(token: "tok", appSupportRoot: root)
        )
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        let client: any PickyAgentClient = router
        defer { router.disconnect() }
        await router.connect()
        try await waitUntil { primary.sentCommands.contains { $0.type == .registerAppCapabilities } }

        let command = PickyCommandEnvelope(type: .deleteSession, sessionId: "session-no-ack")
        await #expect(throws: PickyAgentClientRouterError.commandAcknowledgementTimedOut(commandId: command.id)) {
            _ = try await client.sendAwaitingError(command, timeout: 0.05, requireAcknowledgement: true)
        }
        #expect(primary.sentCommands.contains { $0.id == command.id })
    }

    @Test func sendAwaitingErrorRethrowsTransportFailures() async throws {
        // Regression: when the underlying transport fails (websocket dead,
        // encoding error, missing-child-endpoint, …) `sendAwaitingError`
        // must propagate the throw so the caller's existing `catch` can
        // surface a real error to the user. Previously the router caught
        // the send failure and resumed with `nil`, which callers interpret
        // as "no rejection → success" — re-creating the silent-success bug
        // this entire path was added to fix.
        let primary = StubAgentClient(id: "primary")
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let pool = PickyAgentDaemonPool(
            configuration: PickyAgentDaemonPool.Configuration(token: "tok", appSupportRoot: root)
        )
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        let client: any PickyAgentClient = router
        defer { router.disconnect() }
        await router.connect()
        try await waitUntil { primary.sentCommands.contains { $0.type == .registerAppCapabilities } }

        primary.sendShouldThrow = PickyAgentClientError.disconnected
        let command = PickyCommandEnvelope(type: .steer, sessionId: "session-broken", text: "x")

        await #expect(throws: PickyAgentClientError.disconnected) {
            _ = try await client.sendAwaitingError(command, timeout: 0.5)
        }
    }

    @Test func newSubscriberReceivesLastKnownConnectionStateImmediately() async throws {
        // Regression: HUD starts before Companion in `PickyApp`, so by the
        // time Companion subscribes to the shared router's events the
        // primary client may have already emitted `.connected`. Without a
        // replay of the most recent lifecycle state, Companion never sees
        // `.connected` and its bootstrap handler (which fetches the model
        // list and main-agent messages) never runs — leaving the model
        // picker stuck on "loading".
        let primary = StubAgentClient(id: "primary")
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let pool = PickyAgentDaemonPool(
            configuration: PickyAgentDaemonPool.Configuration(token: "tok", appSupportRoot: root)
        )
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        await router.connect()
        // Wait for the primary `.connected` event to be broadcast through
        // the router's forwarder.
        try await waitUntil { primary.sentCommands.contains { $0.type == .registerAppCapabilities } }

        let lateSubscriber = router.events

        async let receivedConnected: Bool = {
            for await event in lateSubscriber {
                if case .connected = event { return true }
            }
            return false
        }()

        // Give the replay yield a moment, then close the stream so the
        // for-await terminates whether or not the replay happened.
        try await Task.sleep(nanoseconds: 200_000_000)
        router.disconnect()

        let didReceive = await receivedConnected
        #expect(didReceive)
    }

    @Test func sendAwaitingErrorCatchesRejectionEvenWhenEmittedDuringSend() async throws {
        // Regression: agentd unicasts `type="error"` on the same socket
        // *during* command handling, so on a hot localhost connection the
        // rejection event can be forwarded into the router's event stream
        // before the caller of `sendAwaitingError` has installed its pending
        // handler. The handler must therefore be registered *before* the send
        // is dispatched.
        let primary = StubAgentClient(id: "primary")
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let pool = PickyAgentDaemonPool(
            configuration: PickyAgentDaemonPool.Configuration(token: "tok", appSupportRoot: root)
        )
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        await router.connect()
        try await waitUntil { primary.sentCommands.contains { $0.type == .registerAppCapabilities } }

        let command = PickyCommandEnvelope(type: .steer, sessionId: "session-fast", text: "x")
        // Emit the matching error event while `send` is still on the
        // call stack (and before the awaiter installs its handler under
        // the buggy ordering). `StubAgentClient.send` then `Task.yield()`s
        // so the forwarder task can run and "miss" the handler if the
        // ordering is wrong.
        primary.onSendInject = { [weak primary] cmd in
            primary?.emit(.protocolEvent(makeErrorEnvelope(commandId: cmd.id, message: "fast reject")))
        }

        let rejection = try await router.sendAwaitingError(command, timeout: 0.5)
        #expect(rejection?.commandId == command.id)
        #expect(rejection?.message == "fast reject")
    }

    @Test func sendAwaitingErrorResolvesStrictCommandOnAckWithoutWaitingOutTimeout() async throws {
        // agentd unicasts `type="ack"` after a command handler resolves. The
        // router must treat that as confirmed success immediately — the
        // deliberately huge timeout would otherwise stall this test, which is
        // exactly the perceived-latency bug the ack race removes (the cancel
        // pill waited the full heuristic window before settling the turn).
        let primary = StubAgentClient(id: "primary")
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let pool = PickyAgentDaemonPool(
            configuration: PickyAgentDaemonPool.Configuration(token: "tok", appSupportRoot: root)
        )
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        let client: any PickyAgentClient = router
        defer { router.disconnect() }
        await router.connect()
        try await waitUntil { primary.sentCommands.contains { $0.type == .registerAppCapabilities } }

        let command = PickyCommandEnvelope(
            type: .setSessionModel,
            sessionId: "session-model",
            provider: "openai-codex",
            modelId: "gpt-6-astra"
        )
        primary.onSendInject = { [weak primary] cmd in
            primary?.emit(.protocolEvent(makeAckEnvelope(commandId: cmd.id)))
        }

        let start = ContinuousClock.now
        let result = try await client.sendAwaitingError(
            command,
            timeout: 30,
            requireAcknowledgement: true
        )
        #expect(result == nil)
        let sent = try #require(primary.sentCommands.first { $0.id == command.id })
        #expect(sent.type == .setSessionModel)
        #expect(sent.sessionId == command.sessionId)
        #expect(sent.provider == command.provider)
        #expect(sent.modelId == command.modelId)
        #expect(ContinuousClock.now - start < .seconds(5))
    }

    @Test func sendAwaitingErrorIgnoresAckForUnrelatedCommand() async throws {
        // An ack referencing a different commandId must not resolve the
        // pending awaiter; the timeout fallback still governs it.
        let primary = StubAgentClient(id: "primary")
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let pool = PickyAgentDaemonPool(
            configuration: PickyAgentDaemonPool.Configuration(token: "tok", appSupportRoot: root)
        )
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        await router.connect()
        try await waitUntil { primary.sentCommands.contains { $0.type == .registerAppCapabilities } }

        let command = PickyCommandEnvelope(type: .abortMainAgent)
        primary.onSendInject = { [weak primary] _ in
            primary?.emit(.protocolEvent(makeAckEnvelope(commandId: "cmd-unrelated")))
        }

        let start = ContinuousClock.now
        let result = try await router.sendAwaitingError(command, timeout: 0.3)
        #expect(result == nil)
        #expect(ContinuousClock.now - start >= .seconds(0.3))
    }

    @Test func routerEventsBroadcastToMultipleSubscribers() async throws {
        // Regression: PickyApp wires the HUD viewModel and CompanionManager
        // to the same router so they share a single primary daemon socket.
        // Both subscribe to `router.events`, so the router must fan an
        // arriving event out to every active for-await loop. A single-
        // consumer AsyncStream would silently drop one of the subscribers.
        //
        // Both subscribers run concurrently via `async let` so they observe
        // the same emitted event. After emit we schedule a `router.disconnect()`
        // so the streams finish in bounded time — AsyncStream does NOT honor
        // task cancellation by itself, so without a `finish()`-triggering
        // disconnect the for-await loops would hang forever even when wrapped
        // in a task group.
        let primary = StubAgentClient(id: "primary")
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let pool = PickyAgentDaemonPool(
            configuration: PickyAgentDaemonPool.Configuration(token: "tok", appSupportRoot: root)
        )
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        await router.connect()
        try await waitUntil { primary.sentCommands.contains { $0.type == .registerAppCapabilities } }

        let subscriberA = router.events
        let subscriberB = router.events

        async let resultA: Bool = {
            for await event in subscriberA {
                if case .protocolEvent(let envelope) = event,
                   case .sessionProjectionSnapshot(let snapshot) = envelope.event,
                   snapshot.sessionId == "session-broadcast" {
                    return true
                }
            }
            return false
        }()
        async let resultB: Bool = {
            for await event in subscriberB {
                if case .protocolEvent(let envelope) = event,
                   case .sessionProjectionSnapshot(let snapshot) = envelope.event,
                   snapshot.sessionId == "session-broadcast" {
                    return true
                }
            }
            return false
        }()

        // Yield a moment so both for-await loops attach to the stream
        // before the broadcast event is emitted.
        try await Task.sleep(nanoseconds: 50_000_000)
        primary.emit(.protocolEvent(makeSessionUpdatedEvent(id: "session-broadcast")))
        // Give the forwarder + subscribers a moment, then close the streams
        // so the for-await loops terminate even if they did not receive the
        // broadcast event (single-subscriber AsyncStream case).
        try await Task.sleep(nanoseconds: 200_000_000)
        router.disconnect()

        let receivedByA = await resultA
        let receivedByB = await resultB
        #expect(receivedByA)
        #expect(receivedByB)
    }

    @Test func sendAwaitingErrorIgnoresErrorEventsForUnrelatedCommandIds() async throws {
        let primary = StubAgentClient(id: "primary")
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let pool = PickyAgentDaemonPool(
            configuration: PickyAgentDaemonPool.Configuration(token: "tok", appSupportRoot: root)
        )
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        await router.connect()
        try await waitUntil { primary.sentCommands.contains { $0.type == .registerAppCapabilities } }

        let command = PickyCommandEnvelope(type: .steer, sessionId: "session-Z", text: "hey")
        async let awaiter: PickyErrorEvent? = router.sendAwaitingError(command, timeout: 0.15)

        try await waitUntil { primary.sentCommands.contains { $0.id == command.id } }
        // Unrelated command's error must not unblock the awaiter.
        primary.emit(.protocolEvent(makeErrorEnvelope(commandId: "cmd-OTHER", message: "some other failure")))

        let rejection = try await awaiter
        #expect(rejection == nil)
    }

    // MARK: - broadcast

    @Test func broadcastTargetCountIsTheHostPlusEveryReadyChild() async throws {
        let setup = try await setUpRouterWithChildren(sessionIds: ["pickle-a", "pickle-b"])
        defer { setup.router.disconnect(); setup.pool.terminateAllChildren() }
        #expect(setup.router.broadcastTargetCount == 3)
        setup.router.releaseChild(sessionId: "pickle-b")
        #expect(setup.router.broadcastTargetCount == 2)
    }

    /// The command goes out once; the Host delivers it to every live daemon and says how many it reached.
    @Test func broadcastSendsOnceAndReturnsTheHostsFanoutCount() async throws {
        let setup = try await setUpRouterWithChildren(sessionIds: ["pickle-a", "pickle-b"])
        defer { setup.router.disconnect(); setup.pool.terminateAllChildren() }
        let command = PickyCommandEnvelope(type: .reloadPlugins)
        setup.primary.onSendInject = { sent in
            guard sent.id == command.id else { return }
            setup.primary.emit(.protocolEvent(makeFanoutEnvelope(commandId: sent.id, daemonCount: 3)))
        }

        let delivered = try await setup.router.broadcast(command)

        #expect(delivered == 3)
        #expect(setup.primary.sentCommands.filter { $0.id == command.id && $0.type == .reloadPlugins }.count == 1)
    }

    /// The Host counts the daemons it reached, which can be fewer than the router knows of.
    @Test func broadcastReportsTheHostsCountWhenFewerDaemonsAreReachable() async throws {
        let setup = try await setUpRouterWithChildren(sessionIds: ["pickle-good", "pickle-bad"])
        defer { setup.router.disconnect(); setup.pool.terminateAllChildren() }
        let command = PickyCommandEnvelope(type: .reloadPlugins)
        setup.primary.onSendInject = { sent in
            guard sent.id == command.id else { return }
            // A fan-out for some other command must not settle this one.
            setup.primary.emit(.protocolEvent(makeFanoutEnvelope(commandId: "someone-else", daemonCount: 9)))
            setup.primary.emit(.protocolEvent(makeFanoutEnvelope(commandId: sent.id, daemonCount: 2)))
        }

        let delivered = try await setup.router.broadcast(command)

        #expect(delivered == 2)
    }

    @Test func broadcastThrowsWhenTheCommandCannotBeSent() async throws {
        let setup = try await setUpRouterWithChildren(sessionIds: ["pickle-x"])
        defer { setup.router.disconnect(); setup.pool.terminateAllChildren() }
        setup.primary.sendShouldThrow = PickyAgentClientError.disconnected

        await #expect(throws: PickyAgentClientError.self) {
            _ = try await setup.router.broadcast(PickyCommandEnvelope(type: .reloadPlugins))
        }
    }

    /// A Host that never says how many daemons it reached must not leave the caller waiting.
    @Test func broadcastFailsWithinTheBoundWhenTheHostNeverReportsAFanout() async throws {
        let setup = try await setUpRouterWithChildren(sessionIds: [], broadcastFanoutTimeout: 0.05)
        defer { setup.router.disconnect() }
        let command = PickyCommandEnvelope(type: .reloadPlugins)

        await #expect(throws: PickyAgentClientRouterError.commandAcknowledgementTimedOut(commandId: command.id)) {
            _ = try await setup.router.broadcast(command)
        }
    }
}

private struct RouterBroadcastSetup {
    let router: PickyAgentClientRouter
    let pool: PickyAgentDaemonPool
    let primary: StubAgentClient
    let children: [StubAgentClient]
    let poolFactory: StubChildDaemonSpawner

    /// Reports the child's Node process as really exited. Releasing a child
    /// only asks it to stop, and the router refuses to rewrite stored metadata
    /// until the process is confirmed gone.
    @MainActor
    func reportChildProcessExit(sessionId: String, exitCode: Int32 = 0) {
        poolFactory.runner(for: sessionId)?.emitTermination(exitCode: exitCode)
    }
}

@MainActor
private func setUpRouterWithChildren(
    sessionIds: [String],
    permanentDeletionAcknowledgementTimeout: TimeInterval? = nil,
    supportsSessionProjectionV2: Bool = false,
    renameAcknowledgementTimeout: TimeInterval? = nil,
    childExitConfirmationTimeout: TimeInterval? = nil,
    broadcastFanoutTimeout: TimeInterval? = nil
) async throws -> RouterBroadcastSetup {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
    let agentd = root.appendingPathComponent("agentd", isDirectory: true)
    try makeStubAgentdPackage(at: agentd)
    let primary = StubAgentClient(id: "primary")
    let poolFactory = StubChildDaemonSpawner()
    let pool = PickyAgentDaemonPool(
        configuration: PickyAgentDaemonPool.Configuration(
            token: "tok",
            appSupportRoot: root,
            environment: ["PICKY_AGENTD_ROOT": agentd.path, "PATH": "/usr/bin"],
            bundleResourceURL: nil
        ),
        factory: poolFactory
    )
    let router = PickyAgentClientRouter(
        primaryClient: primary,
        pool: pool,
        permanentDeletionAcknowledgementTimeout: permanentDeletionAcknowledgementTimeout ?? 30,
        supportsSessionProjectionV2: supportsSessionProjectionV2,
        broadcastFanoutTimeout: broadcastFanoutTimeout ?? 10
    )
    if let renameAcknowledgementTimeout { router.cliSessions.renameAcknowledgementTimeout = renameAcknowledgementTimeout }
    if let childExitConfirmationTimeout { router.cliSessions.childExitConfirmationTimeout = childExitConfirmationTimeout }
    await router.connect()

    var children: [StubAgentClient] = []
    for sessionId in sessionIds {
        async let spawned: PickyAgentClient = router.spawnChildClient(sessionId: sessionId, cwd: "/tmp/ws")
        _ = try await poolFactory.waitForRunner(sessionId: sessionId)
        poolFactory.emitReady(for: sessionId)
        let resolved = try await spawned
        guard let stub = resolved as? StubAgentClient else {
            throw PickyAgentClientError.disconnected
        }
        children.append(stub)
    }
    return RouterBroadcastSetup(router: router, pool: pool, primary: primary, children: children, poolFactory: poolFactory)
}

private func makeFanoutEnvelope(commandId: String, daemonCount: Int) -> PickyEventEnvelope {
    PickyEventEnvelope(
        id: "event-fanout-\(commandId)",
        protocolVersion: pickyAgentProtocolVersion,
        timestamp: Date(),
        event: .commandFanout(PickyCommandFanoutEvent(commandId: commandId, daemonCount: daemonCount))
    )
}

private func makeErrorEnvelope(commandId: String, code: String = "bad_message", message: String) -> PickyEventEnvelope {
    PickyEventEnvelope(
        id: "event-error-\(commandId)",
        protocolVersion: pickyAgentProtocolVersion,
        timestamp: Date(),
        event: .error(PickyErrorEvent(code: code, message: message, commandId: commandId))
    )
}

/// Mutable projection stand-in for rename tests. The router reads its sessions
/// through `pickleSessionSummariesProvider`, and a rename is only complete once
/// the new title is observable there.
@MainActor
private final class RouterProjectionBox {
    var sessions: [PickyAgentSession]
    /// Revision the app has applied, as the router reads it through
    /// `projectedSessionRevisionProvider`.
    var revision: Int?
    init(sessions: [PickyAgentSession], revision: Int? = nil) {
        self.sessions = sessions
        self.revision = revision
    }
}

@MainActor
private final class RouterSpawnProbe {
    var error: Error?
    var succeeded = false
}

/// The owner's committed answer to a rename. agentd unicasts this before its
/// ack, and the router reports that session instead of its own cached copy.
private func makePickleSessionUpdatedEnvelope(
    commandId: String,
    session: PickyAgentSession,
    revision: Int? = nil
) -> PickyEventEnvelope {
    PickyEventEnvelope(
        id: "event-rename-\(commandId)",
        protocolVersion: pickyAgentProtocolVersion,
        timestamp: Date(),
        event: .pickleSessionUpdated(commandId: commandId, session: session, revision: revision)
    )
}

private func makeRouterCallerContext(
    sessionId: String,
    bindingId: String = "binding-1",
    piSessionId: String = "pi-session-1",
    generation: Int = 1
) -> PickyCliCallerContext {
    PickyCliCallerContext(bindingId: bindingId, sessionId: sessionId, piSessionId: piSessionId, generation: generation)
}

private func makeAckEnvelope(commandId: String) -> PickyEventEnvelope {
    PickyEventEnvelope(
        id: "event-ack-\(commandId)",
        protocolVersion: pickyAgentProtocolVersion,
        timestamp: Date(),
        event: .ack(PickyAckEvent(commandId: commandId))
    )
}

private func asyncControlEnvelope(_ event: PickyEvent) -> PickyEventEnvelope {
    .init(id: UUID().uuidString, protocolVersion: pickyAgentProtocolVersion, timestamp: Date(), event: event)
}

private func asyncControlContext(requestID: String, sessionID: String = "tracked", ready: Bool = true) -> PickyAsyncControlContext {
    .init(requestId: requestID, sessionId: sessionID, daemonInstanceId: "daemon", runtimeInstanceId: "runtime",
          workRevision: 4, controlGeneration: 1, admissionState: .open, tracking: ready ? .ready : .reconciling,
          expectedProviders: ["subagent", "bash-async"], readyProviders: ready ? ["subagent", "bash-async"] : [],
          archiveIntentId: "archive")
}

private func asyncControlResult(_ command: PickyAsyncTaskCommand, outcome: PickyAsyncOperationOutcome = .settled) -> PickyAsyncTaskCommandResult {
    .init(type: "asyncTaskCommandResult", requestId: command.requestId, sessionId: command.sessionId,
          daemonInstanceId: command.daemonInstanceId, runtimeInstanceId: command.runtimeInstanceId,
          workRevision: command.workRevision + 1, controlGeneration: command.controlGeneration,
          operationId: "owner-operation-\(command.requestId)", outcome: outcome,
          preparationId: command.type == .prepareSessionArchive ? "preparation" : nil)
}

private func trackedSession(id: String = "tracked", archived: Bool = false) -> PickyAgentSession {
    var session = PickyAgentSession(id: id, title: "Tracked", status: .completed, cwd: "/tmp/ws",
        createdAt: Date(), updatedAt: Date(), logs: [], tools: [], artifacts: [], changedFiles: [])
    session.archived = archived
    session.asyncControl = .init(controlGeneration: 1, admissionState: .open, operations: [])
    session.asyncWorkSummary = .init(tracking: .ready, activeRootCount: 0, pendingCompletionCount: 0,
        uncertainExecutionCount: 0, attentionCount: 0, workRevision: 4, canReleaseRuntime: true)
    return session
}

private func trackedSessionEvent(id: String = "tracked", archived: Bool = false) -> PickyEventEnvelope {
    makeSessionProjectionSnapshotEvent(trackedSession(id: id, archived: archived))
}

extension PickyAgentClientRouterTests {
    @Test func asyncControlIgnoresAckAcceptedAndWrongOwnerUntilSettlement() async throws {
        let primary = StubAgentClient(id: "primary")
        let pool = PickyAgentDaemonPool(configuration: .init(token: "t", appSupportRoot: FileManager.default.temporaryDirectory))
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        defer { router.disconnect() }
        await router.connect()
        let control = try #require(router.asyncTaskControl)
        let command = try asyncControlContext(requestID: "context").command(.prepareSessionArchive)
        var completed = false
        let operation = Task {
            let result = try await control.executeAsyncControl(command)
            completed = true
            return result
        }
        try await waitUntil { primary.sentCommands.contains { $0.command == command } }
        primary.emit(.protocolEvent(makeAckEnvelope(commandId: command.requestId)))
        primary.emit(.protocolEvent(asyncControlEnvelope(.asyncTaskCommandResult(asyncControlResult(command, outcome: .accepted)))))
        var wrongOwner = asyncControlResult(command)
        wrongOwner.runtimeInstanceId = "replacement"
        primary.emit(.protocolEvent(asyncControlEnvelope(.asyncTaskCommandResult(wrongOwner))))
        // Await a later event on the same production stream, not a wall-clock sleep.
        let barrier = Task { try await control.asyncControlContext(sessionID: "tracked") }
        try await waitUntil { primary.sentCommands.contains { $0.type == .getAsyncControlContext } }
        let contextRequest = try #require(primary.sentCommands.last { $0.type == .getAsyncControlContext })
        primary.emit(.protocolEvent(asyncControlEnvelope(.asyncControlContext(asyncControlContext(requestID: contextRequest.id)))))
        _ = try await barrier.value
        #expect(!completed)
        let settled = asyncControlResult(command)
        primary.emit(.protocolEvent(asyncControlEnvelope(.asyncTaskCommandResult(settled))))
        #expect(try await operation.value == settled)
    }

    @Test func lostAsyncReplyRetriesIdenticalEnvelopeAndDoesNotClaimSuccess() async throws {
        let primary = StubAgentClient(id: "primary")
        let pool = PickyAgentDaemonPool(configuration: .init(token: "t", appSupportRoot: FileManager.default.temporaryDirectory))
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        defer { router.disconnect() }
        router.asyncControlTransport.timeoutNanoseconds = 1_000_000
        await router.connect()
        let control = try #require(router.asyncTaskControl)
        let command = try asyncControlContext(requestID: "context").command(.cancelRuntimeRelease)
        await #expect(throws: PickyAsyncControlError.pending(requestId: command.requestId)) {
            try await control.executeAsyncControl(command)
        }
        let first = try #require(primary.sentCommands.last { $0.type == .asyncTaskCommand })
        router.asyncControlTransport.timeoutNanoseconds = 1_000_000_000
        primary.onSendInject = { envelope in
            guard let command = envelope.command else { return }
            primary.emit(.protocolEvent(asyncControlEnvelope(.asyncTaskCommandResult(asyncControlResult(command)))))
        }
        #expect(try await control.executeAsyncControl(command).outcome == .settled)
        let retries = primary.sentCommands.filter { $0.type == .asyncTaskCommand }
        #expect(retries.count == 2)
        #expect(retries.allSatisfy { $0 == first })
    }

    /// Regression: a running Pickle advances its work revision while the archive
    /// choice dialog is open. The chosen mode must still archive at the current revision.
    @Test func archiveChoiceRetriesStalePreparationAtCurrentRevision() async throws {
        let primary = StubAgentClient(id: "primary")
        let pool = PickyAgentDaemonPool(configuration: .init(token: "t", appSupportRoot: FileManager.default.temporaryDirectory))
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        defer { router.disconnect() }
        await router.connect()
        let control = try #require(router.asyncTaskControl)
        var ownerRevision = 4
        primary.onSendInject = { envelope in
            if envelope.type == .getAsyncControlContext {
                var context = asyncControlContext(requestID: envelope.id)
                context.workRevision = ownerRevision
                context.requiresArchiveChoice = true
                primary.emit(.protocolEvent(asyncControlEnvelope(.asyncControlContext(context))))
            } else if let command = envelope.command {
                var result = asyncControlResult(command, outcome: command.workRevision == ownerRevision ? .settled : .stale)
                result.workRevision = ownerRevision
                if command.type == .prepareSessionArchive { result.preparationId = "prep" }
                primary.emit(.protocolEvent(asyncControlEnvelope(.asyncTaskCommandResult(result))))
            }
        }
        await #expect(throws: PickyAsyncControlError.archiveChoiceRequired) {
            try await control.archiveAsyncSession(sessionID: "tracked", mode: nil)
        }
        ownerRevision = 9 // tool activity while the dialog is open
        try await control.archiveAsyncSession(sessionID: "tracked", mode: .continue)

        let prepares = primary.sentCommands.compactMap(\.command).filter { $0.type == .prepareSessionArchive }
        #expect(prepares.map(\.workRevision) == [4, 9])
        let execute = try #require(primary.sentCommands.last { $0.command?.type == .executeSessionArchive }?.command)
        #expect(execute.workRevision == 9)
        #expect(execute.mode == .continue)
    }

    /// Regression: a tracked Pickle whose runtime cannot be attached (its working folder was
    /// deleted) has no owner to prepare an archive with. It archives directly, with no choice.
    @Test func trackedPickleWithoutRuntimeOwnerArchivesWithoutOwnerChoice() async throws {
        let primary = StubAgentClient(id: "primary")
        let pool = PickyAgentDaemonPool(configuration: .init(token: "t", appSupportRoot: FileManager.default.temporaryDirectory))
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        defer { router.disconnect() }
        await router.connect()
        let control = try #require(router.asyncTaskControl)
        primary.onSendInject = { envelope in
            if envelope.type == .getAsyncControlContext {
                var context = asyncControlContext(requestID: envelope.id, ready: false)
                context.runtimeInstanceId = nil
                context.archiveIntentId = nil
                context.requiresArchiveChoice = true
                context.noRuntimeOwner = true
                primary.emit(.protocolEvent(asyncControlEnvelope(.asyncControlContext(context))))
            } else if envelope.type == .setSessionArchived {
                primary.emit(.protocolEvent(makeAckEnvelope(commandId: envelope.id)))
            }
        }

        try await control.archiveAsyncSession(sessionID: "tracked", mode: nil)

        #expect(primary.sentCommands.contains { $0.type == .setSessionArchived && $0.sessionId == "tracked" && $0.archived == true })
        #expect(!primary.sentCommands.contains { $0.type == .asyncTaskCommand })
        // Nothing runs without a runtime, so the child is released without an owner approval.
        #expect(try await control.releaseArchivedAsyncSession(sessionID: "tracked"))
        #expect(!primary.sentCommands.contains { $0.command?.type == .prepareRuntimeRelease })
    }

    @Test func incompleteAsyncCoverageOffersRetainedArchiveAndMovesDockOnlyAfterSettlement() async throws {
        let primary = StubAgentClient(id: "primary")
        let pool = PickyAgentDaemonPool(configuration: .init(token: "t", appSupportRoot: FileManager.default.temporaryDirectory))
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        defer { router.disconnect() }
        let viewModel = PickySessionListViewModel(client: router, notificationCenter: PickyNoopNotificationCenter(),
            archiveStore: RouterArchiveStore(), archiveCommitDelayNanoseconds: 60_000_000_000)
        viewModel.apply(.protocolEvent(trackedSessionEvent()))
        primary.onSendInject = { envelope in
            if envelope.type == .getAsyncControlContext {
                var context = asyncControlContext(requestID: envelope.id, ready: false)
                context.requiresArchiveChoice = true
                primary.emit(.protocolEvent(asyncControlEnvelope(.asyncControlContext(context))))
            } else if let command = envelope.command {
                primary.emit(.protocolEvent(asyncControlEnvelope(.asyncTaskCommandResult(asyncControlResult(command)))))
            }
        }
        await router.connect()
        viewModel.archive(sessionID: "tracked")
        try await waitUntil { viewModel.archiveCoordinator.states["tracked"] == .choosingMode }
        #expect(viewModel.sessions.map(\.id) == ["tracked"])
        await #expect(throws: PickyAsyncControlError.unsupported) {
            try await viewModel.archiveSessionConfirmed(sessionID: "tracked", mode: .stopThenArchive)
        }
        #expect(!primary.sentCommands.contains { $0.type == .asyncTaskCommand })
        #expect(viewModel.sessions.map(\.id) == ["tracked"])
        try await viewModel.archiveSessionConfirmed(sessionID: "tracked", mode: .continue)
        #expect(viewModel.sessions.isEmpty)
        #expect(viewModel.archivedSessions.map(\.id) == ["tracked"])
        #expect(primary.sentCommands.contains { $0.command?.type == .executeSessionArchive && $0.command?.mode == .continue })
    }

    @Test func archiveChoiceStopsRetryingWhenOwnerStaysStale() async throws {
        let primary = StubAgentClient(id: "primary")
        let pool = PickyAgentDaemonPool(configuration: .init(token: "t", appSupportRoot: FileManager.default.temporaryDirectory))
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        defer { router.disconnect() }
        await router.connect()
        let control = try #require(router.asyncTaskControl)
        primary.onSendInject = { envelope in
            if envelope.type == .getAsyncControlContext {
                primary.emit(.protocolEvent(asyncControlEnvelope(.asyncControlContext(asyncControlContext(requestID: envelope.id)))))
            } else if let command = envelope.command {
                primary.emit(.protocolEvent(asyncControlEnvelope(.asyncTaskCommandResult(asyncControlResult(command, outcome: .stale)))))
            }
        }
        await #expect(throws: (any Error).self) {
            try await control.archiveAsyncSession(sessionID: "tracked", mode: .continue)
        }
        #expect(primary.sentCommands.filter { $0.command?.type == .prepareSessionArchive }.count
            == PickyAsyncOwnerControlCoordinator.staleArchiveChoiceAttempts)
        #expect(!primary.sentCommands.contains { $0.command?.type == .executeSessionArchive })
    }

    @Test(arguments: [false, true]) func trackedArchiveMovesMembershipOnlyAfterOwnerSettlement(projectionV2: Bool) async throws {
        let primary = StubAgentClient(id: "primary")
        let pool = PickyAgentDaemonPool(configuration: .init(token: "t", appSupportRoot: FileManager.default.temporaryDirectory))
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        defer { router.disconnect() }
        let storage = PickyRegistrySessionProjectionStorage()
        let viewModel = PickySessionListViewModel(client: router, notificationCenter: PickyNoopNotificationCenter(),
            archiveStore: RouterArchiveStore(), archiveCommitDelayNanoseconds: 60_000_000_000,
            sessionProjectionStorage: storage)
        if projectionV2 {
            let session = trackedSession()
            let encoder = JSONEncoder()
            encoder.dateEncodingStrategy = .iso8601
            let projection = try JSONSerialization.jsonObject(with: encoder.encode(session))
            let data = try JSONSerialization.data(withJSONObject: ["sessionId": "tracked", "epoch": "epoch", "revision": 1,
                "complete": true, "omittedFields": [String](), "projection": projection])
            let snapshot = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickySessionProjectionSnapshot.self, from: data)
            viewModel.apply(.protocolEvent(asyncControlEnvelope(.sessionProjectionSnapshot(snapshot))))
        } else { viewModel.apply(.protocolEvent(trackedSessionEvent())) }
        let originalStore = storage.registry.existingSessionStore(sessionID: "tracked")
        primary.onSendInject = { envelope in
            if envelope.type == .getAsyncControlContext {
                primary.emit(.protocolEvent(asyncControlEnvelope(.asyncControlContext(asyncControlContext(requestID: envelope.id)))))
            } else if let command = envelope.command, command.type == .prepareSessionArchive {
                primary.emit(.protocolEvent(asyncControlEnvelope(.asyncTaskCommandResult(asyncControlResult(command)))))
            }
        }
        await router.connect()
        viewModel.archive(sessionID: "tracked")
        try await waitUntil { viewModel.archiveCoordinator.states["tracked"] == .choosingMode }
        #expect(viewModel.sessions.map(\.id) == ["tracked"])
        #expect(!primary.sentCommands.contains { $0.type == .setSessionArchived || $0.type == .asyncTaskCommand })
        let archive = Task { try await viewModel.archiveSessionConfirmed(sessionID: "tracked", mode: .continue) }
        try await waitUntil { primary.sentCommands.contains { $0.command?.type == .executeSessionArchive } }
        let execute = try #require(primary.sentCommands.last { $0.command?.type == .executeSessionArchive }?.command)
        #expect(execute.requireQuiescence == nil)
        #expect(primary.sentCommands.last { $0.command?.type == .prepareSessionArchive }?.command?.requireQuiescence == nil)
        #expect(viewModel.sessions.map(\.id) == ["tracked"])
        #expect(viewModel.archivedSessions.isEmpty)
        primary.emit(.protocolEvent(makeAckEnvelope(commandId: execute.requestId)))
        primary.emit(.protocolEvent(asyncControlEnvelope(.asyncTaskCommandResult(asyncControlResult(execute, outcome: .accepted)))))
        primary.emit(.protocolEvent(asyncControlEnvelope(.asyncTaskCommandResult(asyncControlResult(execute)))))
        try await archive.value
        #expect(viewModel.sessions.isEmpty)
        #expect(viewModel.archivedSessions.map(\.id) == ["tracked"])
        #expect(storage.registry.existingSessionStore(sessionID: "tracked") === originalStore)
    }

    @Test func overlappingArchiveChoicesKeepTheVisibleTargetUntilItsOperationSettles() async throws {
        let primary = StubAgentClient(id: "primary")
        let pool = PickyAgentDaemonPool(configuration: .init(
            token: "t", appSupportRoot: FileManager.default.temporaryDirectory))
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        defer { router.disconnect() }
        let storage = PickyRegistrySessionProjectionStorage()
        let viewModel = PickySessionListViewModel(client: router, notificationCenter: PickyNoopNotificationCenter(),
            archiveStore: RouterArchiveStore(), archiveCommitDelayNanoseconds: 60_000_000_000,
            sessionProjectionStorage: storage)
        await router.connect()
        for id in ["first", "second"] {
            viewModel.apply(.protocolEvent(trackedSessionEvent(id: id)))
        }
        let actions = PickyHUDArchiveActionController()
        primary.onSendInject = { envelope in
            if envelope.type == .getAsyncControlContext {
                var context = asyncControlContext(requestID: envelope.id, sessionID: envelope.sessionId ?? "")
                context.requiresArchiveChoice = true
                primary.emit(.protocolEvent(asyncControlEnvelope(.asyncControlContext(context))))
            } else if let command = envelope.command {
                primary.emit(.protocolEvent(asyncControlEnvelope(.asyncTaskCommandResult(asyncControlResult(command)))))
            }
        }
        actions.request(sessionID: "first", commands: viewModel, onConfirmed: { _ in })
        try await waitUntil { actions.choiceSessionID == "first" }
        actions.request(sessionID: "second", commands: viewModel, onConfirmed: { _ in })
        // Let the second request reach the same production event stream before choosing.
        for _ in 0..<10 { await Task.yield() }
        #expect(actions.choiceSessionID == "first", "A visible choice must never be replaced by B")
        actions.choose(.continue)
        try await waitUntil { viewModel.archivedSessions.map(\.id).contains("first") }
        #expect(viewModel.archivedSessions.map(\.id) == ["first"])
        #expect(viewModel.sessions.map(\.id) == ["second"])
        try await waitUntil { actions.choiceSessionID == "second" }
        actions.cancelChoice()
        #expect(viewModel.sessions.map(\.id) == ["second"])
    }

    @Test func archiveChoiceErrorAndCancellationReleaseTheNextTargetAndAllowRetry() async throws {
        let primary = StubAgentClient(id: "primary")
        let pool = PickyAgentDaemonPool(configuration: .init(
            token: "t", appSupportRoot: FileManager.default.temporaryDirectory))
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        defer { router.disconnect() }
        let viewModel = PickySessionListViewModel(client: router, notificationCenter: PickyNoopNotificationCenter(),
            archiveStore: RouterArchiveStore(), archiveCommitDelayNanoseconds: 60_000_000_000,
            sessionProjectionStorage: PickyRegistrySessionProjectionStorage())
        await router.connect()
        for id in ["first", "second"] { viewModel.apply(.protocolEvent(trackedSessionEvent(id: id))) }
        let actions = PickyHUDArchiveActionController()
        primary.onSendInject = { envelope in
            if envelope.type == .getAsyncControlContext {
                var context = asyncControlContext(requestID: envelope.id, sessionID: envelope.sessionId ?? "")
                context.requiresArchiveChoice = true
                primary.emit(.protocolEvent(asyncControlEnvelope(.asyncControlContext(context))))
            } else if let command = envelope.command, command.type == .prepareSessionArchive {
                primary.emit(.protocolEvent(asyncControlEnvelope(.asyncTaskCommandResult(
                    asyncControlResult(command, outcome: .stale)))))
            }
        }
        actions.request(sessionID: "first", commands: viewModel, onConfirmed: { _ in })
        try await waitUntil { actions.choiceSessionID == "first" }
        actions.request(sessionID: "second", commands: viewModel, onConfirmed: { _ in })
        actions.choose(.continue)
        try await waitUntil { actions.error != nil }
        #expect(actions.choiceSessionID == nil)
        #expect(viewModel.archivedSessions.isEmpty)
        actions.dismissError()
        try await waitUntil { actions.choiceSessionID == "second" }
        actions.cancelChoice()
        actions.request(sessionID: "first", commands: viewModel, onConfirmed: { _ in })
        try await waitUntil { actions.choiceSessionID == "first" }
        actions.cancelChoice()
        #expect(viewModel.sessions.map(\.id).sorted() == ["first", "second"])
    }

    @Test func trackedCLIBridgeDoesNotFinishOnDispatchOrAcceptedResult() async throws {
        let primary = StubAgentClient(id: "primary")
        let pool = PickyAgentDaemonPool(configuration: .init(token: "t", appSupportRoot: FileManager.default.temporaryDirectory))
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        defer { router.disconnect() }
        primary.onSendInject = { envelope in
            if envelope.type == .getAsyncControlContext {
                primary.emit(.protocolEvent(asyncControlEnvelope(.asyncControlContext(asyncControlContext(requestID: envelope.id)))))
            }
        }
        await router.connect()
        primary.emit(.protocolEvent(trackedSessionEvent()))
        primary.emit(.protocolEvent(try makePickleBridgeRequestEvent(operation: "abort", sessionId: "tracked")))
        try await waitUntil { primary.sentCommands.contains { $0.type == .abort } }
        let abort = try #require(primary.sentCommands.last { $0.type == .abort })
        var result = asyncControlResult(try asyncControlContext(requestID: "context").command(.cancelAsyncTask, requestId: abort.id), outcome: .accepted)
        primary.emit(.protocolEvent(makeAckEnvelope(commandId: abort.id)))
        primary.emit(.protocolEvent(asyncControlEnvelope(.asyncTaskCommandResult(result))))
        #expect(!primary.sentCommands.contains { $0.type == .completePickleBridgeRequest })
        result.outcome = .settled
        primary.emit(.protocolEvent(asyncControlEnvelope(.asyncTaskCommandResult(result))))
        try await waitUntil { primary.sentCommands.contains { $0.type == .completePickleBridgeRequest } }
        #expect(primary.sentCommands.last { $0.type == .completePickleBridgeRequest }?.errorMessage == nil)
    }

    @Test func incompleteCoverageWithZeroTasksCannotPrepareChildRelease() async throws {
        let primary = StubAgentClient(id: "primary")
        let pool = PickyAgentDaemonPool(configuration: .init(token: "t", appSupportRoot: FileManager.default.temporaryDirectory))
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        defer { router.disconnect() }
        primary.onSendInject = { envelope in
            if envelope.type == .getAsyncControlContext {
                primary.emit(.protocolEvent(asyncControlEnvelope(.asyncControlContext(asyncControlContext(requestID: envelope.id, ready: false)))))
            }
        }
        await router.connect()
        let control = try #require(router.asyncTaskControl)
        await #expect(throws: PickyAsyncControlError.unsupported) { try await control.releaseArchivedAsyncSession(sessionID: "tracked") }
        #expect(!primary.sentCommands.contains { $0.command?.type == .prepareRuntimeRelease })
    }
}

extension PickyAgentClientRouterTests {
    @Test(arguments: [false, true]) func asyncReleaseCommitsThroughTheChildAndHonorsUndoAndCancelAcknowledgement(undo: Bool) async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-async-release-\(UUID().uuidString)")
        try makeStubAgentdPackage(at: root)
        defer { try? FileManager.default.removeItem(at: root) }
        let primary = StubAgentClient(id: "primary")
        let launcherFactory = StubChildDaemonSpawner()
        let pool = PickyAgentDaemonPool(configuration: .init(token: "t", appSupportRoot: root), factory: launcherFactory)
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        defer { router.disconnect(); pool.terminateAllChildren() }
        await router.connect()
        let spawning = Task { try await router.spawnChildClient(sessionId: "tracked", cwd: root.path) }
        let runner = try await launcherFactory.waitForRunner(sessionId: "tracked")
        launcherFactory.emitReady(for: "tracked")
        let child = try #require(try await spawning.value as? StubAgentClient)
        child.emit(.protocolEvent(trackedSessionEvent(archived: true)))
        // The registry commit is what tells the router the child left booting,
        // so input is forwarded instead of queued behind the spawn.
        router.pickleSessionSummariesProvider = { [trackedSession(archived: true)] }
        router.sessionProjectionStorageDidChange()
        let control = try #require(router.asyncTaskControl)
        var approval: PickyReleaseApproval?
        child.onSendInject = { envelope in
            if envelope.type == .getAsyncControlContext {
                var context = asyncControlContext(requestID: envelope.id)
                if let approval {
                    context.workRevision = approval.workRevision
                    context.controlGeneration = approval.controlGeneration
                    context.admissionState = .closed
                    context.releasePrepared = approval
                }
                child.emit(.protocolEvent(asyncControlEnvelope(.asyncControlContext(context))))
            }
        }
        let releasing = Task { try await control.releaseArchivedAsyncSession(sessionID: "tracked") }
        try await waitUntil { child.sentCommands.contains { $0.command?.type == .prepareRuntimeRelease } }
        let prepare = try #require(child.sentCommands.last { $0.command?.type == .prepareRuntimeRelease }?.command)
        #expect(prepare.childGeneration != nil)
        var result = asyncControlResult(prepare)
        result.controlGeneration += 1
        approval = .init(operationId: result.operationId, releaseToken: "token", sessionId: "tracked",
            daemonInstanceId: "daemon", runtimeInstanceId: "runtime", childGeneration: try #require(prepare.childGeneration),
            archiveIntentId: "archive", workRevision: result.workRevision, controlGeneration: result.controlGeneration)
        result.releaseApproval = approval
        if undo {
            control.invalidateAsyncArchiveIntent(sessionID: "tracked")
            let restoring = Task { try await control.restoreAsyncSession(sessionID: "tracked") }
            child.emit(.protocolEvent(asyncControlEnvelope(.asyncTaskCommandResult(result))))
            #expect(try await releasing.value == false)
            try await waitUntil { child.sentCommands.contains { $0.command?.type == .cancelRuntimeRelease } }
            let cancel = try #require(child.sentCommands.last { $0.command?.type == .cancelRuntimeRelease }?.command)
            await #expect(throws: PickyAsyncControlError.self) {
                try await router.send(PickyCommandEnvelope(type: .followUp, sessionId: "tracked", text: "new input"))
            }
            #expect(runner.terminationCount == 0)
            child.emit(.protocolEvent(asyncControlEnvelope(.asyncTaskCommandResult(asyncControlResult(cancel)))))
            try await waitUntil { child.sentCommands.contains { $0.type == .setSessionArchived } }
            let unarchive = try #require(child.sentCommands.last { $0.type == .setSessionArchived })
            await #expect(throws: PickyAsyncControlError.self) {
                try await router.send(PickyCommandEnvelope(type: .followUp, sessionId: "tracked", text: "still waiting"))
            }
            child.emit(.protocolEvent(makeAckEnvelope(commandId: unarchive.id)))
            try await restoring.value
            try await router.send(PickyCommandEnvelope(type: .followUp, sessionId: "tracked", text: "new input"))
            #expect(child.sentCommands.contains { $0.type == .followUp })
            #expect(runner.terminationCount == 0)
            #expect(pool.endpoint(for: "tracked") != nil)
            // Undo came first, so the child was never asked to release.
            #expect(!child.sentCommands.contains { $0.type == .commitRuntimeRelease })
        } else {
            child.emit(.protocolEvent(asyncControlEnvelope(.asyncTaskCommandResult(result))))
            // The child is asked to release itself, with the approval's token and instance ids.
            try await waitUntil { child.sentCommands.contains { $0.type == .commitRuntimeRelease } }
            let commit = try #require(child.sentCommands.last { $0.type == .commitRuntimeRelease })
            #expect(commit.sessionId == "tracked")
            #expect(commit.releaseToken == "token")
            #expect(commit.daemonInstanceId == "daemon")
            #expect(commit.runtimeInstanceId == "runtime")
            // Until the child acknowledges (the Host holds that for the process exit), nothing is retired.
            try await Task.sleep(nanoseconds: 50_000_000)
            #expect(runner.terminationCount == 0)
            #expect(pool.endpoint(for: "tracked") != nil)
            child.emit(.protocolEvent(makeAckEnvelope(commandId: commit.id)))
            #expect(try await releasing.value)
            #expect(runner.terminationCount == 1)
            #expect(pool.endpoint(for: "tracked") == nil)
            #expect(child.disconnectCalls == 0)
        }
    }

    /// A child that refuses, or never answers, has released nothing: it keeps running, the app keeps the pending
    /// release (input to the Pickle stays held until it is resolved), and no bookkeeping happens.
    @Test(arguments: ["rejected", "unanswered"]) func aCommitTheChildRefusesOrNeverAnswersLeavesTheReleasePending(outcome: String) async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-release-refused-\(UUID().uuidString)")
        try makeStubAgentdPackage(at: root)
        defer { try? FileManager.default.removeItem(at: root) }
        let primary = StubAgentClient(id: "primary")
        let launchers = StubChildDaemonSpawner()
        let pool = PickyAgentDaemonPool(configuration: .init(token: "t", appSupportRoot: root), factory: launchers)
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        defer { router.disconnect(); pool.terminateAllChildren() }
        router.asyncControlTransport.timeoutNanoseconds = 200_000_000
        await router.connect()
        let spawning = Task { try await router.spawnChildClient(sessionId: "tracked", cwd: root.path) }
        let runner = try await launchers.waitForRunner(sessionId: "tracked")
        launchers.emitReady(for: "tracked")
        let child = try #require(try await spawning.value as? StubAgentClient)
        let control = try #require(router.asyncTaskControl)
        let (releasing, approval, commit) = try await releaseUntilCommit(of: "tracked", on: child, control: control)
        #expect(commit.releaseToken == approval.releaseToken)
        if outcome == "rejected" {
            child.emit(.protocolEvent(makeErrorEnvelope(commandId: commit.id, code: "async_control_blocked",
                message: "Release token does not match the prepared release")))
            #expect(try await releasing.value == false)
        } else {
            await #expect(throws: PickyAgentClientRouterError.self) { try await releasing.value }
        }
        #expect(runner.terminationCount == 0)
        #expect(pool.endpoint(for: "tracked") != nil)
        await #expect(throws: PickyAsyncControlError.self) {
            try await router.send(PickyCommandEnvelope(type: .followUp, sessionId: "tracked", text: "held while a release is pending"))
        }
    }

    /// The same failure, then a retry: it starts from a fresh approval request, not the retained dead one.
    @Test func aRetryAfterAReleaseFailedPastTheFenceAsksForAFreshApproval() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-release-retry-\(UUID().uuidString)")
        try makeStubAgentdPackage(at: root)
        defer { try? FileManager.default.removeItem(at: root) }
        let primary = StubAgentClient(id: "primary")
        let launchers = StubChildDaemonSpawner()
        let pool = PickyAgentDaemonPool(configuration: .init(token: "t", appSupportRoot: root), factory: launchers)
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        defer { router.disconnect(); pool.terminateAllChildren() }
        router.asyncControlTransport.timeoutNanoseconds = 500_000_000
        await router.connect()
        let spawning = Task { try await router.spawnChildClient(sessionId: "tracked", cwd: root.path) }
        _ = try await launchers.waitForRunner(sessionId: "tracked")
        launchers.emitReady(for: "tracked")
        let child = try #require(try await spawning.value as? StubAgentClient)
        let control = try #require(router.asyncTaskControl)
        let (releasing, _, commit) = try await releaseUntilCommit(of: "tracked", on: child, control: control)
        let firstPrepare = try #require(child.sentCommands.last { $0.command?.type == .prepareRuntimeRelease }?.command)
        child.emit(.protocolEvent(makeErrorEnvelope(commandId: commit.id, code: "runtime_release_failed",
            message: "Runtime release could not be completed: pi would not shut down")))
        #expect(try await releasing.value == false)

        let retrying = Task { try await control.releaseArchivedAsyncSession(sessionID: "tracked") }
        defer { retrying.cancel() }
        try await waitUntil { child.sentCommands.filter { $0.command?.type == .prepareRuntimeRelease }.count == 2 }
        let retryPrepare = try #require(child.sentCommands.last { $0.command?.type == .prepareRuntimeRelease }?.command)
        #expect(retryPrepare.requestId != firstPrepare.requestId)
    }

    /// Undo or delete that begins after the commit was sent cancels the release: the child may already be gone,
    /// but the release does not retire the child bookkeeping that undo or delete is using.
    @Test(arguments: ["undo", "delete"]) func undoOrDeleteWhileTheChildIsCommittingCancelsTheReleaseBookkeeping(action: String) async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-release-cancelled-\(UUID().uuidString)")
        try makeStubAgentdPackage(at: root)
        defer { try? FileManager.default.removeItem(at: root) }
        let primary = StubAgentClient(id: "primary")
        let launchers = StubChildDaemonSpawner()
        let pool = PickyAgentDaemonPool(configuration: .init(token: "t", appSupportRoot: root), factory: launchers)
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        defer { router.disconnect(); pool.terminateAllChildren() }
        await router.connect()
        let spawning = Task { try await router.spawnChildClient(sessionId: "tracked", cwd: root.path) }
        let runner = try await launchers.waitForRunner(sessionId: "tracked")
        launchers.emitReady(for: "tracked")
        let child = try #require(try await spawning.value as? StubAgentClient)
        let control = try #require(router.asyncTaskControl)
        let (releasing, _, commit) = try await releaseUntilCommit(of: "tracked", on: child, control: control)
        if action == "undo" {
            control.invalidateAsyncArchiveIntent(sessionID: "tracked")
        } else {
            control.beginDeletion(sessionID: "tracked")
        }
        child.emit(.protocolEvent(makeAckEnvelope(commandId: commit.id)))
        #expect(try await releasing.value == false)
        try await Task.sleep(nanoseconds: 50_000_000)
        #expect(runner.terminationCount == 0)
        #expect(pool.endpoint(for: "tracked") != nil)
    }

    /// Starts the release of a Pickle and plays the child through `prepareRuntimeRelease` (it approves; later
    /// contexts carry that approval) until the app sends its `commitRuntimeRelease`.
    private func releaseUntilCommit(of sessionID: String, on child: StubAgentClient, control: any PickyAsyncTaskControlling) async throws
        -> (releasing: Task<Bool, Error>, approval: PickyReleaseApproval, commit: PickyCommandEnvelope) {
        var approval: PickyReleaseApproval?
        child.onSendInject = { envelope in
            if envelope.type == .getAsyncControlContext {
                var context = asyncControlContext(requestID: envelope.id)
                if let approval {
                    context.workRevision = approval.workRevision
                    context.controlGeneration = approval.controlGeneration
                    context.admissionState = .closed
                    context.releasePrepared = approval
                }
                child.emit(.protocolEvent(asyncControlEnvelope(.asyncControlContext(context))))
            }
        }
        let releasing = Task { try await control.releaseArchivedAsyncSession(sessionID: sessionID) }
        try await waitUntil { child.sentCommands.contains { $0.command?.type == .prepareRuntimeRelease } }
        let prepare = try #require(child.sentCommands.last { $0.command?.type == .prepareRuntimeRelease }?.command)
        var result = asyncControlResult(prepare)
        result.controlGeneration += 1
        let granted = PickyReleaseApproval(operationId: result.operationId, releaseToken: "token", sessionId: sessionID,
            daemonInstanceId: "daemon", runtimeInstanceId: "runtime", childGeneration: try #require(prepare.childGeneration),
            archiveIntentId: "archive", workRevision: result.workRevision, controlGeneration: result.controlGeneration)
        approval = granted
        result.releaseApproval = granted
        child.emit(.protocolEvent(asyncControlEnvelope(.asyncTaskCommandResult(result))))
        try await waitUntil { child.sentCommands.contains { $0.type == .commitRuntimeRelease } }
        return (releasing, granted, try #require(child.sentCommands.last { $0.type == .commitRuntimeRelease }))
    }

    /// A released owner resumes without a runtime; restore must still reach the daemon,
    /// which resumes a fresh runtime and cancels the release token itself.
    @Test func restoreAfterCompletedReleaseSendsUnarchiveWithoutRuntime() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-released-restore-\(UUID().uuidString)")
        try makeStubAgentdPackage(at: root)
        defer { try? FileManager.default.removeItem(at: root) }
        let primary = StubAgentClient(id: "primary")
        let launchers = StubChildDaemonSpawner()
        let pool = PickyAgentDaemonPool(configuration: .init(token: "t", appSupportRoot: root), factory: launchers)
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        defer { router.disconnect(); pool.terminateAllChildren() }
        await router.connect()
        let spawning = Task { try await router.spawnChildClient(sessionId: "tracked", cwd: root.path) }
        _ = try await launchers.waitForRunner(sessionId: "tracked")
        launchers.emitReady(for: "tracked")
        let child = try #require(try await spawning.value as? StubAgentClient)
        child.emit(.protocolEvent(trackedSessionEvent(archived: true)))
        child.onSendInject = { envelope in
            guard envelope.type == .getAsyncControlContext else { return }
            var context = asyncControlContext(requestID: envelope.id)
            context.runtimeInstanceId = nil
            context.tracking = .unsupported
            context.admissionState = .closed
            context.releasePrepared = .init(operationId: "op", releaseToken: "token", sessionId: "tracked",
                daemonInstanceId: "old-daemon", runtimeInstanceId: "old-runtime", childGeneration: 1,
                archiveIntentId: "archive", workRevision: 4, controlGeneration: 1)
            child.emit(.protocolEvent(asyncControlEnvelope(.asyncControlContext(context))))
        }
        let control = try #require(router.asyncTaskControl)
        control.invalidateAsyncArchiveIntent(sessionID: "tracked")
        let restoring = Task { try await control.restoreAsyncSession(sessionID: "tracked") }
        try await waitUntil { child.sentCommands.contains { $0.type == .setSessionArchived } }
        let unarchive = try #require(child.sentCommands.last { $0.type == .setSessionArchived })
        #expect(unarchive.archived == false)
        #expect(!child.sentCommands.contains { $0.command?.type == .cancelRuntimeRelease })
        child.emit(.protocolEvent(makeAckEnvelope(commandId: unarchive.id)))
        try await restoring.value
    }

    /// After an app restart the released Pickle has no child; the primary owner
    /// answers with the daemon's real released-owner context shape.
    @Test func restoreReleasedPickleAfterAppRestartReachesPrimaryOwner() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-restart-restore-\(UUID().uuidString)")
        try makeStubAgentdPackage(at: root)
        defer { try? FileManager.default.removeItem(at: root) }
        let primary = StubAgentClient(id: "primary")
        let pool = PickyAgentDaemonPool(configuration: .init(token: "t", appSupportRoot: root),
            factory: StubChildDaemonSpawner())
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        defer { router.disconnect(); pool.terminateAllChildren() }
        await router.connect()
        primary.onSendInject = { envelope in
            guard envelope.type == .getAsyncControlContext else { return }
            let json = #"{"id":"e","protocolVersion":"\#(pickyAgentProtocolVersion)","timestamp":"2026-09-28T09:01:09.027Z","type":"asyncControlContext","requestId":"\#(envelope.id)","sessionId":"tracked","requiresArchiveChoice":true,"archiveIntentId":"archive","releasePrepared":{"operationId":"op","releaseToken":"token","sessionId":"tracked","daemonInstanceId":"old-daemon","runtimeInstanceId":"old-runtime","childGeneration":2,"archiveIntentId":"archive","workRevision":60,"controlGeneration":8},"daemonInstanceId":"daemon","workRevision":60,"controlGeneration":8,"admissionState":"closed","tracking":"unsupported","expectedProviders":[],"readyProviders":[]}"#
            if let event = try? JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: Data(json.utf8)) {
                primary.emit(.protocolEvent(event))
            }
        }
        primary.emit(.protocolEvent(trackedSessionEvent(archived: true)))
        let control = try #require(router.asyncTaskControl)
        control.invalidateAsyncArchiveIntent(sessionID: "tracked")
        let restoring = Task { try await control.restoreAsyncSession(sessionID: "tracked") }
        try await waitUntil { primary.sentCommands.contains { $0.type == .setSessionArchived } }
        let unarchive = try #require(primary.sentCommands.last { $0.type == .setSessionArchived })
        #expect(unarchive.archived == false)
        #expect(!primary.sentCommands.contains { $0.command?.type == .cancelRuntimeRelease })
        // Resuming the released Pi runtime delays the owner's ACK past one second.
        try await Task.sleep(nanoseconds: 1_500_000_000)
        primary.emit(.protocolEvent(makeAckEnvelope(commandId: unarchive.id)))
        try await restoring.value
        try await router.send(PickyCommandEnvelope(type: .followUp, sessionId: "tracked", text: "after restore"))
        #expect(primary.sentCommands.contains { $0.type == .followUp })
    }

    @Test func pendingArchiveReleaseCannotTerminateChildDuringExplicitDeletion() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-release-delete-\(UUID().uuidString)")
        try makeStubAgentdPackage(at: root)
        defer { try? FileManager.default.removeItem(at: root) }
        let primary = StubAgentClient(id: "primary")
        let launchers = StubChildDaemonSpawner()
        let pool = PickyAgentDaemonPool(configuration: .init(token: "t", appSupportRoot: root), factory: launchers)
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        defer { router.disconnect(); pool.terminateAllChildren() }
        await router.connect()
        let spawning = Task { try await router.spawnChildClient(sessionId: "tracked", cwd: root.path) }
        let runner = try await launchers.waitForRunner(sessionId: "tracked")
        launchers.emitReady(for: "tracked")
        let child = try #require(try await spawning.value as? StubAgentClient)
        var approval: PickyReleaseApproval?
        child.onSendInject = { envelope in
            if envelope.type == .getAsyncControlContext {
                var context = asyncControlContext(requestID: envelope.id)
                if let approval {
                    context.workRevision = approval.workRevision
                    context.controlGeneration = approval.controlGeneration
                    context.admissionState = .closed
                    context.releasePrepared = approval
                }
                child.emit(.protocolEvent(asyncControlEnvelope(.asyncControlContext(context))))
            }
        }
        let control = try #require(router.asyncTaskControl)
        let releasing = Task { try await control.releaseArchivedAsyncSession(sessionID: "tracked") }
        try await waitUntil { child.sentCommands.contains { $0.command?.type == .prepareRuntimeRelease } }
        let prepare = try #require(child.sentCommands.last { $0.command?.type == .prepareRuntimeRelease }?.command)
        let deletion = Task { try await router.sendAwaitingError(PickyCommandEnvelope(type: .deleteSession,
            sessionId: "tracked"), timeout: 2, requireAcknowledgement: true) }
        try await waitUntil { child.sentCommands.contains { $0.type == .deleteSession } }
        var result = asyncControlResult(prepare)
        result.controlGeneration += 1
        approval = .init(operationId: result.operationId, releaseToken: "token", sessionId: "tracked",
            daemonInstanceId: "daemon", runtimeInstanceId: "runtime", childGeneration: try #require(prepare.childGeneration),
            archiveIntentId: "archive", workRevision: result.workRevision, controlGeneration: result.controlGeneration)
        result.releaseApproval = approval
        child.emit(.protocolEvent(asyncControlEnvelope(.asyncTaskCommandResult(result))))
        #expect(try await releasing.value == false)
        #expect(runner.terminationCount == 0)
        // Deletion began first, so the child was never asked to release itself.
        #expect(!child.sentCommands.contains { $0.type == .commitRuntimeRelease })
        let deleteCommand = try #require(child.sentCommands.last { $0.type == .deleteSession })
        child.emit(.protocolEvent(makeAckEnvelope(commandId: deleteCommand.id)))
        #expect(try await deletion.value == nil)
        #expect(runner.terminationCount == 0)
    }

    @Test func explicitV2ArchivedDeletionWaitsForOwnerACKBeforeRemovingRunningPickle() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-v2-delete-\(UUID().uuidString)")
        try makeStubAgentdPackage(at: root)
        defer { try? FileManager.default.removeItem(at: root) }
        let primary = StubAgentClient(id: "primary")
        let launchers = StubChildDaemonSpawner()
        let pool = PickyAgentDaemonPool(configuration: .init(token: "t", appSupportRoot: root), factory: launchers)
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool,
            supportsSessionProjectionV2: true)
        let storage = PickyRegistrySessionProjectionStorage()
        let archive = RouterArchiveStore()
        let viewModel = PickySessionListViewModel(client: router, notificationCenter: PickyNoopNotificationCenter(),
            archiveStore: archive, childSessionReleaser: router, sessionProjectionStorage: storage)
        defer { viewModel.stop(); pool.terminateAllChildren() }
        viewModel.start()
        try await waitUntil { primary.sentCommands.contains { $0.type == .registerAppCapabilities } }
        let spawning = Task { try await router.spawnChildClient(sessionId: "tracked", cwd: root.path) }
        let runner = try await launchers.waitForRunner(sessionId: "tracked")
        launchers.emitReady(for: "tracked")
        let child = try #require(try await spawning.value as? StubAgentClient)
        var session = trackedSession(archived: true)
        session.status = .running
        session.asyncWorkSummary = .init(tracking: .ready, activeRootCount: 1, pendingCompletionCount: 0,
            uncertainExecutionCount: 0, attentionCount: 0, workRevision: 4, canReleaseRuntime: false)
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        let projection = try JSONSerialization.jsonObject(with: encoder.encode(session))
        let data = try JSONSerialization.data(withJSONObject: ["sessionId": "tracked", "epoch": "epoch",
            "revision": 1, "complete": true, "omittedFields": [String](), "projection": projection])
        let snapshot = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickySessionProjectionSnapshot.self, from: data)
        child.emit(.protocolEvent(asyncControlEnvelope(.sessionProjectionSnapshot(snapshot))))
        try await waitUntil { viewModel.archivedSessions.first?.status == .running }

        viewModel.deleteArchivedSession(sessionID: "tracked")
        try await waitUntil { child.sentCommands.contains { $0.type == .deleteSession } }
        // Stopping native work publishes a quiescent v2 projection before the
        // physical deletion ACK. It must not trigger automatic archive release.
        let quiescent = #"{"sessionId":"tracked","epoch":"epoch","baseRevision":1,"revision":2,"mutations":[{"type":"metaPatch","patch":{"status":"waiting_for_input","asyncWorkSummary":{"tracking":"ready","activeRootCount":0,"pendingCompletionCount":0,"uncertainExecutionCount":0,"attentionCount":0,"workRevision":5,"canReleaseRuntime":true}}}]}"#
        let update = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickySessionProjectionTransaction.self, from: Data(quiescent.utf8))
        child.emit(.protocolEvent(asyncControlEnvelope(.sessionProjectionTransaction(update))))
        try await waitUntil { viewModel.archivedSessions.first?.asyncWorkSummary?.workRevision == 5 }
        viewModel.releaseArchivedTerminalChildIfCommitted(try #require(viewModel.archivedSessions.first))
        #expect(!child.sentCommands.contains { $0.command?.type == .prepareRuntimeRelease })
        #expect(storage.registry.archivedSessionIDs == ["tracked"])
        #expect(runner.terminationCount == 0)
        let deletion = try #require(child.sentCommands.last { $0.type == .deleteSession })
        child.emit(.protocolEvent(makeAckEnvelope(commandId: deletion.id)))
        try await waitUntil { storage.registry.archivedSessionIDs.isEmpty && runner.terminationCount == 1 }
        #expect(archive.archivedSessionIDs.isEmpty)
    }

    @Test func v2WaitingArchiveReleasesOnlyWhenOwnerConfirmsEmptyWork() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-v2-empty-release-\(UUID().uuidString)")
        try makeStubAgentdPackage(at: root)
        defer { try? FileManager.default.removeItem(at: root) }
        let primary = StubAgentClient(id: "primary")
        let launchers = StubChildDaemonSpawner()
        let pool = PickyAgentDaemonPool(configuration: .init(token: "t", appSupportRoot: root), factory: launchers)
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool,
            supportsSessionProjectionV2: true)
        let storage = PickyRegistrySessionProjectionStorage()
        let viewModel = PickySessionListViewModel(client: router, notificationCenter: PickyNoopNotificationCenter(),
            archiveStore: RouterArchiveStore(), sessionProjectionStorage: storage)
        defer { viewModel.stop(); pool.terminateAllChildren() }
        viewModel.start()
        try await waitUntil { primary.sentCommands.contains {
            $0.type == .registerAppCapabilities && $0.capabilities?.contains("sessionProjectionV2") == true
        } }
        let spawning = Task { try await router.spawnChildClient(sessionId: "tracked", cwd: root.path) }
        let runner = try await launchers.waitForRunner(sessionId: "tracked")
        launchers.emitReady(for: "tracked")
        let child = try #require(try await spawning.value as? StubAgentClient)
        var approval: PickyReleaseApproval?
        child.onSendInject = { envelope in
            guard envelope.type == .getAsyncControlContext else { return }
            var context = asyncControlContext(requestID: envelope.id)
            context.workRevision = 7
            if let approval {
                context.workRevision = approval.workRevision
                context.controlGeneration = approval.controlGeneration
                context.admissionState = .closed
                context.releasePrepared = approval
            }
            child.emit(.protocolEvent(asyncControlEnvelope(.asyncControlContext(context))))
        }

        var session = trackedSession(archived: true)
        session.status = .waiting_for_input
        session.asyncWorkSummary = .init(tracking: .ready, activeRootCount: 1, pendingCompletionCount: 0,
            uncertainExecutionCount: 0, attentionCount: 0, workRevision: 4, canReleaseRuntime: false)
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        let projection = try JSONSerialization.jsonObject(with: encoder.encode(session))
        let data = try JSONSerialization.data(withJSONObject: ["sessionId": "tracked", "epoch": "epoch",
            "revision": 1, "complete": true, "omittedFields": [String](), "projection": projection])
        let snapshot = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickySessionProjectionSnapshot.self, from: data)
        child.emit(.protocolEvent(asyncControlEnvelope(.sessionProjectionSnapshot(snapshot))))
        try await waitUntil { viewModel.archivedSessions.first?.status == .waiting_for_input }

        func patch(revision: Int, summary: String) throws -> PickySessionProjectionTransaction {
            let json = #"{"sessionId":"tracked","epoch":"epoch","baseRevision":\#(revision - 1),"revision":\#(revision),"mutations":[{"type":"metaPatch","patch":{"asyncWorkSummary":{\#(summary)}}}]}"#
            return try JSONDecoder.pickyAgentProtocolDecoder().decode(PickySessionProjectionTransaction.self, from: Data(json.utf8))
        }
        let active = try patch(revision: 2, summary: #""tracking":"ready","activeRootCount":1,"pendingCompletionCount":0,"uncertainExecutionCount":0,"attentionCount":0,"workRevision":5,"canReleaseRuntime":false"#)
        child.emit(.protocolEvent(asyncControlEnvelope(.sessionProjectionTransaction(active))))
        try await waitUntil { viewModel.archivedSessions.first?.asyncWorkSummary?.workRevision == 5 }
        #expect(!child.sentCommands.contains { $0.command?.type == .prepareRuntimeRelease })
        let unknown = try patch(revision: 3, summary: #""tracking":"reconciling","activeRootCount":0,"pendingCompletionCount":0,"uncertainExecutionCount":1,"attentionCount":0,"workRevision":6,"canReleaseRuntime":false"#)
        child.emit(.protocolEvent(asyncControlEnvelope(.sessionProjectionTransaction(unknown))))
        try await waitUntil { viewModel.archivedSessions.first?.asyncWorkSummary?.workRevision == 6 }
        #expect(!child.sentCommands.contains { $0.command?.type == .prepareRuntimeRelease })

        let empty = try patch(revision: 4, summary: #""tracking":"ready","activeRootCount":0,"pendingCompletionCount":0,"uncertainExecutionCount":0,"attentionCount":0,"workRevision":7,"canReleaseRuntime":true"#)
        child.emit(.protocolEvent(asyncControlEnvelope(.sessionProjectionTransaction(empty))))
        try await waitUntil { child.sentCommands.contains { $0.command?.type == .prepareRuntimeRelease } }
        let prepare = try #require(child.sentCommands.last { $0.command?.type == .prepareRuntimeRelease }?.command)
        #expect(prepare.childGeneration != nil)
        #expect(runner.terminationCount == 0)
        child.emit(.protocolEvent(makeAckEnvelope(commandId: prepare.requestId)))
        child.emit(.protocolEvent(asyncControlEnvelope(.asyncTaskCommandResult(asyncControlResult(prepare, outcome: .accepted)))))
        let control = try #require(router.asyncTaskControl)
        _ = try await control.asyncControlContext(sessionID: "tracked")
        #expect(runner.terminationCount == 0)
        var result = asyncControlResult(prepare)
        result.controlGeneration += 1
        approval = .init(operationId: result.operationId, releaseToken: "token", sessionId: "tracked",
            daemonInstanceId: "daemon", runtimeInstanceId: "runtime", childGeneration: try #require(prepare.childGeneration),
            archiveIntentId: "archive", workRevision: result.workRevision, controlGeneration: result.controlGeneration)
        result.releaseApproval = approval
        child.emit(.protocolEvent(asyncControlEnvelope(.asyncTaskCommandResult(result))))
        try await waitUntil { child.sentCommands.contains { $0.type == .commitRuntimeRelease } }
        #expect(runner.terminationCount == 0)
        child.emit(.protocolEvent(makeAckEnvelope(commandId: try #require(child.sentCommands.last { $0.type == .commitRuntimeRelease }).id)))
        try await waitUntil { runner.terminationCount == 1 }
        #expect(pool.endpoint(for: "tracked") == nil)
        #expect(viewModel.archivedSessions.map(\.id) == ["tracked"])
    }
}

extension PickyAgentClientRouterTests {
    @Test func trackedArchivedStopPreservesMembershipAndWaitsForOwnerProjection() async throws {
        let primary = StubAgentClient(id: "primary")
        let pool = PickyAgentDaemonPool(configuration: .init(token: "t", appSupportRoot: FileManager.default.temporaryDirectory))
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool,
            supportsSessionProjectionV2: true)
        let storage = PickyRegistrySessionProjectionStorage()
        let viewModel = PickySessionListViewModel(client: router, notificationCenter: PickyNoopNotificationCenter(),
            archiveStore: RouterArchiveStore(), sessionProjectionStorage: storage)
        router.pickleSessionSummariesProvider = { storage.sessionSummariesForCLI() }
        viewModel.onSessionProjectionStorageChanged = { router.sessionProjectionStorageDidChange() }
        defer { viewModel.stop(); router.disconnect() }
        primary.onSendInject = { envelope in
            if envelope.type == .getAsyncControlContext {
                primary.emit(.protocolEvent(asyncControlEnvelope(.asyncControlContext(asyncControlContext(requestID: envelope.id)))))
            }
        }
        viewModel.start()
        try await waitUntil {
            primary.sentCommands.contains {
                $0.type == .registerAppCapabilities && $0.capabilities?.contains("sessionProjectionV2") == true
            }
        }
        var session = trackedSession(archived: true)
        session.status = .running
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        let projection = try JSONSerialization.jsonObject(with: encoder.encode(session))
        let snapshotData = try JSONSerialization.data(withJSONObject: ["sessionId": "tracked", "epoch": "epoch",
            "revision": 1, "complete": true, "omittedFields": [String](), "projection": projection])
        let snapshot = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickySessionProjectionSnapshot.self, from: snapshotData)
        primary.emit(.protocolEvent(asyncControlEnvelope(.sessionProjectionSnapshot(snapshot))))
        try await waitUntil { viewModel.archivedSessions.first?.status == .running }
        let stopping = Task { try await viewModel.stopArchivedAsyncWork(sessionID: "tracked") }
        try await waitUntil { primary.sentCommands.contains { $0.type == .abort } }
        let abort = try #require(primary.sentCommands.last { $0.type == .abort })
        primary.emit(.protocolEvent(makeAckEnvelope(commandId: abort.id)))
        #expect(viewModel.archivedSessions.first?.status == .running)
        #expect(viewModel.sessions.isEmpty)
        await #expect(throws: PickySessionListViewModelError.archivedSession) {
            try await viewModel.followUp(text: "do not send", sessionID: "tracked")
        }
        let transactionData = Data(#"{"sessionId":"tracked","epoch":"epoch","baseRevision":1,"revision":2,"mutations":[{"type":"metaPatch","patch":{"status":"cancelled"}}]}"#.utf8)
        let transaction = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickySessionProjectionTransaction.self, from: transactionData)
        primary.emit(.protocolEvent(asyncControlEnvelope(.sessionProjectionTransaction(transaction))))
        let result = asyncControlResult(try asyncControlContext(requestID: "context").command(.cancelAsyncTask, requestId: abort.id))
        primary.emit(.protocolEvent(asyncControlEnvelope(.asyncTaskCommandResult(result))))
        try await stopping.value
        try await waitUntil { viewModel.archivedSessions.first?.status == .cancelled }
        #expect(viewModel.sessions.isEmpty)
        #expect(!primary.sentCommands.contains { $0.type == .followUp })
    }
}

extension PickyAgentClientRouterTests {
    @Test func taskDetailAndRootCancellationRouteUnchangedOwnerToChild() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-async-owner-\(UUID().uuidString)")
        try makeStubAgentdPackage(at: root)
        defer { try? FileManager.default.removeItem(at: root) }
        let primary = StubAgentClient(id: "primary")
        let launchers = StubChildDaemonSpawner()
        let pool = PickyAgentDaemonPool(configuration: .init(token: "t", appSupportRoot: root), factory: launchers)
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        defer { router.disconnect(); pool.terminateAllChildren() }
        // Owner replies arrive through the router's event loop, which `connect` starts.
        await router.connect()
        let spawning = Task { try await router.spawnChildClient(sessionId: "tracked", cwd: root.path) }
        _ = try await launchers.waitForRunner(sessionId: "tracked")
        launchers.emitReady(for: "tracked")
        let child = try #require(try await spawning.value as? StubAgentClient)
        let owner = PickyAsyncTaskOwner(sessionId: "tracked", piSessionId: "pi-session", runtimeInstanceId: "runtime",
            providerId: "subagent", providerInstanceId: "provider")
        let task = PickyAsyncTask(sessionId: "tracked", piSessionId: owner.piSessionId,
            runtimeInstanceId: owner.runtimeInstanceId, providerId: owner.providerId,
            providerInstanceId: owner.providerInstanceId, taskId: "root-task", rootTaskId: "root-task",
            kind: "subagent", title: "Review", execution: .running, presence: .active,
            registration: .spawned, providerRevision: 1, controlGeneration: 1,
            createdAt: Date(timeIntervalSince1970: 1), updatedAt: Date(timeIntervalSince1970: 1))
        child.onSendInject = { envelope in
            if envelope.type == .getAsyncControlContext {
                child.emit(.protocolEvent(asyncControlEnvelope(.asyncControlContext(
                    asyncControlContext(requestID: envelope.id)))))
            } else if let command = envelope.command {
                var result = asyncControlResult(command)
                if command.type == .asyncTaskDetail { result.detail = .init(tasks: [task], tickets: []) }
                child.emit(.protocolEvent(asyncControlEnvelope(.asyncTaskCommandResult(result))))
            }
        }
        let control = try #require(router.asyncTaskControl)
        for kind in [PickyAsyncTaskCommand.Kind.asyncTaskDetail, .cancelAsyncTask] {
            var command = try asyncControlContext(requestID: "context").command(kind)
            command.owner = owner
            command.taskId = "root-task"
            command.limit = kind == .asyncTaskDetail ? 100 : nil
            #expect(try await control.executeAsyncControl(command).outcome == .settled)
            #expect(child.sentCommands.last { $0.type == .asyncTaskCommand }?.command == command)
        }
        let storage = PickyRegistrySessionProjectionStorage()
        let viewModel = PickySessionListViewModel(client: router, notificationCenter: PickyNoopNotificationCenter(),
            archiveStore: RouterArchiveStore(), sessionProjectionStorage: storage)
        viewModel.apply(.protocolEvent(trackedSessionEvent()))
        storage.registry.sessionStore(sessionID: "tracked").asyncTaskStore.replaceDetail(
            .init(tasks: [task], tickets: []))
        try await viewModel.cancelAsyncTask(owner: owner, taskID: "root-task")
        let fetched = try await viewModel.loadAsyncTaskDetail(owner: owner, taskID: "root-task")
        #expect(fetched.tasks.map(\.taskId) == ["root-task"])
        #expect(child.sentCommands.filter { $0.type == .asyncTaskCommand }
            .suffix(2).compactMap(\.command).map(\.owner) == [owner, owner])
    }
}

extension PickyAgentClientRouterTests {
    @Test(arguments: [false, true], ["quiescent", "outstanding", "unknown", "incomplete", "stale"])
    func implicitTrackedArchiveUsesOwnerDecisionAndConfirmedMembership(cli: Bool, scenario: String) async throws {
        let primary = StubAgentClient(id: "primary")
        let pool = PickyAgentDaemonPool(configuration: .init(
            token: "t", appSupportRoot: FileManager.default.temporaryDirectory))
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool,
            supportsSessionProjectionV2: true)
        let storage = PickyRegistrySessionProjectionStorage()
        let viewModel = PickySessionListViewModel(client: router, notificationCenter: PickyNoopNotificationCenter(),
            archiveStore: RouterArchiveStore(), archiveCommitDelayNanoseconds: 60_000_000_000,
            sessionProjectionStorage: storage)
        router.pickleSessionSummariesProvider = { storage.sessionSummariesForCLI() }
        viewModel.onSessionProjectionStorageChanged = { router.sessionProjectionStorageDidChange() }
        let snapshots = try [false, true].enumerated().map { revision, archived in
            let session = trackedSession(archived: archived)
            let encoder = JSONEncoder()
            encoder.dateEncodingStrategy = .iso8601
            let projection = try JSONSerialization.jsonObject(with: encoder.encode(session))
            let data = try JSONSerialization.data(withJSONObject: ["sessionId": "tracked", "epoch": "epoch",
                "revision": revision + 1, "complete": true, "omittedFields": [String](), "projection": projection])
            return try JSONDecoder.pickyAgentProtocolDecoder().decode(PickySessionProjectionSnapshot.self, from: data)
        }
        primary.onSendInject = { envelope in
            if envelope.type == .getAsyncControlContext {
                var context = asyncControlContext(requestID: envelope.id, ready: scenario != "incomplete")
                context.requiresArchiveChoice = scenario == "unknown" ? nil : scenario == "outstanding"
                primary.emit(.protocolEvent(asyncControlEnvelope(.asyncControlContext(context))))
            } else if let command = envelope.command, command.type == .prepareSessionArchive {
                primary.emit(.protocolEvent(asyncControlEnvelope(.asyncTaskCommandResult(
                    asyncControlResult(command, outcome: scenario == "stale" ? .stale : .settled)))))
            }
        }
        viewModel.start()
        defer { viewModel.stop() }
        try await waitUntil {
            primary.sentCommands.contains {
                $0.type == .registerAppCapabilities && $0.capabilities?.contains("sessionProjectionV2") == true
            }
        }
        primary.emit(.protocolEvent(asyncControlEnvelope(.sessionProjectionSnapshot(snapshots[0]))))
        try await waitUntil { viewModel.sessions.contains { $0.id == "tracked" } }
        if cli {
            primary.emit(.protocolEvent(try makePickleBridgeRequestEvent(
                operation: "setArchived", sessionId: "tracked", archived: true)))
        } else {
            let commands: any PickySessionCommands = viewModel
            commands.archive(sessionID: "tracked")
        }
        if scenario == "quiescent" {
            try await waitUntil { primary.sentCommands.contains { $0.command?.type == .executeSessionArchive } }
            let prepare = try #require(primary.sentCommands.first {
                $0.command?.type == .prepareSessionArchive
            }?.command)
            let execute = try #require(primary.sentCommands.first {
                $0.command?.type == .executeSessionArchive
            }?.command)
            #expect(prepare.workRevision == 4)
            #expect(execute.workRevision == 5)
            #expect(execute.mode == .continue)
            #expect(prepare.requireQuiescence == true)
            #expect(execute.requireQuiescence == true)
            #expect(viewModel.sessions.map(\.id) == ["tracked"])
            #expect(viewModel.archivedSessions.isEmpty)
            #expect(!primary.sentCommands.contains { $0.type == .completePickleBridgeRequest })
            primary.emit(.protocolEvent(asyncControlEnvelope(.sessionProjectionSnapshot(snapshots[1]))))
            primary.emit(.protocolEvent(asyncControlEnvelope(.asyncTaskCommandResult(asyncControlResult(execute)))))
            try await waitUntil { viewModel.archivedSessions.map(\.id) == ["tracked"] }
            if cli {
                try await waitUntil { primary.sentCommands.contains { $0.type == .completePickleBridgeRequest } }
                #expect(primary.sentCommands.last { $0.type == .completePickleBridgeRequest }?.delivered == true)
            } else { try await waitUntil { viewModel.archiveCoordinator.states["tracked"] == nil } }
            #expect(viewModel.sessions.isEmpty)
        } else {
            if cli {
                try await waitUntil { primary.sentCommands.contains { $0.type == .completePickleBridgeRequest } }
                #expect(primary.sentCommands.last { $0.type == .completePickleBridgeRequest }?.errorMessage != nil)
            } else {
                try await waitUntil {
                    guard let state = viewModel.archiveCoordinator.states["tracked"] else { return false }
                    return state != .pending
                }
                if scenario == "unknown" || scenario == "outstanding" {
                    #expect(viewModel.archiveCoordinator.states["tracked"] == .choosingMode)
                }
            }
            #expect(viewModel.sessions.map(\.id) == ["tracked"])
            #expect(viewModel.archivedSessions.isEmpty)
            #expect(!primary.sentCommands.contains { $0.command?.type == .executeSessionArchive })
            if scenario != "stale" { #expect(!primary.sentCommands.contains { $0.type == .asyncTaskCommand }) }
        }
        #expect(primary.sentCommands.filter { $0.type == .getAsyncControlContext }.count == (cli && scenario == "quiescent" ? 2 : 1))
    }

    @Test(arguments: [false, true])
    func implicitArchiveLostReplyRetainsOriginalDecisionAndPayload(loseExecute: Bool) async throws {
        let primary = StubAgentClient(id: "primary")
        let pool = PickyAgentDaemonPool(configuration: .init(
            token: "t", appSupportRoot: FileManager.default.temporaryDirectory))
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        defer { router.disconnect() }
        router.asyncControlTransport.timeoutNanoseconds = 1_000_000
        primary.onSendInject = { envelope in
            if envelope.type == .getAsyncControlContext {
                var context = asyncControlContext(requestID: envelope.id)
                context.requiresArchiveChoice = false
                primary.emit(.protocolEvent(asyncControlEnvelope(.asyncControlContext(context))))
            } else if loseExecute, let command = envelope.command, command.type == .prepareSessionArchive {
                primary.emit(.protocolEvent(asyncControlEnvelope(.asyncTaskCommandResult(asyncControlResult(command)))))
            }
        }
        await router.connect()
        let control = try #require(router.asyncTaskControl)
        do {
            try await control.archiveAsyncSession(sessionID: "tracked", mode: nil)
            Issue.record("Lost owner reply must remain pending")
        } catch {
            guard case .pending = error as? PickyAsyncControlError else { throw error }
        }
        let original = try #require(primary.sentCommands.last { $0.type == .asyncTaskCommand })
        router.asyncControlTransport.timeoutNanoseconds = 1_000_000_000
        primary.onSendInject = { envelope in
            if envelope.type == .getAsyncControlContext {
                var context = asyncControlContext(requestID: envelope.id)
                context.requiresArchiveChoice = true
                primary.emit(.protocolEvent(asyncControlEnvelope(.asyncControlContext(context))))
            } else if let command = envelope.command {
                primary.emit(.protocolEvent(asyncControlEnvelope(.asyncTaskCommandResult(asyncControlResult(command)))))
            }
        }
        try await control.archiveAsyncSession(sessionID: "tracked", mode: .continue)
        #expect(original.command?.requireQuiescence == true)
        #expect(primary.sentCommands.last { $0.command?.type == .executeSessionArchive }?.command?.requireQuiescence == true)
        #expect(primary.sentCommands.filter { $0.id == original.id } == [original, original])
        #expect(primary.sentCommands.filter { $0.type == .getAsyncControlContext }.count == 1)
        #expect(primary.sentCommands.last { $0.command?.type == .executeSessionArchive }?.command?.mode == .continue)
    }
}

extension PickyAgentClientRouterTests {
    @Test(arguments: [false, true], [false, true])
    func archiveBridgeWaitsForV2Membership(archived: Bool, resultFirst: Bool) async throws {
        let primary = StubAgentClient(id: "primary")
        let pool = PickyAgentDaemonPool(configuration: .init(token: "t", appSupportRoot: FileManager.default.temporaryDirectory))
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool,
            supportsSessionProjectionV2: true)
        let storage = PickyRegistrySessionProjectionStorage()
        let viewModel = PickySessionListViewModel(client: router, notificationCenter: PickyNoopNotificationCenter(),
            archiveStore: RouterArchiveStore(), archiveCommitDelayNanoseconds: 60_000_000_000,
            sessionProjectionStorage: storage)
        router.pickleSessionSummariesProvider = { storage.sessionSummariesForCLI() }
        viewModel.onSessionProjectionStorageChanged = { router.sessionProjectionStorageDidChange() }
        defer { viewModel.stop(); router.disconnect() }
        let snapshots = try [!archived, archived].enumerated().map { revision, membership in
            let session = trackedSession(archived: membership)
            let encoder = JSONEncoder()
            encoder.dateEncodingStrategy = .iso8601
            let projection = try JSONSerialization.jsonObject(with: encoder.encode(session))
            let data = try JSONSerialization.data(withJSONObject: ["sessionId": "tracked", "epoch": "epoch",
                "revision": revision + 1, "complete": true, "omittedFields": [String](), "projection": projection])
            return try JSONDecoder.pickyAgentProtocolDecoder().decode(PickySessionProjectionSnapshot.self, from: data)
        }
        let transactionData = try JSONSerialization.data(withJSONObject: ["sessionId": "tracked", "epoch": "epoch",
            "baseRevision": 1, "revision": 2, "mutations": [["type": "metaPatch", "patch": ["archived": archived]]]])
        let transaction = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickySessionProjectionTransaction.self, from: transactionData)
        primary.onSendInject = { envelope in
            if envelope.type == .getAsyncControlContext {
                var context = asyncControlContext(requestID: envelope.id)
                context.requiresArchiveChoice = false
                primary.emit(.protocolEvent(asyncControlEnvelope(.asyncControlContext(context))))
            } else if let command = envelope.command, command.type == .prepareSessionArchive {
                primary.emit(.protocolEvent(asyncControlEnvelope(.asyncTaskCommandResult(asyncControlResult(command)))))
            }
        }
        viewModel.start()
        try await waitUntil { primary.sentCommands.contains { $0.type == .registerAppCapabilities } }
        primary.emit(.protocolEvent(asyncControlEnvelope(.sessionProjectionSnapshot(snapshots[0]))))
        try await waitUntil { (viewModel.sessions + viewModel.archivedSessions).contains { $0.id == "tracked" } }
        primary.emit(.protocolEvent(try makePickleBridgeRequestEvent(
            operation: "setArchived", sessionId: "tracked", archived: archived)))
        try await waitUntil {
            primary.sentCommands.contains { archived ? $0.command?.type == .executeSessionArchive : $0.type == .setSessionArchived }
        }
        let operation = try #require(primary.sentCommands.last {
            archived ? $0.command?.type == .executeSessionArchive : $0.type == .setSessionArchived
        })
        if !resultFirst { primary.emit(.protocolEvent(asyncControlEnvelope(.sessionProjectionTransaction(transaction)))) }
        if let command = operation.command {
            primary.emit(.protocolEvent(asyncControlEnvelope(.asyncTaskCommandResult(asyncControlResult(command)))))
        } else { primary.emit(.protocolEvent(makeAckEnvelope(commandId: operation.id))) }
        if resultFirst {
            // A real external context round trip lets the owner result travel through
            // the router while the source deliberately withholds its projection.
            _ = try await router.asyncTaskControl?.asyncControlContext(sessionID: "tracked")
            primary.emit(.protocolEvent(asyncControlEnvelope(.sessionProjectionTransaction(transaction))))
        }
        try await waitUntil { primary.sentCommands.contains { $0.type == .completePickleBridgeRequest } }
        let response = try #require(primary.sentCommands.last { $0.type == .completePickleBridgeRequest })
        #expect(response.errorMessage == nil)
        #expect(response.delivered == true)
        #expect(response.session?.archived == archived)
        try await waitUntil { storage.sessionSummariesForCLI().first?.archived == archived }
        #expect(viewModel.archivedSessions.map(\.id) == (archived ? ["tracked"] : []))
        #expect(viewModel.sessions.map(\.id) == (archived ? [] : ["tracked"]))
    }

    @Test(arguments: [false, true])
    func stopRetryTargetsReplacementOwner(replaceClient: Bool) async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-stop-owner-\(UUID().uuidString)")
        try makeStubAgentdPackage(at: root)
        let primary = StubAgentClient(id: "primary")
        let factory = StubChildDaemonSpawner()
        let pool = PickyAgentDaemonPool(configuration: .init(token: "t", appSupportRoot: root,
            environment: ["PICKY_AGENTD_ROOT": root.path, "PATH": "/usr/bin"], bundleResourceURL: nil), factory: factory)
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        defer { router.disconnect() }
        await router.connect()
        let control = try #require(router.asyncTaskControl)
        primary.onSendInject = { envelope in
            if envelope.type == .getAsyncControlContext {
                primary.emit(.protocolEvent(asyncControlEnvelope(.asyncControlContext(asyncControlContext(requestID: envelope.id)))))
            }
        }
        router.asyncControlTransport.timeoutNanoseconds = 20_000_000
        do {
            _ = try await control.stopAsyncWork(sessionID: "tracked")
            Issue.record("The lost stop reply must remain unknown")
        } catch {
            guard case .pending = error as? PickyAsyncControlError else { throw error }
        }
        let old = try #require(primary.sentCommands.last { $0.type == .abort })
        let oldResult = asyncControlResult(try asyncControlContext(requestID: "old").command(.cancelAsyncTask, requestId: old.id))
        primary.emit(.protocolEvent(asyncControlEnvelope(.asyncTaskCommandResult(oldResult))))
        let current: StubAgentClient
        if replaceClient {
            async let spawning = router.spawnChildClient(sessionId: "tracked", cwd: "/tmp/ws")
            _ = try await factory.waitForRunner(sessionId: "tracked")
            factory.emitReady(for: "tracked")
            current = try #require(try await spawning as? StubAgentClient)
        } else { current = primary }
        current.onSendInject = { envelope in
            var context = asyncControlContext(requestID: envelope.id)
            context.runtimeInstanceId = "replacement-runtime"
            if envelope.type == .getAsyncControlContext {
                current.emit(.protocolEvent(asyncControlEnvelope(.asyncControlContext(context))))
            } else if envelope.type == .abort {
                let command = try? context.command(.cancelAsyncTask, requestId: envelope.id)
                if let command { current.emit(.protocolEvent(asyncControlEnvelope(.asyncTaskCommandResult(asyncControlResult(command))))) }
            }
        }
        router.asyncControlTransport.timeoutNanoseconds = 1_000_000_000
        let result = try await control.stopAsyncWork(sessionID: "tracked")
        #expect(result.outcome == .settled)
        #expect(result.runtimeInstanceId == "replacement-runtime")
        #expect(result.requestId != old.id)
        #expect(current.sentCommands.last { $0.type == .abort }?.id == result.requestId)
        let historical = try await router.asyncControlTransport.request(old, source: primary,
            expectedOwner: asyncControlContext(requestID: try #require(primary.sentCommands.first { $0.type == .getAsyncControlContext }?.id))) {
                Issue.record("A retained late result must not dispatch old work again")
            }
        #expect(historical == .result(oldResult))
    }

    @Test(arguments: [false, true])
    func stopRetryKeepsSameOwnerIdentity(lateReply: Bool) async throws {
        let primary = StubAgentClient(id: "primary")
        let pool = PickyAgentDaemonPool(configuration: .init(token: "t", appSupportRoot: FileManager.default.temporaryDirectory))
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool)
        defer { router.disconnect() }
        var contextRevision = 4
        primary.onSendInject = { envelope in
            if envelope.type == .getAsyncControlContext {
                var context = asyncControlContext(requestID: envelope.id)
                context.workRevision = contextRevision
                primary.emit(.protocolEvent(asyncControlEnvelope(.asyncControlContext(context))))
            }
        }
        await router.connect()
        let control = try #require(router.asyncTaskControl)
        router.asyncControlTransport.timeoutNanoseconds = 20_000_000
        do {
            _ = try await control.stopAsyncWork(sessionID: "tracked")
            Issue.record("An ACK does not settle tracked stop")
        } catch { guard case .pending = error as? PickyAsyncControlError else { throw error } }
        let original = try #require(primary.sentCommands.last { $0.type == .abort })
        let settled = asyncControlResult(try asyncControlContext(requestID: "context").command(.cancelAsyncTask, requestId: original.id))
        contextRevision = 8
        if lateReply { primary.emit(.protocolEvent(asyncControlEnvelope(.asyncTaskCommandResult(settled)))) }
        let contextHook = primary.onSendInject
        primary.onSendInject = { envelope in
            contextHook?(envelope)
            if envelope.type == .abort {
                primary.emit(.protocolEvent(makeAckEnvelope(commandId: envelope.id)))
                primary.emit(.protocolEvent(asyncControlEnvelope(.asyncTaskCommandResult(settled))))
            }
        }
        router.asyncControlTransport.timeoutNanoseconds = 1_000_000_000
        #expect(try await control.stopAsyncWork(sessionID: "tracked") == settled)
        let aborts = primary.sentCommands.filter { $0.type == .abort }
        #expect(aborts == (lateReply ? [original] : [original, original]))
    }
}

extension PickyAgentClientRouterTests {
    @Test(arguments: [false, true])
    func archiveBridgeReportsProjectionTimeoutOrOwnerChange(ownerChanged: Bool) async throws {
        let primary = StubAgentClient(id: "primary")
        let pool = PickyAgentDaemonPool(configuration: .init(token: "t", appSupportRoot: FileManager.default.temporaryDirectory))
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool,
            supportsSessionProjectionV2: true)
        let storage = PickyRegistrySessionProjectionStorage()
        let viewModel = PickySessionListViewModel(client: router, notificationCenter: PickyNoopNotificationCenter(),
            archiveStore: RouterArchiveStore(), archiveCommitDelayNanoseconds: 60_000_000_000,
            sessionProjectionStorage: storage)
        router.pickleSessionSummariesProvider = { storage.sessionSummariesForCLI() }
        viewModel.onSessionProjectionStorageChanged = { router.sessionProjectionStorageDidChange() }
        defer { viewModel.stop(); router.disconnect() }
        var runtimeID = "runtime"
        primary.onSendInject = { envelope in
            if envelope.type == .getAsyncControlContext {
                var context = asyncControlContext(requestID: envelope.id)
                context.requiresArchiveChoice = false
                context.runtimeInstanceId = runtimeID
                primary.emit(.protocolEvent(asyncControlEnvelope(.asyncControlContext(context))))
            } else if let command = envelope.command, command.type == .prepareSessionArchive {
                primary.emit(.protocolEvent(asyncControlEnvelope(.asyncTaskCommandResult(asyncControlResult(command)))))
            }
        }
        viewModel.start()
        try await waitUntil { primary.sentCommands.contains { $0.type == .registerAppCapabilities } }
        let session = trackedSession()
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        let projection = try JSONSerialization.jsonObject(with: encoder.encode(session))
        let data = try JSONSerialization.data(withJSONObject: ["sessionId": "tracked", "epoch": "epoch",
            "revision": 1, "complete": true, "omittedFields": [String](), "projection": projection])
        let snapshot = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickySessionProjectionSnapshot.self, from: data)
        primary.emit(.protocolEvent(asyncControlEnvelope(.sessionProjectionSnapshot(snapshot))))
        try await waitUntil { viewModel.sessions.map(\.id) == ["tracked"] }
        router.asyncControlTransport.timeoutNanoseconds = 50_000_000
        primary.emit(.protocolEvent(try makePickleBridgeRequestEvent(
            operation: "setArchived", sessionId: "tracked", archived: true)))
        try await waitUntil { primary.sentCommands.contains { $0.command?.type == .executeSessionArchive } }
        let execute = try #require(primary.sentCommands.last { $0.command?.type == .executeSessionArchive }?.command)
        primary.emit(.protocolEvent(asyncControlEnvelope(.asyncTaskCommandResult(asyncControlResult(execute)))))
        if ownerChanged {
            runtimeID = "replacement-runtime"
            let transactionData = Data(#"{"sessionId":"tracked","epoch":"epoch","baseRevision":1,"revision":2,"mutations":[{"type":"metaPatch","patch":{"archived":true}}]}"#.utf8)
            let transaction = try JSONDecoder.pickyAgentProtocolDecoder().decode(
                PickySessionProjectionTransaction.self, from: transactionData)
            primary.emit(.protocolEvent(asyncControlEnvelope(.sessionProjectionTransaction(transaction))))
        }
        try await waitUntil { primary.sentCommands.contains { $0.type == .completePickleBridgeRequest } }
        let response = try #require(primary.sentCommands.last { $0.type == .completePickleBridgeRequest })
        #expect(response.errorMessage == (ownerChanged ? "archive_projection_owner_changed"
            : "async_control_pending requestId=\(execute.requestId)"))
        #expect(response.delivered != true)
        #expect(response.session == nil)
        #expect(storage.sessionSummariesForCLI().first?.archived == ownerChanged)
        #expect(viewModel.archivedSessions.map(\.id) == (ownerChanged ? ["tracked"] : []))
        #expect(viewModel.sessions.map(\.id) == (ownerChanged ? [] : ["tracked"]))
    }

    /// A tracked archive with no runtime (released at archive time, or not resumed since a relaunch) gets
    /// a fresh one when it is restored: unarchive resumes a released owner, and the next context request
    /// reattaches a detached one. The CLI must report that restore as done, and still report a runtime that
    /// changes after it.
    @Test(arguments: [false, true])
    func restoreBridgeAcceptsTheFreshRuntimeTheRestoreAttaches(replacedAfterRestore: Bool) async throws {
        let primary = StubAgentClient(id: "primary")
        let pool = PickyAgentDaemonPool(configuration: .init(token: "t", appSupportRoot: FileManager.default.temporaryDirectory))
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool,
            supportsSessionProjectionV2: true)
        let storage = PickyRegistrySessionProjectionStorage()
        let viewModel = PickySessionListViewModel(client: router, notificationCenter: PickyNoopNotificationCenter(),
            archiveStore: RouterArchiveStore(), archiveCommitDelayNanoseconds: 60_000_000_000,
            sessionProjectionStorage: storage)
        router.pickleSessionSummariesProvider = { storage.sessionSummariesForCLI() }
        viewModel.onSessionProjectionStorageChanged = { router.sessionProjectionStorageDidChange() }
        defer { viewModel.stop(); router.disconnect() }
        let unarchived = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickySessionProjectionTransaction.self,
            from: Data(#"{"sessionId":"tracked","epoch":"epoch","baseRevision":1,"revision":2,"mutations":[{"type":"metaPatch","patch":{"archived":false}}]}"#.utf8))
        var restored = false
        var contextsAfterRestore = 0
        primary.onSendInject = { envelope in
            if envelope.type == .getAsyncControlContext {
                var context = asyncControlContext(requestID: envelope.id)
                context.requiresArchiveChoice = false
                context.runtimeInstanceId = nil
                if restored {
                    contextsAfterRestore += 1
                    context.runtimeInstanceId = replacedAfterRestore && contextsAfterRestore > 1 ? "replacement-runtime" : "fresh-runtime"
                }
                primary.emit(.protocolEvent(asyncControlEnvelope(.asyncControlContext(context))))
            } else if envelope.type == .setSessionArchived, envelope.archived == false {
                restored = true
                primary.emit(.protocolEvent(makeAckEnvelope(commandId: envelope.id)))
                primary.emit(.protocolEvent(asyncControlEnvelope(.sessionProjectionTransaction(unarchived))))
            }
        }
        viewModel.start()
        try await waitUntil { primary.sentCommands.contains { $0.type == .registerAppCapabilities } }
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        let projection = try JSONSerialization.jsonObject(with: encoder.encode(trackedSession(archived: true)))
        let data = try JSONSerialization.data(withJSONObject: ["sessionId": "tracked", "epoch": "epoch",
            "revision": 1, "complete": true, "omittedFields": [String](), "projection": projection])
        let snapshot = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickySessionProjectionSnapshot.self, from: data)
        primary.emit(.protocolEvent(asyncControlEnvelope(.sessionProjectionSnapshot(snapshot))))
        try await waitUntil { storage.sessionSummariesForCLI().first?.archived == true }
        router.asyncControlTransport.timeoutNanoseconds = 1_000_000_000
        primary.emit(.protocolEvent(try makePickleBridgeRequestEvent(
            operation: "setArchived", sessionId: "tracked", archived: false)))
        try await waitUntil { primary.sentCommands.contains { $0.type == .completePickleBridgeRequest } }
        let response = try #require(primary.sentCommands.last { $0.type == .completePickleBridgeRequest })
        #expect(response.errorMessage == (replacedAfterRestore ? "archive_projection_owner_changed" : nil))
        #expect((response.delivered == true) == !replacedAfterRestore)
        #expect(storage.sessionSummariesForCLI().first?.archived == false)
    }
}

extension PickyAgentClientRouterTests {
    @Test func renameWaitsForActualViewModelProjectionBeforeReportingSuccess() async throws {
        let primary = StubAgentClient(id: "primary")
        let pool = PickyAgentDaemonPool(configuration: .init(token: "t", appSupportRoot: FileManager.default.temporaryDirectory))
        let router = PickyAgentClientRouter(primaryClient: primary, pool: pool, supportsSessionProjectionV2: true)
        let storage = PickyRegistrySessionProjectionStorage()
        let viewModel = PickySessionListViewModel(client: router, notificationCenter: PickyNoopNotificationCenter(), archiveStore: RouterArchiveStore(), sessionProjectionStorage: storage)
        router.pickleSessionSummariesProvider = { viewModel.pickleSessionSummariesForCLI() }
        router.cliSessions.projectedSessionRevisionProvider = { viewModel.projectedSessionRevisionForCLI(sessionID: $0) }
        viewModel.onSessionProjectionStorageChanged = { router.sessionProjectionStorageDidChange() }
        defer { viewModel.stop(); router.disconnect() }
        viewModel.start()
        try await waitUntil { primary.sentCommands.contains { $0.type == .registerAppCapabilities } }
        let before = makeProjectedSession(id: "rename-v2", title: "Before", status: .waiting_for_input)
        primary.emit(.protocolEvent(makeSessionProjectionSnapshotEvent(before)))
        try await waitUntil { viewModel.sessions.first?.title == "Before" }
        let pending = Task { try await viewModel.renameSession(sessionID: before.id, title: "After") }
        try await waitUntil { primary.sentCommands.contains { $0.type == .renameSession } }
        let command = try #require(primary.sentCommands.last { $0.type == .renameSession })
        let committed = makeProjectedSession(id: before.id, title: "After", status: .waiting_for_input, titleOrigin: "user")
        primary.emit(.protocolEvent(makePickleSessionUpdatedEnvelope(commandId: command.id, session: committed, revision: 2)))
        primary.emit(.protocolEvent(makeAckEnvelope(commandId: command.id)))
        #expect(viewModel.sessions.first?.title == "Before")
        let data = Data(#"{"sessionId":"rename-v2","epoch":"router-epoch","baseRevision":1,"revision":2,"mutations":[{"type":"metaPatch","patch":{"title":"After","titleOrigin":"user"}}]}"#.utf8)
        let transaction = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickySessionProjectionTransaction.self, from: data)
        primary.emit(.protocolEvent(asyncControlEnvelope(.sessionProjectionTransaction(transaction))))
        try await pending.value
        #expect(viewModel.sessions.first?.title == "After")
        #expect(viewModel.sessions.first?.status == .waiting_for_input)
        #expect(viewModel.projectedSessionRevisionForCLI(sessionID: before.id) == 2)
        #expect(viewModel.pickleSessionSummariesForCLI().first?.titleOrigin == "user")
        #expect(!primary.sentCommands.contains { $0.type == .followUp || $0.type == .steer })
    }
}

extension PickyAgentClientRouterTests {
    /// With one connection the client no longer tells owners apart, so an owner change under an
    /// operation is the pool's child generation and liveness moving: the stop must fail instead of
    /// settling against a different owner than the one whose context it read.
    @Test func stopAsyncWorkFailsWhenTheChildLeavesWhileItsContextIsInFlight() async throws {
        let setup = try await setUpRouterWithChildren(sessionIds: ["tracked"])
        defer { setup.router.disconnect(); setup.pool.terminateAllChildren() }
        let host = setup.primary
        host.onSendInject = { envelope in
            guard envelope.type == .getAsyncControlContext else { return }
            setup.reportChildProcessExit(sessionId: "tracked", exitCode: 9)
            host.emit(.protocolEvent(asyncControlEnvelope(.asyncControlContext(asyncControlContext(requestID: envelope.id)))))
        }
        let control = try #require(setup.router.asyncTaskControl)

        await #expect(throws: PickyAsyncControlError.requestConflict) {
            _ = try await control.stopAsyncWork(sessionID: "tracked")
        }
        #expect(!host.sentCommands.contains { $0.type == .abort })
    }

    /// The same operation against an owner that stays put is not disturbed by the check.
    @Test func ownerIdentityStaysEqualUntilTheChildIsSpawnedOrDropped() async throws {
        let setup = try await setUpRouterWithChildren(sessionIds: ["tracked"])
        defer { setup.router.disconnect(); setup.pool.terminateAllChildren() }
        let live = setup.router.ownerIdentity(for: "tracked")
        #expect(setup.router.ownerIdentity(for: "tracked") == live)
        // A session the primary hosts has a different owner than a Pickle with a live child.
        #expect(setup.router.ownerIdentity(for: "primary-hosted") != live)

        setup.router.releaseChild(sessionId: "tracked")
        #expect(setup.router.ownerIdentity(for: "tracked") != live)
    }
}
