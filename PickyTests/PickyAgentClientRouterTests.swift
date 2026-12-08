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

private func makePickleCompletionNoticeEvent(
    sessionId: String,
    completionId: String,
    title: String = "Pickle completion",
    summary: String? = "Finished cleanly"
) throws -> PickyEventEnvelope {
    var fields = "\"sessionId\": \"\(sessionId)\", \"completionId\": \"\(completionId)\", \"title\": \"\(title)\", \"status\": \"completed\""
    if let summary { fields += ", \"summary\": \"\(summary)\"" }
    let json = """
    {
      "id": "event-completion-notice",
      "protocolVersion": "2026-07-23",
      "timestamp": "2026-05-01T00:00:00.000Z",
      "type": "pickleCompletionNotice",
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

@MainActor
private func waitUntil(timeout: TimeInterval = 10, _ predicate: @escaping @MainActor () -> Bool) async throws {
    let deadline = Date().addingTimeInterval(timeout)
    while Date() < deadline {
        if predicate() { return }
        try await Task.sleep(nanoseconds: 5_000_000)
    }
    Issue.record("Timed out waiting for condition")
}

/// Records every event the router fans out, from the moment it is made.
@MainActor
private final class RouterEventLog {
    private(set) var events: [PickyClientEvent] = []
    private var task: Task<Void, Never>?

    init(_ router: PickyAgentClientRouter) {
        let stream = router.events // registers the subscriber now, before any later emit
        task = Task { @MainActor [weak self] in
            for await event in stream { self?.events.append(event) }
        }
    }

    func stop() { task?.cancel() }

    func received(recoverableError message: String) -> Bool {
        events.contains { if case .recoverableError(let received) = $0 { received == message } else { false } }
    }
}

/// The router forwards events one at a time in arrival order, so once `tag` comes out of it
/// every event emitted before it has been handled.
@MainActor
private func drain(_ client: StubAgentClient, _ log: RouterEventLog, tag: String) async throws {
    client.emit(.recoverableError(tag))
    try await waitUntil { log.received(recoverableError: tag) }
}

@Suite(.serialized)
@MainActor
struct PickyAgentClientRouterTests {
    /// One connection, to the Host: it routes by session, so the router has no
    /// per-session client to hand out.
    @Test func everySessionIdReachesTheOneHostClient() {
        let primary = StubAgentClient(id: "host")
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let pool = StubChildDaemonSpawner()
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool)
        #expect((router.client(for: nil) as? StubAgentClient)?.id == "host")
        #expect((router.client(for: "unknown-session") as? StubAgentClient)?.id == "host")
    }

    /// Every request reaches the daemon through the router, so it is where the
    /// Picky badges count them. A guide's automatic next-step request is not a
    /// message the user wrote.
    @Test func countsTheUsersRequestsForThePickyBadgesOnlyAfterTheyAreSent() async throws {
        let suite = "PickyAgentClientRouterTests.activity.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let primary = StubAgentClient(id: "host")
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: StubChildDaemonSpawner())
        let ledger = PickyHubActivityLedger(defaults: defaults)
        router.activityLedger = ledger
        func context(_ source: String, display: String? = nil) -> PickyContextPacket {
            PickyContextPacket(
                id: UUID().uuidString, source: source, capturedAt: Date(), transcript: "hi", selectedText: nil, cwd: nil,
                activeApp: nil, activeWindow: nil, browser: nil, screenshots: [], warnings: [], displayTranscript: display
            )
        }

        _ = try await router.submit(PickyAgentSubmission(transcript: "hi", context: context("voice")))
        _ = try await router.submit(PickyAgentSubmission(transcript: "hi", context: context("text")))
        _ = try await router.submit(PickyAgentSubmission(transcript: "next", context: context("text", display: "Done")))
        try await router.send(PickyCommandEnvelope(type: .followUp, context: context("voice-follow-up"), sessionId: "pickle-1", text: "and this"))
        try await router.send(PickyCommandEnvelope(type: .followUp, context: context("text-follow-up"), sessionId: "pickle-1", text: "typed"))
        primary.sendShouldThrow = URLError(.notConnectedToInternet)
        _ = try? await router.send(PickyCommandEnvelope(type: .followUp, context: context("voice-follow-up"), sessionId: "pickle-1", text: "lost"))

        #expect(ledger.snapshot.total(.mainMessage) == 2)
        #expect(ledger.snapshot.total(.voiceRequest) == 2)
    }

    @Test func connectIsIdempotentForSharedHUDAndCompanionOwners() async throws {
        let primary = StubAgentClient(id: "primary")
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let pool = StubChildDaemonSpawner()
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool)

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
        let pool = StubChildDaemonSpawner()
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool)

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
        let pool = StubChildDaemonSpawner()
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool, supportsSessionProjectionV2: true)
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
        let pool = StubChildDaemonSpawner()
        let router = PickyAgentClientRouter(
            primaryClient: primary,
            childReleaser: pool,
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
        let pool = StubChildDaemonSpawner()
        let router = PickyAgentClientRouter(
            primaryClient: primary,
            childReleaser: pool,
            supportsSessionProjectionV2: true,
            capabilityRegistrationRetryBackoffNanoseconds: 1_000_000
        )
        let log = RouterEventLog(router)
        defer { log.stop() }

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

        // The budget is spent: the fourth rejection reports the failure instead of reconnecting again.
        try await waitUntil { log.received(recoverableError: L10n.t("error.connection.reconnectFailed")) }
        #expect(primary.disconnectCalls == 3)
        #expect(primary.sentCommands.filter { $0.type == .registerAppCapabilities }.count == 4)
    }

    @Test func reRegistersAppCapabilitiesWhenPrimaryReconnects() async throws {
        let primary = StubAgentClient(id: "primary")
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let pool = StubChildDaemonSpawner()
        let router = PickyAgentClientRouter(
            primaryClient: primary,
            childReleaser: pool,
            supportsSessionProjectionV2: true
        )

        await router.connect()
        try await waitUntil { primary.sentCommands.contains { $0.type == .registerAppCapabilities } }
        let registrationsBeforeReconnect = primary.sentCommands.filter { $0.type == .registerAppCapabilities }.count

        primary.emit(.connected)
        try await waitUntil { primary.sentCommands.filter { $0.type == .registerAppCapabilities }.count > registrationsBeforeReconnect }

        let registrations = primary.sentCommands.filter { $0.type == .registerAppCapabilities }
        #expect(registrations.count == registrationsBeforeReconnect + 1)
        #expect(registrations.last?.capabilities == ["externalEntry", "pushToTalkControl", "settingsControl", "debugControl", "deviceControl", "feedback", "appControl", "sessionProjectionV2", "dockLayout", "pickleFolders", "repository", "inbox", "github", "meetings", "meetingWorker", "vault", "vaultValues"])
    }

    /// The review window's git questions go to the Host and come back through the router. The router hands the answers
    /// to the broker and keeps them from every other subscriber: an `error` event for a refused git question must not
    /// read as a failure of the agent turn `CompanionManager` is waiting for.
    @Test func repositoryAnswersEndTheirQueryAndAreNotBroadcast() async throws {
        let primary = StubAgentClient(id: "primary")
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: StubChildDaemonSpawner(), supportsSessionProjectionV2: true)
        var seen: [PickyClientEvent] = []
        let subscriber = Task { @MainActor in
            for await event in router.events { seen.append(event) }
        }
        defer { subscriber.cancel() }
        await router.connect()
        try await waitUntil { primary.sentCommands.contains { $0.type == .registerAppCapabilities } }

        func ask() -> Task<PickyRepositoryRawAnswer, Error> {
            Task { try await router.repositoryQueries.ask(cwd: "/work", query: .probe, timeout: .seconds(30)) }
        }
        func nextQueryID(after count: Int) async throws -> String {
            try await waitUntil { primary.sentCommands.filter { $0.type == .queryRepository }.count == count }
            return try #require(primary.sentCommands.filter { $0.type == .queryRepository }.last?.id)
        }

        let answered = ask()
        let answeredID = try await nextQueryID(after: 1)
        primary.emit(.protocolEvent(PickyEventEnvelope(
            id: "event-1", protocolVersion: pickyAgentProtocolVersion, timestamp: Date(),
            event: .repositoryResult(PickyRepositoryResultEvent(commandId: answeredID, part: 0, final: true, body: "{}", fingerprint: "f"))
        )))
        #expect(try await answered.value.joined() == "{}")

        let refused = ask()
        let refusedID = try await nextQueryID(after: 2)
        primary.emit(.protocolEvent(makeErrorEnvelope(commandId: refusedID, code: "repositoryUnavailable", message: "The repository worker stopped.")))
        let refusal = await refused.result
        guard case .failure(let error) = refusal, error as? PickyRepositoryQueryError == .hostRejected(code: "repositoryUnavailable", message: "The repository worker stopped.") else {
            Issue.record("expected the Host's refusal, got \(refusal)")
            return
        }

        // A refusal that comes after the broker gave up (its time limit, a cancel) is still the broker's, not the main agent's.
        let abandoned = ask()
        let abandonedID = try await nextQueryID(after: 3)
        abandoned.cancel()
        _ = await abandoned.result
        primary.emit(.protocolEvent(makeErrorEnvelope(commandId: abandonedID, code: "repositoryUnavailable", message: "The repository worker stopped.")))

        // The end of a push or pull comes the same way, and a refusal of one is the broker's too.
        let pushed = Task { try await router.repositoryQueries.runRemote(cwd: "/work", action: .push, timeout: .seconds(30)) }
        try await waitUntil { primary.sentCommands.contains { $0.type == .runRepositoryRemote } }
        let pushID = try #require(primary.sentCommands.last { $0.type == .runRepositoryRemote }?.id)
        primary.emit(.protocolEvent(PickyEventEnvelope(
            id: "event-2", protocolVersion: pickyAgentProtocolVersion, timestamp: Date(),
            event: .repositoryRemoteResult(PickyRepositoryRemoteResultEvent(commandId: pushID, exitCode: 0, output: "done"))
        )))
        #expect(try await pushed.value.output == "done")
        primary.emit(.protocolEvent(makeErrorEnvelope(commandId: pushID, code: "repositoryUnavailable", message: "The repository worker stopped.")))

        let stranded = ask()
        _ = try await nextQueryID(after: 4)
        primary.emit(.disconnected)
        guard case .failure(let lost) = await stranded.result, lost as? PickyRepositoryQueryError == .disconnected else {
            Issue.record("a dropped connection should end the waiting query")
            return
        }

        try await waitUntil { seen.contains { if case .disconnected = $0 { true } else { false } } }
        let leaked = seen.filter { event in
            guard case .protocolEvent(let envelope) = event else { return false }
            switch envelope.event {
            case .repositoryResult, .repositoryRemoteResult, .error: return true
            default: return false
            }
        }
        #expect(leaked.isEmpty, "the router kept the Host's repository events to itself")
    }

    /// Starts a v2 router over one stub client and waits for its registration. The returned
    /// closure answers with the registration of the current connection.
    private func makeV2Router() async throws -> (router: PickyAgentClientRouter, host: StubAgentClient, registration: () throws -> PickyCommandEnvelope) {
        let host = StubAgentClient(id: "host")
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let pool = StubChildDaemonSpawner()
        let router = PickyAgentClientRouter(primaryClient: host, childReleaser: pool, supportsSessionProjectionV2: true)
        await router.connect()
        try await waitUntil { host.sentCommands.contains { $0.type == .registerAppCapabilities } }
        return (router, host, { try #require(host.sentCommands.last { $0.type == .registerAppCapabilities }) })
    }

    @Test func acceptsOnlyCurrentCorrelatedBootstrapCompletionOnce() async throws {
        let (router, primary, registration) = try await makeV2Router()
        let log = RouterEventLog(router)
        defer { log.stop() }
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
        try await drain(primary, log, tag: "after-rejected-completions")
        #expect(completions.count == 1)
    }

    /// The Host marks a completion partial when a daemon did not answer in time, so its
    /// list may omit live sessions. Nothing is removed, and the completion still counts once.
    @Test func partialBootstrapCompletionRemovesNothingAndIsNotApplied() async throws {
        let (router, primary, registration) = try await makeV2Router()
        let log = RouterEventLog(router)
        defer { log.stop() }
        var completions: [Set<String>] = []
        router.onSessionProjectionBootstrapCompletion = { removed in completions.append(removed) }
        let current = try registration()
        primary.emit(projectionSnapshotEvent(sessionID: "slow-daemon-session", epoch: "epoch-1"))
        primary.emit(projectionSnapshotEvent(sessionID: "keep", epoch: "epoch-1"))
        primary.emit(projectionCompletionEvent(epoch: "epoch-1", bootstrapID: current.id, sessionIDs: ["keep"], partial: true))
        // A later full completion for the same registration is a duplicate, so the card survives it too.
        primary.emit(projectionCompletionEvent(epoch: "epoch-1", bootstrapID: current.id, sessionIDs: ["keep"]))
        try await drain(primary, log, tag: "after-partial")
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
        let log = RouterEventLog(router)
        defer { log.stop() }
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
        try await drain(primary, log, tag: "after-late-completion")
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
        let pool = StubChildDaemonSpawner()
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool, supportsSessionProjectionV2: true)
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
        let log = RouterEventLog(router)
        defer { log.stop() }
        var completions: [Set<String>] = []
        router.onSessionProjectionBootstrapCompletion = { removed in completions.append(removed) }
        let firstRegistration = try registration()
        primary.emit(projectionSnapshotEvent(sessionID: "stale", epoch: "epoch-1"))
        primary.emit(projectionSnapshotEvent(sessionID: "stale", epoch: "epoch-2"))
        primary.emit(projectionCompletionEvent(epoch: "epoch-1", bootstrapID: firstRegistration.id, sessionIDs: []))
        try await drain(primary, log, tag: "after-mixed-epoch")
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
        let pool = StubChildDaemonSpawner()
        let router = PickyAgentClientRouter(
            primaryClient: primary,
            childReleaser: pool,
            supportsSessionProjectionV2: false
        )

        await router.connect()
        try await waitUntil { primary.sentCommands.contains { $0.type == .registerAppCapabilities } }

        let registration = try #require(primary.sentCommands.first { $0.type == .registerAppCapabilities })
        #expect(registration.capabilities == ["externalEntry", "pushToTalkControl", "settingsControl", "debugControl", "deviceControl", "feedback", "appControl"])
        #expect(!(registration.capabilities?.contains("sessionProjectionV2") ?? false))
    }

    @Test func sendsCompleteExternalEntryWithCapturedContextWhenProviderResolves() async throws {
        let primary = StubAgentClient(id: "primary")
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let pool = StubChildDaemonSpawner()
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool)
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
        let pool = StubChildDaemonSpawner()
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool)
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
        let pool = StubChildDaemonSpawner()
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool)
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
        let pool = StubChildDaemonSpawner()
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool)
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

    @Test func runsADeviceControlRequestThroughTheHandlerAndRepliesWithItsResult() async throws {
        let primary = StubAgentClient(id: "primary")
        let pool = StubChildDaemonSpawner()
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool)
        var observed: PickyDeviceControlRequestedEvent?
        router.deviceControlHandler = { event in
            observed = event
            return .refused(next: .turnedOff, detail: "Device control is turned off in Picky settings.")
        }

        await router.connect()
        let fixture = try #require(fixtureURLs(in: "contracts/protocol").first { $0.lastPathComponent == "device-control-requested.event.json" })
        let envelope = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: Data(contentsOf: fixture))
        primary.emit(.protocolEvent(envelope))

        try await waitUntil { primary.sentCommands.contains { $0.type == .completeDeviceControl } }
        let completion = try #require(primary.sentCommands.first { $0.type == .completeDeviceControl })
        #expect(observed?.requestId == "device-control-7")
        #expect(completion.requestId == "device-control-7")
        let result = try JSONDecoder().decode(PickyDeviceControlRunResult.self, from: JSONEncoder().encode(try #require(completion.result)))
        #expect(result.status == .refused && result.steps.first?.next == .turnedOff)
        #expect(primary.sentCommands.first { $0.type == .registerAppCapabilities }?.capabilities?.contains("deviceControl") == true)
    }

    /// `picky feedback`: the report the CLI sent lands in the outbox as the form's draft would, and the daemon gets the job id.
    @Test func aCLIFeedbackRequestIsStoredInTheOutboxAndAnsweredWithItsJobID() async throws {
        let primary = StubAgentClient(id: "primary")
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: StubChildDaemonSpawner())
        var drafts: [PickyFeedbackOutboxDraft] = []
        let attachment = FileManager.default.temporaryDirectory.appendingPathComponent("picky-feedback-\(UUID().uuidString).png")
        try Data([0x89, 0x50]).write(to: attachment)
        defer { try? FileManager.default.removeItem(at: attachment) }
        let jobID = UUID()
        let submitter = PickyFeedbackExternalSubmitter(isConfigured: { true }, enqueue: { draft in
            drafts.append(draft)
            return PickyFeedbackOutboxItemFixture.item(id: jobID, from: draft)
        })
        let responder = PickyFeedbackCLIResponder(submitter: submitter, send: { [weak router] in try await router?.send($0) })
        router.feedbackSubmissionRequests = { responder.answer($0) }

        await router.connect()
        let fixture = try #require(fixtureURLs(in: "contracts/protocol").first { $0.lastPathComponent == "feedback-submission-requested.event.json" })
        var json = try #require(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        json["attachmentPaths"] = [attachment.path]
        let envelope = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: JSONSerialization.data(withJSONObject: json))
        primary.emit(.protocolEvent(envelope))

        try await waitUntil { primary.sentCommands.contains { $0.type == .completeFeedbackSubmission } }
        let completion = try #require(primary.sentCommands.first { $0.type == .completeFeedbackSubmission })
        #expect(completion.requestId == "feedback-1")
        #expect(completion.feedbackId == jobID.uuidString)
        #expect(completion.errorMessage == nil)
        let draft = try #require(drafts.first)
        #expect(draft.category == .bug)
        #expect(draft.message == "The dock stopped updating after the Pickle finished.")
        #expect(draft.diagnosticsScope == .logsOnly)
        #expect(draft.attachmentSources == [attachment.standardizedFileURL])
        #expect(primary.sentCommands.first { $0.type == .registerAppCapabilities }?.capabilities?.contains("feedback") == true)
    }

    /// A build without the Slack channel cannot send, so nothing is stored and the CLI hears why.
    @Test func aCLIFeedbackRequestIsRefusedWhenFeedbackIsNotSetUp() async throws {
        let primary = StubAgentClient(id: "primary")
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: StubChildDaemonSpawner())
        var enqueued = 0
        let submitter = PickyFeedbackExternalSubmitter(isConfigured: { false }, enqueue: { draft in
            enqueued += 1
            return PickyFeedbackOutboxItemFixture.item(id: UUID(), from: draft)
        })
        let responder = PickyFeedbackCLIResponder(submitter: submitter, send: { [weak router] in try await router?.send($0) })
        router.feedbackSubmissionRequests = { responder.answer($0) }

        await router.connect()
        let fixture = try #require(fixtureURLs(in: "contracts/protocol").first { $0.lastPathComponent == "feedback-submission-requested.event.json" })
        var json = try #require(JSONSerialization.jsonObject(with: Data(contentsOf: fixture)) as? [String: Any])
        json["attachmentPaths"] = [String]()
        let envelope = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: JSONSerialization.data(withJSONObject: json))
        primary.emit(.protocolEvent(envelope))

        try await waitUntil { primary.sentCommands.contains { $0.type == .completeFeedbackSubmission } }
        let completion = try #require(primary.sentCommands.first { $0.type == .completeFeedbackSubmission })
        #expect(completion.feedbackId == nil)
        #expect(completion.errorCode == "FEEDBACK_NOT_CONFIGURED")
        #expect(enqueued == 0)
    }

    /// `picky open`: the daemon's request reaches the app's control, and the answer goes back under the request's id.
    @Test func anAppControlRequestIsHandedToTheAppAndAnsweredUnderItsRequestID() async throws {
        let primary = StubAgentClient(id: "primary")
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: StubChildDaemonSpawner())
        var focused: [String] = []
        var pickleOpen = true
        let responder = PickyAppControlResponder(
            actions: PickyAppControlResponder.Actions(
                showHub: {}, presentDeepLink: { _ in },
                pickleState: { _ in pickleOpen ? .open : .missing },
                focusPickle: { focused.append($0) },
                stopMain: { true }, startNewMainConversation: { (true, nil) }
            ),
            send: { [weak router] in try await router?.send($0) }
        )
        router.appControlRequests = { responder.answer($0) }

        await router.connect()
        let fixture = try #require(fixtureURLs(in: "contracts/protocol").first { $0.lastPathComponent == "app-control-requested.event.json" })
        let envelope = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: Data(contentsOf: fixture))
        primary.emit(.protocolEvent(envelope))

        try await waitUntil { primary.sentCommands.contains { $0.type == .completeAppControl } }
        let completion = try #require(primary.sentCommands.first { $0.type == .completeAppControl })
        #expect(completion.requestId == "app-control-1")
        #expect(completion.errorCode == nil && completion.errorMessage == nil)
        #expect(focused == ["session-0f9d3a52"])
        #expect(primary.sentCommands.first { $0.type == .registerAppCapabilities }?.capabilities?.contains("appControl") == true)

        // The same request for a Pickle that is not on this Mac comes back with the reason.
        pickleOpen = false
        primary.emit(.protocolEvent(envelope))
        try await waitUntil { primary.sentCommands.filter { $0.type == .completeAppControl }.count == 2 }
        let refusal = try #require(primary.sentCommands.last { $0.type == .completeAppControl })
        #expect(refusal.requestId == "app-control-1")
        #expect(refusal.errorCode == "APP_CONTROL_TARGET_NOT_FOUND")
        #expect(refusal.errorMessage?.contains("session-0f9d3a52") == true)
        #expect(focused == ["session-0f9d3a52"])
    }

    /// The router consumes the daemon's answer to the app's own question: it ends the wait and never reaches the subscribers.
    @Test func theAnswerToAMainQuestionTheAppAskedEndsItsWaitAndIsNotBroadcast() async throws {
        let primary = StubAgentClient(id: "primary")
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: StubChildDaemonSpawner())
        await router.connect()
        var broadcast: [PickyEvent] = []
        let listener = Task { for await event in router.events { if case .protocolEvent(let envelope) = event { broadcast.append(envelope.event) } } }
        defer { listener.cancel() }

        let question = PickyDeviceControlApprovalPresenter.request(
            for: PickyDeviceControlApprovalRequest(kind: .confirm(label: "Go"), isRemote: true),
            id: "q-9", sessionId: "picky"
        )
        let waiting = Task { await router.mainQuestions.ask(question) }
        try await waitUntil { primary.sentCommands.contains { $0.type == .askMainQuestion } }
        let command = try #require(primary.sentCommands.first { $0.type == .askMainQuestion })

        let payload: [String: Any] = [
            "protocolVersion": pickyAgentProtocolVersion, "id": "event-1", "type": "mainQuestionAnswered",
            "timestamp": "2026-10-25T00:00:00.000Z", "commandId": command.id, "requestId": "q-9",
            "value": ["value": ["decision": "allow"]],
        ]
        let envelope = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: JSONSerialization.data(withJSONObject: payload))
        primary.emit(.protocolEvent(envelope))
        #expect(await waiting.value == .object(["value": .object(["decision": .string("allow")])]))
        #expect(!broadcast.contains { if case .mainQuestionAnswered = $0 { true } else { false } })
    }

    @Test func aCancelledRunAndAnEndedTurnReachTheDeviceControlHandler() async throws {
        let primary = StubAgentClient(id: "primary")
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: StubChildDaemonSpawner())
        var signals: [PickyDeviceControlSignal] = []
        router.deviceControlSignalHandler = { signals.append($0) }

        await router.connect()
        for name in ["device-control-cancelled.event.json", "device-control-turn-ended.event.json"] {
            let fixture = try #require(fixtureURLs(in: "contracts/protocol").first { $0.lastPathComponent == name })
            primary.emit(.protocolEvent(try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: Data(contentsOf: fixture))))
        }

        try await waitUntil { signals.count == 2 }
        // The turn's end reaches the app too, so the window it operated stops waiting for another step (design 8.12).
        #expect(signals == [.cancelled(requestID: "device-control-7"), .turnEnded(sessionID: "picky")])
        // The cancel is the app's own business: nothing is answered to the daemon for it.
        #expect(!primary.sentCommands.contains { $0.type == .completeDeviceControl })
    }

    @Test func answersADeviceControlRequestAsRefusedWhileTheAppIsStillStarting() async throws {
        let primary = StubAgentClient(id: "primary")
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: StubChildDaemonSpawner())

        await router.connect()
        let fixture = try #require(fixtureURLs(in: "contracts/protocol").first { $0.lastPathComponent == "device-control-requested.event.json" })
        primary.emit(.protocolEvent(try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: Data(contentsOf: fixture))))

        try await waitUntil { primary.sentCommands.contains { $0.type == .completeDeviceControl } }
        let completion = try #require(primary.sentCommands.first { $0.type == .completeDeviceControl })
        let result = try JSONDecoder().decode(PickyDeviceControlRunResult.self, from: JSONEncoder().encode(try #require(completion.result)))
        #expect(result.status == .refused && result.steps.first?.next == .appUnavailable)
    }

    /// The daemon's CLI caller waits on this reply, so it must never go out without a result.
    @Test func aDeviceControlResultThatCannotBeEncodedStillRepliesWithARefusedOne() throws {
        struct EncodingFailed: Error {}
        let done = PickyDeviceControlRunResult(status: .completed, steps: [])
        let fallback = done.replyValue(encode: { _ in throw EncodingFailed() })
        let decoded = try JSONDecoder().decode(PickyDeviceControlRunResult.self, from: JSONEncoder().encode(fallback))
        #expect(decoded.status == .refused)
        #expect(decoded.steps.first?.next == .appUnavailable && decoded.steps.first?.retrySafe == false)
        #expect(done.replyValue() == (try done.jsonValue()))
    }

    @Test func sendsCompleteDebugAppWithHandlerResult() async throws {
        let primary = StubAgentClient(id: "primary")
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let pool = StubChildDaemonSpawner()
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool)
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
        let pool = StubChildDaemonSpawner()
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool)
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
        let pool = StubChildDaemonSpawner()
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool)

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
        let pool = StubChildDaemonSpawner()
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool)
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
        let pool = StubChildDaemonSpawner()
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool)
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
        let pool = poolFactory
        let router = PickyAgentClientRouter(
            primaryClient: primary,
            childReleaser: pool,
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
        #expect(registrations.first?.capabilities == ["externalEntry", "pushToTalkControl", "settingsControl", "debugControl", "deviceControl", "feedback", "appControl", "sessionProjectionV2", "dockLayout", "pickleFolders", "repository", "inbox", "github", "meetings", "meetingWorker", "vault", "vaultValues"])
        #expect(registrations.first?.profile == .desktop)
    }

    /// The Host routes a completion and sends the app the macOS banner notice over the one connection. The app shows the banner
    /// itself, and sends the Host nothing back: the main agent's share was the Host's to deliver.
    @Test func showsTheHostsCompletionNoticeAsABannerAndAnswersNothing() async throws {
        let primary = StubAgentClient(id: "primary")
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: StubChildDaemonSpawner())
        let notifications = PickyNoopNotificationCenter()
        router.completionNotificationCoordinator = PickyCompletionNotificationCoordinator(notificationCenter: notifications)
        await router.connect()
        defer { router.disconnect() }
        try await waitUntil { primary.sentCommands.contains { $0.type == .registerAppCapabilities } }
        let sentBefore = primary.sentCommands.count

        primary.emit(.protocolEvent(try makePickleCompletionNoticeEvent(sessionId: "pickle-completion", completionId: "pickle-completion:12")))

        try await waitUntil { !notifications.delivered.isEmpty }
        #expect(notifications.delivered.map(\.identifier) == ["pickle-completion:12"])
        #expect(notifications.delivered.map(\.body) == ["Finished cleanly"])
        try await Task.sleep(nanoseconds: 30_000_000)
        #expect(primary.sentCommands.count == sentBefore)
    }

    @Test func routesANotificationBellUpdateOnTheOneConnectionAndWaitsForItsAcknowledgement() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let agentd = root.appendingPathComponent("agentd", isDirectory: true)
        try makeStubAgentdPackage(at: agentd)
        let primary = StubAgentClient(id: "primary")
        let poolFactory = StubChildDaemonSpawner()
        let pool = poolFactory
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool)
        await router.connect()

        async let spawned: PickyAgentClient = router.spawnChildClient(sessionId: "pickle-completion", cwd: "/tmp/ws")
        _ = try await poolFactory.waitForRunner(sessionId: "pickle-completion")
        poolFactory.emitReady(for: "pickle-completion")
        _ = try await spawned
        let child = primary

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
    @Test func releaseChildAsksTheHostToReleaseAndKeepsTheConnection() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let agentd = root.appendingPathComponent("agentd", isDirectory: true)
        try makeStubAgentdPackage(at: agentd)
        let primary = StubAgentClient(id: "primary")
        let poolFactory = StubChildDaemonSpawner()
        let pool = poolFactory
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool)

        async let spawned: PickyAgentClient = router.spawnChildClient(sessionId: "pickle-r", cwd: "/tmp/ws")
        _ = try await poolFactory.waitForRunner(sessionId: "pickle-r")
        poolFactory.emitReady(for: "pickle-r")
        let client = try await spawned
        let stubClient = client as? StubAgentClient

        router.releaseChild(sessionId: "pickle-r")
        try await waitUntil { poolFactory.runners["pickle-r"]?.terminationCount == 1 }
        #expect(stubClient?.disconnectCalls == 0)
        #expect(pool.endpoint(for: "pickle-r") == nil)
    }

    /// The app keeps no list of children: the Host starts them (for a creation command, and again for a command that
    /// needs one), so a release asks the Host which generation runs and releases that one.
    @Test func releaseChildAsksTheHostToReleaseTheChildItRuns() async throws {
        let spawner = StubChildDaemonSpawner()
        // The child was started by the Host (an earlier app run's, say); the router under test never saw it.
        let runner = spawner.startRunning(sessionId: "pickle-earlier", cwd: "/tmp/ws")
        let router = PickyAgentClientRouter(primaryClient: StubAgentClient(id: "primary"), childReleaser: spawner)
        defer { router.disconnect() }

        router.releaseChild(sessionId: "pickle-earlier")

        try await waitUntil { runner.terminationCount == 1 }
    }

    @Test func concurrentInlineHistoryLoadsThroughRouterKeepCompleteArgumentsAndResults() async throws {
        let primary = StubAgentClient(id: "primary")
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let pool = StubChildDaemonSpawner()
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool)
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
        try await waitUntil { setup.pool.endpoint(for: sessionID) == nil }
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

        let renamed = try await setup.router.renamePickleTitle(sessionId: sessionID, title: "Research results")

        #expect(renamed?.title == "Research results")
        let rename = try #require(child.sentCommands.last { $0.type == .renameSession })
        #expect(rename.sessionId == sessionID)
        // A rename is metadata, so it must never reach the session as input.
        #expect(!child.sentCommands.contains { $0.type == .steer || $0.type == .followUp })
    }

    /// The app sends one `renameSession` and the Host decides where it is written: for a Pickle whose child
    /// ended, `renameSession` is a `record` command, which starts no child.
    @Test func pickleRenameForAChildThatEndedSendsOneRenameSessionAndStartsNothing() async throws {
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
        let runnersBefore = setup.poolFactory.allRunners.count
        setup.primary.onSendInject = { [weak router = setup.router, weak primary = setup.primary] command in
            guard command.type == .renameSession else { return }
            let committed = makeProjectedSession(id: sessionID, title: command.title ?? "", status: .completed)
            projection.sessions = [committed]
            projection.revision = 4
            router?.sessionProjectionStorageDidChange()
            primary?.emit(.protocolEvent(makePickleSessionUpdatedEnvelope(commandId: command.id, session: committed, revision: 4)))
            primary?.emit(.protocolEvent(makeAckEnvelope(commandId: command.id)))
        }

        let renamed = try await setup.router.renamePickleTitle(sessionId: sessionID, title: "Archived plan")

        #expect(renamed?.title == "Archived plan")
        #expect(setup.primary.sentCommands.filter { $0.type == .renameSession && $0.sessionId == sessionID }.count == 1)
        // Renaming a Pickle whose child ended must not bring its daemon back.
        #expect(setup.pool.endpoint(for: sessionID) == nil)
        #expect(setup.poolFactory.allRunners.count == runnersBefore)
    }

    /// The app has no record of a child from an earlier app run, and needs none: the rename goes to the Host
    /// as the same single command, without a spawn.
    @Test func pickleRenameForAPickleTheAppNeverSpawnedSendsOneRenameSessionAndStartsNothing() async throws {
        let sessionID = "pickle-rename-earlier-run"
        let setup = try await setUpRouterWithChildren(sessionIds: [])
        defer { setup.router.disconnect(); setup.pool.terminateAllChildren() }
        let projection = RouterProjectionBox(sessions: [
            makeProjectedSession(id: sessionID, title: "Old name", status: .completed),
        ])
        setup.router.pickleSessionSummariesProvider = { projection.sessions }
        setup.router.cliSessions.projectedSessionRevisionProvider = { _ in projection.revision }
        setup.primary.onSendInject = { [weak router = setup.router, weak primary = setup.primary] command in
            guard command.type == .renameSession else { return }
            let committed = makeProjectedSession(id: sessionID, title: command.title ?? "", status: .completed)
            projection.sessions = [committed]
            projection.revision = 4
            router?.sessionProjectionStorageDidChange()
            primary?.emit(.protocolEvent(makePickleSessionUpdatedEnvelope(commandId: command.id, session: committed, revision: 4)))
            primary?.emit(.protocolEvent(makeAckEnvelope(commandId: command.id)))
        }

        let renamed = try await setup.router.renamePickleTitle(sessionId: sessionID, title: "From an earlier run")

        #expect(renamed?.title == "From an earlier run")
        #expect(setup.primary.sentCommands.filter { $0.type == .renameSession && $0.sessionId == sessionID }.count == 1)
        #expect(setup.poolFactory.allRunners.isEmpty)
    }

    /// The app's pool still shows the Pickle's child running: the rename is sent, not refused.
    @Test func renameWhileThePoolShowsTheChildRunningIsSent() async throws {
        let sessionID = "pickle-rename-running-child"
        let setup = try await setUpRouterWithChildren(sessionIds: [sessionID])
        defer { setup.router.disconnect(); setup.pool.terminateAllChildren() }
        let projection = RouterProjectionBox(sessions: [makeProjectedSession(id: sessionID, title: "Old name")], revision: 6)
        setup.router.pickleSessionSummariesProvider = { projection.sessions }
        setup.router.cliSessions.projectedSessionRevisionProvider = { _ in projection.revision }
        #expect(setup.pool.endpoint(for: sessionID) != nil)
        setup.primary.onSendInject = { [weak router = setup.router, weak primary = setup.primary] command in
            guard command.type == .renameSession else { return }
            let committed = makeProjectedSession(id: sessionID, title: command.title ?? "", titleOrigin: "user")
            projection.sessions = [committed]
            projection.revision = 7
            router?.sessionProjectionStorageDidChange()
            primary?.emit(.protocolEvent(makePickleSessionUpdatedEnvelope(commandId: command.id, session: committed, revision: 7)))
            primary?.emit(.protocolEvent(makeAckEnvelope(commandId: command.id)))
        }

        let renamed = try await setup.router.renamePickleTitle(sessionId: sessionID, title: "Typed in the HUD")

        #expect(renamed?.title == "Typed in the HUD")
        #expect(setup.primary.sentCommands.filter { $0.type == .renameSession }.count == 1)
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
        let renamed = try await setup.router.renamePickleTitle(sessionId: sessionID, title: "Research results")

        #expect(renamed?.title == "Research results")
        // Waiting for text that will never be projected would have cost the
        // full projection timeout instead.
        #expect(Date().timeIntervalSince(startedAt) < 2)
    }



    @Test func pickleRenameRejectsUnusableTitlesBeforeTouchingTheOwner() async throws {
        let sessionID = "pickle-rename-invalid"
        let setup = try await setUpRouterWithChildren(sessionIds: [sessionID])
        defer { setup.router.disconnect(); setup.pool.terminateAllChildren() }
        let child = try #require(setup.children.first)
        setup.router.pickleSessionSummariesProvider = { [makeProjectedSession(id: sessionID, title: "Old name")] }

        await #expect(throws: PickyCliSessionError.self) {
            try await setup.router.renamePickleTitle(sessionId: sessionID, title: "   ")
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
            guard command.type == .renameSession else { return }
            let committed = makeProjectedSession(id: sessionID, title: command.title ?? "", status: .completed, titleOrigin: "user")
            projection.sessions = [committed]
            projection.revision = 2
            router?.sessionProjectionStorageDidChange()
            primary?.emit(.protocolEvent(makePickleSessionUpdatedEnvelope(commandId: command.id, session: committed, revision: 2)))
            primary?.emit(.protocolEvent(makeAckEnvelope(commandId: command.id)))
        }

        try await setup.router.send(PickyCommandEnvelope(type: .steer, sessionId: sessionID, text: "/name Renamed by command"))

        let rename = try #require(setup.primary.sentCommands.last { $0.type == .renameSession })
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

        let renamed = try await setup.router.renamePickleTitle(sessionId: sessionID, title: "Research results")

        #expect(child.sentCommands.contains { $0.type == .renameSession && $0.title == "Research results" })
        // The reply reports what the owner committed, including the origin it
        // recorded, not the pre-rename projection.
        #expect(renamed?.titleOrigin == "user")
    }

    /// A rename between an async runtime release's prepare and commit would write under a release that is about
    /// to commit, so the app refuses it before it sends anything.
    @Test func renameIsRefusedWhileAnAsyncRestoreReleaseOrDeletionIsInFlight() async throws {
        let sessionID = "pickle-rename-async-control"
        let setup = try await setUpRouterWithChildren(sessionIds: [sessionID])
        defer { setup.router.disconnect(); setup.pool.terminateAllChildren() }
        setup.router.pickleSessionSummariesProvider = {
            [makeProjectedSession(id: sessionID, title: "Old name", status: .completed)]
        }
        let control = try #require(setup.router.asyncTaskControl)
        control.beginDeletion(sessionID: sessionID)

        await #expect(throws: PickyCliSessionError.renameOwnerUnavailable(sessionId: sessionID)) {
            try await setup.router.renamePickleTitle(sessionId: sessionID, title: "Written too early")
        }
        #expect(!setup.primary.sentCommands.contains { $0.type == .renameSession })
        // Nothing was dispatched, and once the deletion is over the rename goes through again.
        control.endDeletion(sessionID: sessionID)
        #expect(!setup.router.asyncOwnerControl.blocksInput(sessionID: sessionID))
    }



    @Test func sendAwaitingErrorReturnsRejectionWhenDaemonEmitsMatchingError() async throws {
        let primary = StubAgentClient(id: "primary")
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let pool = StubChildDaemonSpawner()
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool)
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
        let pool = StubChildDaemonSpawner()
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool)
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
        let pool = StubChildDaemonSpawner()
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool)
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
        let pool = StubChildDaemonSpawner()
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool)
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
        let pool = StubChildDaemonSpawner()
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool)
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
        let pool = StubChildDaemonSpawner()
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool)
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
        let pool = StubChildDaemonSpawner()
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool)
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
        let pool = StubChildDaemonSpawner()
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool)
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
        // Each subscriber's loop raises its own flag; disconnect() at the end finishes both streams.
        let primary = StubAgentClient(id: "primary")
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let pool = StubChildDaemonSpawner()
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool)
        await router.connect()
        try await waitUntil { primary.sentCommands.contains { $0.type == .registerAppCapabilities } }

        let subscriberA = router.events
        let subscriberB = router.events
        var seenA = false
        var seenB = false
        let loopA = Task { @MainActor in
            for await event in subscriberA {
                if case .protocolEvent(let envelope) = event,
                   case .sessionProjectionSnapshot(let snapshot) = envelope.event,
                   snapshot.sessionId == "session-broadcast" {
                    seenA = true
                    return
                }
            }
        }
        let loopB = Task { @MainActor in
            for await event in subscriberB {
                if case .protocolEvent(let envelope) = event,
                   case .sessionProjectionSnapshot(let snapshot) = envelope.event,
                   snapshot.sessionId == "session-broadcast" {
                    seenB = true
                    return
                }
            }
        }

        primary.emit(.protocolEvent(makeSessionUpdatedEvent(id: "session-broadcast")))
        try await waitUntil { seenA && seenB }
        router.disconnect()
        loopA.cancel()
        loopB.cancel()
        #expect(seenA)
        #expect(seenB)
    }

    @Test func sendAwaitingErrorIgnoresErrorEventsForUnrelatedCommandIds() async throws {
        let primary = StubAgentClient(id: "primary")
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
        let pool = StubChildDaemonSpawner()
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool)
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
    let pool: StubChildDaemonSpawner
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
    supportsSessionProjectionV2: Bool = false,
    broadcastFanoutTimeout: TimeInterval? = nil
) async throws -> RouterBroadcastSetup {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-router-\(UUID().uuidString)", isDirectory: true)
    let agentd = root.appendingPathComponent("agentd", isDirectory: true)
    try makeStubAgentdPackage(at: agentd)
    let primary = StubAgentClient(id: "primary")
    let poolFactory = StubChildDaemonSpawner()
    let pool = poolFactory
    let router = PickyAgentClientRouter(
        primaryClient: primary,
        childReleaser: pool,
        supportsSessionProjectionV2: supportsSessionProjectionV2,
        broadcastFanoutTimeout: broadcastFanoutTimeout ?? 10
    )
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
          releasesRuntime: true, archiveIntentId: "archive")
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
        let pool = StubChildDaemonSpawner()
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool)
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
        let pool = StubChildDaemonSpawner()
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool)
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
        let pool = StubChildDaemonSpawner()
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool)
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
        let pool = StubChildDaemonSpawner()
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool)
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

    /// Regression (2c-1, seen on build 2367): archiving a tracked Pickle the primary runs left a release pending, because
    /// the app asked the primary to prepare and commit a release that only a child commits. The pending release then
    /// refused input and renames until a restore or a relaunch. The primary says it does not release, so nothing is sent.
    @Test func archivingATrackedPickleThePrimaryRunsReleasesNothingAndLeavesNoPendingRelease() async throws {
        let primary = StubAgentClient(id: "primary")
        let pool = StubChildDaemonSpawner()
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool)
        defer { router.disconnect() }
        await router.connect()
        let control = try #require(router.asyncTaskControl)
        primary.onSendInject = { envelope in
            guard envelope.type == .getAsyncControlContext else { return }
            var context = asyncControlContext(requestID: envelope.id)
            context.releasesRuntime = false
            primary.emit(.protocolEvent(asyncControlEnvelope(.asyncControlContext(context))))
        }

        // True stops the HUD from asking again on every projection update of the archived card.
        #expect(try await control.releaseArchivedAsyncSession(sessionID: "tracked"))

        #expect(!primary.sentCommands.contains { $0.command?.type == .prepareRuntimeRelease })
        #expect(!primary.sentCommands.contains { $0.type == .commitRuntimeRelease })
        try await router.send(PickyCommandEnvelope(type: .followUp, sessionId: "tracked", text: "still accepted"))
        #expect(primary.sentCommands.contains { $0.type == .followUp })
    }

    @Test func incompleteAsyncCoverageOffersRetainedArchiveAndMovesDockOnlyAfterSettlement() async throws {
        let primary = StubAgentClient(id: "primary")
        let pool = StubChildDaemonSpawner()
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool)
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
        let pool = StubChildDaemonSpawner()
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool)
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
        let pool = StubChildDaemonSpawner()
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool)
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
        let pool = StubChildDaemonSpawner()
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool)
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
        let pool = StubChildDaemonSpawner()
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool)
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


    @Test func incompleteCoverageWithZeroTasksCannotPrepareChildRelease() async throws {
        let primary = StubAgentClient(id: "primary")
        let pool = StubChildDaemonSpawner()
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool)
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
        let pool = launcherFactory
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool)
        defer { router.disconnect(); pool.terminateAllChildren() }
        await router.connect()
        let spawning = Task { try await router.spawnChildClient(sessionId: "tracked", cwd: root.path) }
        let runner = try await launcherFactory.waitForRunner(sessionId: "tracked")
        launcherFactory.emitReady(for: "tracked")
        let child = try #require(try await spawning.value as? StubAgentClient)
        child.emit(.protocolEvent(trackedSessionEvent(archived: true)))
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
        var result = asyncControlResult(prepare)
        result.controlGeneration += 1
        approval = .init(operationId: result.operationId, releaseToken: "token", sessionId: "tracked",
            daemonInstanceId: "daemon", runtimeInstanceId: "runtime",
            archiveIntentId: "archive", workRevision: result.workRevision, controlGeneration: result.controlGeneration)
        result.releaseApproval = approval
        if undo {
            control.invalidateAsyncArchiveIntent(sessionID: "tracked")
            let restoring = Task { try await control.restoreAsyncSession(sessionID: "tracked") }
            child.emit(.protocolEvent(asyncControlEnvelope(.asyncTaskCommandResult(result))))
            #expect(try await releasing.value == false)
            try await waitUntil { child.sentCommands.contains { $0.command?.type == .cancelRuntimeRelease } }
            let cancel = try #require(child.sentCommands.last { $0.command?.type == .cancelRuntimeRelease }?.command)
            // The dock shows a restored card before its owner confirms, so input typed meanwhile waits for the restore.
            let typedDuringRestore = Task { try await router.send(PickyCommandEnvelope(type: .followUp, sessionId: "tracked", text: "new input")) }
            #expect(runner.terminationCount == 0)
            child.emit(.protocolEvent(asyncControlEnvelope(.asyncTaskCommandResult(asyncControlResult(cancel)))))
            try await waitUntil { child.sentCommands.contains { $0.type == .setSessionArchived } }
            let unarchive = try #require(child.sentCommands.last { $0.type == .setSessionArchived })
            #expect(!child.sentCommands.contains { $0.type == .followUp })
            child.emit(.protocolEvent(makeAckEnvelope(commandId: unarchive.id)))
            try await restoring.value
            try await typedDuringRestore.value
            let delivered = child.sentCommands.filter { $0.type == .followUp }
            #expect(delivered.map(\.text) == ["new input"])
            #expect(child.sentCommands.firstIndex { $0.id == unarchive.id }! < child.sentCommands.firstIndex { $0.type == .followUp }!)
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
        let pool = launchers
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool)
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
        let pool = launchers
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool)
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
        let pool = launchers
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool)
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

    /// Another client (the CLI, a phone) restores or deletes the Pickle while this app holds a prepared release for it. The release
    /// describes an archive that no longer stands: it must stop refusing input for the session, and a late commit must retire nothing.
    @Test(arguments: [false, true]) func aReleaseRetainedForAnArchiveAnotherClientEndedStopsBlockingInput(sessionRemoved: Bool) async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-release-ended-\(UUID().uuidString)")
        try makeStubAgentdPackage(at: root)
        defer { try? FileManager.default.removeItem(at: root) }
        let primary = StubAgentClient(id: "primary")
        let launchers = StubChildDaemonSpawner()
        let pool = launchers
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool)
        defer { router.disconnect(); pool.terminateAllChildren() }
        await router.connect()
        let spawning = Task { try await router.spawnChildClient(sessionId: "tracked", cwd: root.path) }
        let runner = try await launchers.waitForRunner(sessionId: "tracked")
        launchers.emitReady(for: "tracked")
        let child = try #require(try await spawning.value as? StubAgentClient)
        let control = try #require(router.asyncTaskControl)
        let (releasing, _, commit) = try await releaseUntilCommit(of: "tracked", on: child, control: control)
        #expect(router.asyncOwnerControl.blocksInput(sessionID: "tracked"))

        control.discardRetainedArchiveState(sessionID: "tracked", sessionRemoved: sessionRemoved)

        #expect(!router.asyncOwnerControl.blocksInput(sessionID: "tracked"))
        child.emit(.protocolEvent(makeAckEnvelope(commandId: commit.id)))
        #expect(try await releasing.value == false)
        try await Task.sleep(nanoseconds: 50_000_000)
        #expect(runner.terminationCount == 0)
        #expect(pool.endpoint(for: "tracked") != nil)
    }

    /// This app's own restore settles itself: the projection it causes must not cut it short. Only a deletion ends it.
    @Test func anotherClientsRestoreLeavesThisAppsOwnRestoreRunning() async throws {
        let primary = StubAgentClient(id: "primary")
        let pool = StubChildDaemonSpawner()
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool)
        defer { router.disconnect() }
        await router.connect()
        let control = try #require(router.asyncTaskControl)
        control.invalidateAsyncArchiveIntent(sessionID: "tracked")
        #expect(router.asyncOwnerControl.blocksInput(sessionID: "tracked"))

        control.discardRetainedArchiveState(sessionID: "tracked", sessionRemoved: false)
        #expect(router.asyncOwnerControl.blocksInput(sessionID: "tracked"))

        control.discardRetainedArchiveState(sessionID: "tracked", sessionRemoved: true)
        #expect(!router.asyncOwnerControl.blocksInput(sessionID: "tracked"))
    }

    /// A projection that says another client unarchived the Pickle reaches the same cleanup through the list model.
    @Test func aRestoreProjectedFromAnotherClientEndsTheRetainedReleaseAndTheUndoCommit() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-release-projected-\(UUID().uuidString)")
        try makeStubAgentdPackage(at: root)
        defer { try? FileManager.default.removeItem(at: root) }
        let primary = StubAgentClient(id: "primary")
        let launchers = StubChildDaemonSpawner()
        let pool = launchers
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool, supportsSessionProjectionV2: true)
        defer { router.disconnect(); pool.terminateAllChildren() }
        let storage = PickyRegistrySessionProjectionStorage()
        let viewModel = PickySessionListViewModel(client: router, notificationCenter: PickyNoopNotificationCenter(),
            archiveStore: RouterArchiveStore(), archiveCommitDelayNanoseconds: 60_000_000_000, sessionProjectionStorage: storage)
        router.pickleSessionSummariesProvider = { storage.sessionSummariesForCLI() }
        viewModel.onSessionProjectionStorageChanged = { router.sessionProjectionStorageDidChange() }
        defer { viewModel.stop() }
        await router.connect()
        viewModel.start()
        let spawning = Task { try await router.spawnChildClient(sessionId: "tracked", cwd: root.path) }
        _ = try await launchers.waitForRunner(sessionId: "tracked")
        launchers.emitReady(for: "tracked")
        let child = try #require(try await spawning.value as? StubAgentClient)
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        let projection = try JSONSerialization.jsonObject(with: encoder.encode(trackedSession(archived: true)))
        let snapshot = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickySessionProjectionSnapshot.self, from: JSONSerialization.data(
            withJSONObject: ["sessionId": "tracked", "epoch": "epoch", "revision": 1, "complete": true, "omittedFields": [String](), "projection": projection]))
        let unarchived = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickySessionProjectionTransaction.self,
            from: Data(#"{"sessionId":"tracked","epoch":"epoch","baseRevision":1,"revision":2,"mutations":[{"type":"metaPatch","patch":{"archived":false}}]}"#.utf8))
        primary.emit(.protocolEvent(asyncControlEnvelope(.sessionProjectionSnapshot(snapshot))))
        try await waitUntil { viewModel.archivedSessions.map(\.id) == ["tracked"] }
        let control = try #require(router.asyncTaskControl)
        let (releasing, _, commit) = try await releaseUntilCommit(of: "tracked", on: child, control: control)
        #expect(router.asyncOwnerControl.blocksInput(sessionID: "tracked"))

        primary.emit(.protocolEvent(asyncControlEnvelope(.sessionProjectionTransaction(unarchived))))

        try await waitUntil { viewModel.sessions.map(\.id) == ["tracked"] }
        try await waitUntil { !router.asyncOwnerControl.blocksInput(sessionID: "tracked") }
        child.emit(.protocolEvent(makeAckEnvelope(commandId: commit.id)))
        #expect(try await releasing.value == false)
        #expect(!viewModel.archiveCoordinator.hasCommit(sessionID: "tracked"))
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
            daemonInstanceId: "daemon", runtimeInstanceId: "runtime",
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
        let pool = launchers
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool)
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
                daemonInstanceId: "old-daemon", runtimeInstanceId: "old-runtime",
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
        let pool = StubChildDaemonSpawner()
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool)
        defer { router.disconnect(); pool.terminateAllChildren() }
        await router.connect()
        primary.onSendInject = { envelope in
            guard envelope.type == .getAsyncControlContext else { return }
            let json = #"{"id":"e","protocolVersion":"\#(pickyAgentProtocolVersion)","timestamp":"2026-09-28T09:01:09.027Z","type":"asyncControlContext","requestId":"\#(envelope.id)","sessionId":"tracked","requiresArchiveChoice":true,"archiveIntentId":"archive","releasePrepared":{"operationId":"op","releaseToken":"token","sessionId":"tracked","daemonInstanceId":"old-daemon","runtimeInstanceId":"old-runtime","archiveIntentId":"archive","workRevision":60,"controlGeneration":8},"daemonInstanceId":"daemon","workRevision":60,"controlGeneration":8,"admissionState":"closed","tracking":"unsupported","expectedProviders":[],"readyProviders":[]}"#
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
        let pool = launchers
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool)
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
            daemonInstanceId: "daemon", runtimeInstanceId: "runtime",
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
        let pool = launchers
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool,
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
        let pool = launchers
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool,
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
        #expect(runner.terminationCount == 0)
        child.emit(.protocolEvent(makeAckEnvelope(commandId: prepare.requestId)))
        child.emit(.protocolEvent(asyncControlEnvelope(.asyncTaskCommandResult(asyncControlResult(prepare, outcome: .accepted)))))
        let control = try #require(router.asyncTaskControl)
        _ = try await control.asyncControlContext(sessionID: "tracked")
        #expect(runner.terminationCount == 0)
        var result = asyncControlResult(prepare)
        result.controlGeneration += 1
        approval = .init(operationId: result.operationId, releaseToken: "token", sessionId: "tracked",
            daemonInstanceId: "daemon", runtimeInstanceId: "runtime",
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
        let pool = StubChildDaemonSpawner()
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool,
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
        let pool = launchers
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool)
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
    @Test(arguments: ["quiescent", "outstanding", "unknown", "incomplete", "stale"])
    func implicitTrackedArchiveUsesOwnerDecisionAndConfirmedMembership(scenario: String) async throws {
        let primary = StubAgentClient(id: "primary")
        let pool = StubChildDaemonSpawner()
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool,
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
        let commands: any PickySessionCommands = viewModel
        commands.archive(sessionID: "tracked")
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
            primary.emit(.protocolEvent(asyncControlEnvelope(.sessionProjectionSnapshot(snapshots[1]))))
            primary.emit(.protocolEvent(asyncControlEnvelope(.asyncTaskCommandResult(asyncControlResult(execute)))))
            try await waitUntil { viewModel.archivedSessions.map(\.id) == ["tracked"] }
            try await waitUntil { viewModel.archiveCoordinator.states["tracked"] == nil }
            #expect(viewModel.sessions.isEmpty)
        } else {
            try await waitUntil {
                guard let state = viewModel.archiveCoordinator.states["tracked"] else { return false }
                return state != .pending
            }
            if scenario == "unknown" || scenario == "outstanding" {
                #expect(viewModel.archiveCoordinator.states["tracked"] == .choosingMode)
            }
            #expect(viewModel.sessions.map(\.id) == ["tracked"])
            #expect(viewModel.archivedSessions.isEmpty)
            #expect(!primary.sentCommands.contains { $0.command?.type == .executeSessionArchive })
            if scenario != "stale" { #expect(!primary.sentCommands.contains { $0.type == .asyncTaskCommand }) }
        }
        #expect(primary.sentCommands.filter { $0.type == .getAsyncControlContext }.count == 1)
    }

    @Test(arguments: [false, true])
    func implicitArchiveLostReplyRetainsOriginalDecisionAndPayload(loseExecute: Bool) async throws {
        let primary = StubAgentClient(id: "primary")
        let pool = StubChildDaemonSpawner()
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool)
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

    @Test(arguments: [false, true])
    func stopRetryTargetsReplacementOwner(replaceClient: Bool) async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-stop-owner-\(UUID().uuidString)")
        try makeStubAgentdPackage(at: root)
        let primary = StubAgentClient(id: "primary")
        let factory = StubChildDaemonSpawner()
        let pool = factory
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool)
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
        let result = try #require(try await control.stopAsyncWork(sessionID: "tracked"))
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
        let pool = StubChildDaemonSpawner()
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool)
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
    /// A tracked Pickle whose child is gone is held by the primary: nothing runs, so no owner result can come for a stop.
    /// Stopping it finishes at once without an error and sends no stop (the daemon would only answer `nothing_to_stop`);
    /// the app must not wait out its 30 s control timeout or show a failure.
    @Test func stopOfATrackedPickleWithNothingRunningFinishesAtOnceWithoutSendingAStop() async throws {
        let primary = StubAgentClient(id: "primary")
        let pool = StubChildDaemonSpawner()
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool)
        defer { router.disconnect() }
        primary.onSendInject = { envelope in
            if envelope.type == .getAsyncControlContext {
                var context = asyncControlContext(requestID: envelope.id)
                context.runtimeInstanceId = nil
                context.noRuntimeOwner = true
                primary.emit(.protocolEvent(asyncControlEnvelope(.asyncControlContext(context))))
            } else if envelope.type == .abort {
                primary.emit(.protocolEvent(makeErrorEnvelope(commandId: envelope.id, code: "nothing_to_stop", message: "Nothing is running for this Pickle")))
            }
        }
        await router.connect()
        let control = try #require(router.asyncTaskControl)
        router.asyncControlTransport.timeoutNanoseconds = 5_000_000_000

        let started = Date()
        let result = try await control.stopAsyncWork(sessionID: "tracked")
        #expect(result == nil)
        #expect(Date().timeIntervalSince(started) < 2)
        #expect(!primary.sentCommands.contains { $0.type == .abort })
    }
}

extension PickyAgentClientRouterTests {




}

extension PickyAgentClientRouterTests {
    @Test func renameWaitsForActualViewModelProjectionBeforeReportingSuccess() async throws {
        let primary = StubAgentClient(id: "primary")
        let pool = StubChildDaemonSpawner()
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool, supportsSessionProjectionV2: true)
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
}

extension PickyAgentClientRouterTests {
    /// The Host decides when a Pickle's child starts again and holds a command until that child has the
    /// session, so the router sends every command straight to the Host, whether the Pickle's child ended or
    /// is still starting, and starts nothing itself.
    @Test func inputForAPickleWhoseChildEndedOrIsStartingGoesStraightToTheHost() async throws {
        let setup = try await setUpRouterWithChildren(sessionIds: ["ended"])
        defer { setup.router.disconnect(); setup.pool.terminateAllChildren() }
        setup.router.releaseChild(sessionId: "ended")
        setup.reportChildProcessExit(sessionId: "ended")
        // Another Pickle's child has been spawned but has not reported its session yet.
        async let spawning: PickyAgentClient = setup.router.spawnChildClient(sessionId: "booting", cwd: "/tmp/ws")
        _ = try await setup.poolFactory.waitForRunner(sessionId: "booting")
        setup.poolFactory.emitReady(for: "booting")
        _ = try await spawning
        let runnersBefore = setup.poolFactory.allRunners.count

        try await setup.router.send(PickyCommandEnvelope(type: .followUp, sessionId: "ended", text: "wake up"))
        try await setup.router.send(PickyCommandEnvelope(type: .steer, sessionId: "booting", text: "first words"))
        try await setup.router.send(PickyCommandEnvelope(type: .getToolHistoryDetail, sessionId: "ended"))

        let sent = setup.primary.sentCommands.filter { [.followUp, .steer, .getToolHistoryDetail].contains($0.type) }
        #expect(sent.map(\.type) == [.followUp, .steer, .getToolHistoryDetail])
        #expect(sent.map(\.sessionId) == ["ended", "booting", "ended"])
        #expect(setup.poolFactory.allRunners.count == runnersBefore)
    }

    /// Owners are told apart by the daemon instance their context names. A stop whose result comes from
    /// another daemon than the one it read the context from does not settle against it.
    @Test func stopDoesNotSettleAgainstAnotherDaemonThanItsContextCameFrom() async throws {
        let primary = StubAgentClient(id: "primary")
        let pool = StubChildDaemonSpawner()
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool)
        defer { router.disconnect() }
        primary.onSendInject = { envelope in
            if envelope.type == .getAsyncControlContext {
                primary.emit(.protocolEvent(asyncControlEnvelope(.asyncControlContext(asyncControlContext(requestID: envelope.id)))))
            } else if envelope.type == .abort {
                // The child ended and the Host started another: its answer carries a different daemon instance.
                var respawned = asyncControlContext(requestID: envelope.id)
                respawned.daemonInstanceId = "respawned-daemon"
                if let command = try? respawned.command(.cancelAsyncTask, requestId: envelope.id) {
                    primary.emit(.protocolEvent(asyncControlEnvelope(.asyncTaskCommandResult(asyncControlResult(command)))))
                }
            }
        }
        await router.connect()
        router.asyncControlTransport.timeoutNanoseconds = 30_000_000
        do {
            _ = try await #require(router.asyncTaskControl).stopAsyncWork(sessionID: "tracked")
            Issue.record("A result from another daemon must not settle the stop")
        } catch {
            guard case .pending = error as? PickyAsyncControlError else { throw error }
        }
    }

    /// A restore starts the archived Pickle's child (the first command it sends does), and one that fails must
    /// not leave that child running: the archive's own release runs again.
    @Test func aFailedRestoreReleasesTheChildItStarted() async throws {
        let setup = try await setUpRouterWithChildren(sessionIds: ["tracked"])
        defer { setup.router.disconnect(); setup.pool.terminateAllChildren() }
        let runner = try #require(setup.poolFactory.runner(for: "tracked"))
        setup.primary.onSendInject = { envelope in
            if envelope.type == .getAsyncControlContext {
                // The archived Pickle's runtime is gone: only its idle child runs.
                var context = asyncControlContext(requestID: envelope.id)
                context.runtimeInstanceId = nil
                context.noRuntimeOwner = true
                setup.primary.emit(.protocolEvent(asyncControlEnvelope(.asyncControlContext(context))))
            } else if envelope.type == .setSessionArchived {
                setup.primary.emit(.protocolEvent(makeErrorEnvelope(commandId: envelope.id, message: "Working folder is gone")))
            }
        }
        let control = try #require(setup.router.asyncTaskControl)
        control.invalidateAsyncArchiveIntent(sessionID: "tracked")

        await #expect(throws: PickyAgentClientRouterError.bridgeCommandRejected("Working folder is gone")) {
            try await control.restoreAsyncSession(sessionID: "tracked")
        }

        try await waitUntil { runner.terminationCount == 1 }
        #expect(setup.pool.endpoint(for: "tracked") == nil)
    }
}

/// After an app restart nothing marks an archived Pickle's child as released, so the archived snapshot of the child the
/// Host starts for another client's restore makes this app try a release. The owner refuses it (the restore landed
/// first). That refusal is not an archive failure, and it must not stop the release of the next archive.
extension PickyAgentClientRouterTests {
    @MainActor
    private struct ArchivedReleaseRig {
        let router: PickyAgentClientRouter
        let viewModel: PickySessionListViewModel
        let pool: StubChildDaemonSpawner
        let primary: StubAgentClient
        let child: StubAgentClient
        let runner: StubChildDaemonRunner
        let root: URL

        func tearDown() {
            viewModel.stop()
            router.disconnect()
            pool.terminateAllChildren()
            try? FileManager.default.removeItem(at: root)
        }

        /// The bootstrap snapshot only shows the archived Pickle; the first projection after it is what makes the app
        /// consider releasing its child (revisions 1 and 2).
        func showArchivedAndTriggerRelease() async throws {
            primary.emit(.protocolEvent(makeSessionProjectionSnapshotEvent(trackedSession(archived: true))))
            try await waitUntil { viewModel.archivedSessions.map(\.id) == ["tracked"] }
            try emit(archived: true, from: 1)
        }

        func emit(archived: Bool, from base: Int) throws {
            let transaction = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickySessionProjectionTransaction.self, from: Data(
                #"{"sessionId":"tracked","epoch":"router-epoch","baseRevision":\#(base),"revision":\#(base + 1),"mutations":[{"type":"metaPatch","patch":{"archived":\#(archived)}}]}"#.utf8))
            primary.emit(.protocolEvent(asyncControlEnvelope(.sessionProjectionTransaction(transaction))))
        }
    }

    private func makeArchivedReleaseRig() async throws -> ArchivedReleaseRig {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-sticky-release-\(UUID().uuidString)")
        try makeStubAgentdPackage(at: root)
        let primary = StubAgentClient(id: "primary")
        let pool = StubChildDaemonSpawner()
        let router = PickyAgentClientRouter(primaryClient: primary, childReleaser: pool, supportsSessionProjectionV2: true)
        let storage = PickyRegistrySessionProjectionStorage()
        let viewModel = PickySessionListViewModel(client: router, notificationCenter: PickyNoopNotificationCenter(),
            archiveStore: RouterArchiveStore(), archiveCommitDelayNanoseconds: 60_000_000_000, sessionProjectionStorage: storage)
        router.pickleSessionSummariesProvider = { storage.sessionSummariesForCLI() }
        viewModel.onSessionProjectionStorageChanged = { router.sessionProjectionStorageDidChange() }
        await router.connect()
        viewModel.start()
        let spawning = Task { try await router.spawnChildClient(sessionId: "tracked", cwd: root.path) }
        let runner = try await pool.waitForRunner(sessionId: "tracked")
        pool.emitReady(for: "tracked")
        let child = try #require(try await spawning.value as? StubAgentClient)
        return .init(router: router, viewModel: viewModel, pool: pool, primary: primary, child: child, runner: runner, root: root)
    }

    /// Plays the child owner. Each `prepareRuntimeRelease` is answered with what `answer` returns for that attempt
    /// (`nil` leaves it unanswered); a settled one carries an approval that later contexts report as prepared.
    private func playReleaseOwner(_ child: StubAgentClient,
                                  answer: @escaping (_ attempt: Int) -> (PickyAsyncOperationOutcome, String?)?) {
        var approval: PickyReleaseApproval?
        var attempts = 0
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
            } else if let command = envelope.command, command.type == .prepareRuntimeRelease {
                attempts += 1
                guard let (outcome, reason) = answer(attempts) else { return }
                var result = asyncControlResult(command, outcome: outcome)
                result.reason = reason
                if outcome == .settled {
                    result.controlGeneration += 1
                    let granted = PickyReleaseApproval(operationId: result.operationId, releaseToken: "token", sessionId: "tracked",
                        daemonInstanceId: "daemon", runtimeInstanceId: "runtime", archiveIntentId: "archive",
                        workRevision: result.workRevision, controlGeneration: result.controlGeneration)
                    approval = granted
                    result.releaseApproval = granted
                }
                child.emit(.protocolEvent(asyncControlEnvelope(.asyncTaskCommandResult(result))))
            }
        }
    }

    private func prepareCount(_ child: StubAgentClient) -> Int {
        child.sentCommands.filter { $0.command?.type == .prepareRuntimeRelease }.count
    }

    /// The first snapshot of the restarted child still says archived; the owner refuses the release because the restore
    /// landed first. The Pickle is restored, then archived again by another client: its child is released.
    @Test(arguments: [PickyAsyncOperationOutcome.stale, .rejected]) func aReleaseRefusedBecauseTheArchiveNoLongerStandsDoesNotBlockTheNextRelease(
        outcome: PickyAsyncOperationOutcome
    ) async throws {
        let rig = try await makeArchivedReleaseRig()
        defer { rig.tearDown() }
        let refusal = outcome == .stale ? "Archive intent was withdrawn" : "Runtime release requires archived intent"
        playReleaseOwner(rig.child) { $0 == 1 ? (outcome, refusal) : (.settled, nil) }

        try await rig.showArchivedAndTriggerRelease()
        try await waitUntil { prepareCount(rig.child) == 1 }
        try await Task.sleep(nanoseconds: 100_000_000)
        try rig.emit(archived: false, from: 2)
        try await waitUntil { rig.viewModel.sessions.map(\.id) == ["tracked"] }
        try rig.emit(archived: true, from: 3)

        try await waitUntil(timeout: 3) { rig.child.sentCommands.contains { $0.type == .commitRuntimeRelease } }
        let commit = try #require(rig.child.sentCommands.last { $0.type == .commitRuntimeRelease })
        rig.child.emit(.protocolEvent(makeAckEnvelope(commandId: commit.id)))
        try await waitUntil { rig.runner.terminationCount == 1 }
        #expect(prepareCount(rig.child) == 2)
    }

    /// The refusal can also arrive after the restore projection was applied, whatever its outcome.
    @Test(arguments: [PickyAsyncOperationOutcome.stale, .blocked_cleanup]) func aReleaseRefusedAfterAnotherClientRestoredThePickleDoesNotBlockTheNextRelease(
        outcome: PickyAsyncOperationOutcome
    ) async throws {
        let rig = try await makeArchivedReleaseRig()
        defer { rig.tearDown() }
        playReleaseOwner(rig.child) { $0 == 1 ? nil : (.settled, nil) }

        try await rig.showArchivedAndTriggerRelease()
        try await waitUntil { prepareCount(rig.child) == 1 }
        try rig.emit(archived: false, from: 2)
        try await waitUntil { rig.viewModel.sessions.map(\.id) == ["tracked"] }
        let prepare = try #require(rig.child.sentCommands.last { $0.command?.type == .prepareRuntimeRelease }?.command)
        var refusal = asyncControlResult(prepare, outcome: outcome)
        refusal.reason = "Refused after the restore"
        rig.child.emit(.protocolEvent(asyncControlEnvelope(.asyncTaskCommandResult(refusal))))
        try await Task.sleep(nanoseconds: 100_000_000)
        try rig.emit(archived: true, from: 3)

        try await waitUntil(timeout: 3) { rig.child.sentCommands.contains { $0.type == .commitRuntimeRelease } }
        #expect(prepareCount(rig.child) == 2)
    }

    /// A refusal while the Pickle is still archived is a real failure: it stays recorded and later archived
    /// projections do not retry it.
    @Test func aReleaseRefusedWhileThePickleIsStillArchivedStaysFailed() async throws {
        let rig = try await makeArchivedReleaseRig()
        defer { rig.tearDown() }
        playReleaseOwner(rig.child) { _ in (.blocked_cleanup, "Async task cleanup unconfirmed") }

        try await rig.showArchivedAndTriggerRelease()
        try await waitUntil { rig.viewModel.archiveCoordinator.states["tracked"] != nil }
        try rig.emit(archived: true, from: 2)
        // The archived projection is applied first, so the window below only watches for a retry.
        try await waitUntil { rig.viewModel.projectedSessionRevisionForCLI(sessionID: "tracked") == 3 }
        try await Task.sleep(nanoseconds: 100_000_000)

        #expect(rig.viewModel.archiveCoordinator.states["tracked"]
            == .failed(.outcome(.blocked_cleanup, reason: "Async task cleanup unconfirmed")))
        #expect(prepareCount(rig.child) == 1)
    }
}

/// The outbox job a draft becomes, without touching disk.
private enum PickyFeedbackOutboxItemFixture {
    static func item(id: UUID, from draft: PickyFeedbackOutboxDraft) -> PickyFeedbackOutboxItem {
        PickyFeedbackOutboxItem(
            id: id,
            createdAt: draft.requestedAt,
            requestedAt: draft.requestedAt,
            category: draft.category,
            message: draft.message,
            appVersion: draft.appVersion,
            appBuild: draft.appBuild,
            osVersion: draft.osVersion,
            diagnosticsScope: draft.diagnosticsScope,
            attachments: [],
            state: .pending,
            attemptCount: 0,
            lastAttemptAt: nil
        )
    }
}
