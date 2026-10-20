//
//  PickyHostClientTests.swift
//  PickyTests
//
//  The Host client against a fake socket: what it sends, how an answer finds its command, and what
//  a dropped or replaced connection does to commands still waiting. The real Host is exercised by
//  the opt-in PickyHostIntegrationTests.
//

import Foundation
import Testing
@testable import Picky

private final class FakeHostSocket: PickyWebSocketTask, @unchecked Sendable {
    private let lock = NSLock()
    private let incoming: AsyncStream<Result<URLSessionWebSocketTask.Message, Error>>
    private let continuation: AsyncStream<Result<URLSessionWebSocketTask.Message, Error>>.Continuation
    private var iterator: AsyncStream<Result<URLSessionWebSocketTask.Message, Error>>.Iterator
    private var _sent: [String] = []
    private var _cancelled = false

    init() {
        var continuation: AsyncStream<Result<URLSessionWebSocketTask.Message, Error>>.Continuation!
        incoming = AsyncStream { continuation = $0 }
        self.continuation = continuation
        iterator = incoming.makeAsyncIterator()
    }

    var sent: [String] { lock.withLock { _sent } }
    var cancelled: Bool { lock.withLock { _cancelled } }

    /// Every command the client sent, decoded.
    func sentCommands() throws -> [PickyHostCommandEnvelope] {
        try sent.map { try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyHostCommandEnvelope.self, from: Data($0.utf8)) }
    }

    func deliver(_ json: String) { continuation.yield(.success(.string(json))) }
    func drop() { continuation.yield(.failure(URLError(.networkConnectionLost))) }

    func resume() {}
    func send(_ message: URLSessionWebSocketTask.Message) async throws {
        if case .string(let text) = message { lock.withLock { _sent.append(text) } }
    }
    func receive() async throws -> URLSessionWebSocketTask.Message {
        guard let result = await iterator.next() else { throw CancellationError() }
        return try result.get()
    }
    func cancel(with closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {
        lock.withLock { _cancelled = true }
        continuation.finish()
    }
}

private final class FakeHostSocketFactory: PickyWebSocketTaskMaking {
    private(set) var sockets: [FakeHostSocket] = []
    private(set) var requests: [(url: URL, token: String)] = []

    func makeWebSocketTask(url: URL, token: String) -> PickyWebSocketTask {
        let socket = FakeHostSocket()
        sockets.append(socket)
        requests.append((url, token))
        return socket
    }
}

private enum HostJSON {
    static func event(_ type: String, _ fields: String = "") -> String {
        let extra = fields.isEmpty ? "" : ",\(fields)"
        return #"{"id":"host-event-1","protocolVersion":"\#(pickyAgentProtocolVersion)","timestamp":"2026-05-01T00:00:00.000Z","type":"\#(type)"\#(extra)}"#
    }
    static let hello = event("hello", #""serverName":"picky-host","supportedProtocolVersions":["\#(pickyAgentProtocolVersion)"]"#)
    static func spawned(commandId: String, sessionId: String, generation: Int, port: Int) -> String {
        event("pickleDaemonSpawned", #""commandId":"\#(commandId)","sessionId":"\#(sessionId)","generation":\#(generation),"port":\#(port)"#)
    }
    static func released(commandId: String, sessionId: String, generation: Int) -> String {
        event("pickleDaemonReleased", #""commandId":"\#(commandId)","sessionId":"\#(sessionId)","generation":\#(generation)"#)
    }
    static func exited(sessionId: String, generation: Int, exitCode: Int, requested: Bool) -> String {
        event("pickleDaemonExited", #""sessionId":"\#(sessionId)","generation":\#(generation),"exitCode":\#(exitCode),"requested":\#(requested)"#)
    }
    static func error(commandId: String, code: String, message: String) -> String {
        event("error", #""commandId":"\#(commandId)","code":"\#(code)","message":"\#(message)""#)
    }
}

@MainActor
private func waitUntil(timeout: TimeInterval = 2, _ predicate: @escaping @MainActor () -> Bool) async throws {
    let deadline = Date().addingTimeInterval(timeout)
    while Date() < deadline {
        if predicate() { return }
        try await Task.sleep(nanoseconds: 5_000_000)
    }
    Issue.record("Timed out waiting for the Host client")
}

private let launch = PickyChildDaemonLaunch(piCodingAgentDir: "/pi", archivedPickleAutoDelete: false)

@MainActor
private func makeClient(
    factory: FakeHostSocketFactory,
    configure: (inout PickyHostClient.Configuration) -> Void = { _ in }
) -> PickyHostClient {
    var configuration = PickyHostClient.Configuration(token: "host-token")
    configuration.reconnectDelay = 0.01
    configuration.maxReconnectDelay = 0.02
    configure(&configuration)
    return PickyHostClient(configuration: configuration, socketFactory: factory)
}

@MainActor
struct PickyHostClientTests {
    @Test func connectsToTheEndpointWithTheSharedTokenAndAnswersACommandByItsId() async throws {
        let factory = FakeHostSocketFactory()
        let client = makeClient(factory: factory)
        client.setEndpoint(PickyHostEndpoint(port: 51234))
        let socket = try #require(factory.sockets.first)
        #expect(factory.requests.first?.url.absoluteString == "ws://127.0.0.1:51234/host")
        #expect(factory.requests.first?.token == "host-token")
        socket.deliver(HostJSON.hello)

        let spawn = Task { try await client.spawnPickleDaemon(sessionId: "s1", cwd: "/w", launch: launch) }
        try await waitUntil { socket.sent.count == 1 }
        let command = try #require(try socket.sentCommands().first)
        #expect(command.command == .spawnPickleDaemon(sessionId: "s1", cwd: "/w", launch: launch))

        // An answer for some other command must not complete this one.
        socket.deliver(HostJSON.spawned(commandId: "someone-else", sessionId: "s1", generation: 9, port: 1))
        socket.deliver(HostJSON.spawned(commandId: command.id, sessionId: "s1", generation: 3, port: 51500))
        let spawned = try await spawn.value
        #expect(spawned == PickyHostSpawnedEvent(commandId: command.id, sessionId: "s1", generation: 3, port: 51500))
    }

    @Test func aCommandIssuedBeforeTheHostSaysHelloWaitsForIt() async throws {
        let factory = FakeHostSocketFactory()
        let client = makeClient(factory: factory)
        let list = Task { try await client.listPickleDaemons() }
        // No endpoint and no hello yet: nothing may be sent.
        try await Task.sleep(nanoseconds: 50_000_000)
        #expect(factory.sockets.isEmpty)

        client.setEndpoint(PickyHostEndpoint(port: 51234))
        let socket = try #require(factory.sockets.first)
        try await Task.sleep(nanoseconds: 50_000_000)
        #expect(socket.sent.isEmpty)
        socket.deliver(HostJSON.hello)
        try await waitUntil { socket.sent.count == 1 }
        let command = try #require(try socket.sentCommands().first)
        socket.deliver(HostJSON.event("pickleDaemonList", #""commandId":"\#(command.id)","children":[]"#))
        let answer = try await list.value
        #expect(answer.children.isEmpty)
        #expect(answer.primary == nil)
    }

    @Test func aHostErrorReplyKeepsItsCode() async throws {
        let factory = FakeHostSocketFactory()
        let client = makeClient(factory: factory)
        client.setEndpoint(PickyHostEndpoint(port: 51234))
        let socket = try #require(factory.sockets.first)
        socket.deliver(HostJSON.hello)

        let release = Task { try await client.releasePickleDaemon(sessionId: "s1", generation: 2) }
        try await waitUntil { socket.sent.count == 1 }
        let command = try #require(try socket.sentCommands().first)
        #expect(command.command == .releasePickleDaemon(sessionId: "s1", generation: 2))
        socket.deliver(HostJSON.error(commandId: command.id, code: "pickleDaemonGenerationMismatch", message: "newer"))
        do {
            try await release.value
            #expect(Bool(false), "the release should have failed")
        } catch let error as PickyHostClientError {
            #expect(error == .host(code: .pickleDaemonGenerationMismatch, message: "newer"))
        }
    }

    @Test func exitEventsAreForwardedInOrderWhetherOrNotAnyCommandIsWaiting() async throws {
        let factory = FakeHostSocketFactory()
        let client = makeClient(factory: factory)
        var exits: [PickyHostDaemonExitedEvent] = []
        client.onChildExited = { exits.append($0) }
        client.setEndpoint(PickyHostEndpoint(port: 51234))
        let socket = try #require(factory.sockets.first)
        socket.deliver(HostJSON.hello)
        socket.deliver(HostJSON.exited(sessionId: "a", generation: 1, exitCode: 9, requested: false))
        socket.deliver(HostJSON.exited(sessionId: "b", generation: 4, exitCode: 0, requested: true))
        try await waitUntil { exits.count == 2 }
        #expect(exits.map(\.sessionId) == ["a", "b"])
        #expect(exits.map(\.requested) == [false, true])
        #expect(exits.first?.exitCode == 9)
    }

    @Test func aDroppedSocketFailsWaitingCommandsAndReconnectsAndReportsTheNewConnection() async throws {
        let factory = FakeHostSocketFactory()
        let client = makeClient(factory: factory)
        var connections = 0
        client.onConnected = { connections += 1 }
        client.setEndpoint(PickyHostEndpoint(port: 51234))
        let first = try #require(factory.sockets.first)
        first.deliver(HostJSON.hello)
        try await waitUntil { connections == 1 }

        let spawn = Task { try await client.spawnPickleDaemon(sessionId: "s1", cwd: "/w", launch: launch) }
        try await waitUntil { first.sent.count == 1 }
        first.drop()
        do {
            _ = try await spawn.value
            #expect(Bool(false), "the spawn should have failed with the connection")
        } catch let error as PickyHostClientError {
            guard case .notConnected = error else { Issue.record("Unexpected error \(error)"); return }
        }

        try await waitUntil { factory.sockets.count == 2 }
        #expect(factory.requests.map(\.url.port) == [51234, 51234])
        factory.sockets[1].deliver(HostJSON.hello)
        try await waitUntil { connections == 2 }
    }

    @Test func aNewEndpointReplacesTheConnectionAndAnUnchangedOneKeepsIt() async throws {
        let factory = FakeHostSocketFactory()
        let client = makeClient(factory: factory)
        client.setEndpoint(PickyHostEndpoint(port: 51234))
        let first = try #require(factory.sockets.first)
        first.deliver(HostJSON.hello)
        try await waitUntil { client.isConnectedToHost }

        client.setEndpoint(PickyHostEndpoint(port: 51234))
        #expect(factory.sockets.count == 1)

        client.setEndpoint(PickyHostEndpoint(port: 51999))
        #expect(factory.sockets.count == 2)
        #expect(factory.requests.last?.url.port == 51999)
        #expect(first.cancelled)
        #expect(!client.isConnectedToHost)
    }

    @Test func removingTheEndpointStopsReconnectingAndFailsWaitingCommands() async throws {
        let factory = FakeHostSocketFactory()
        let client = makeClient(factory: factory) { $0.connectionWait = 0.05 }
        client.setEndpoint(PickyHostEndpoint(port: 51234))
        let socket = try #require(factory.sockets.first)
        socket.deliver(HostJSON.hello)
        try await waitUntil { client.isConnectedToHost }
        let list = Task { try await client.listPickleDaemons() }
        try await waitUntil { socket.sent.count == 1 }

        client.setEndpoint(nil)
        do {
            _ = try await list.value
            #expect(Bool(false), "the list should have failed")
        } catch let error as PickyHostClientError {
            guard case .notConnected = error else { Issue.record("Unexpected error \(error)"); return }
        }
        // Gone for good: no reconnect attempt follows, and a new command gives up on its own.
        try await Task.sleep(nanoseconds: 100_000_000)
        #expect(factory.sockets.count == 1)
        do {
            _ = try await client.listPickleDaemons()
            #expect(Bool(false), "there is no Host to ask")
        } catch let error as PickyHostClientError {
            guard case .notConnected = error else { Issue.record("Unexpected error \(error)"); return }
        }
    }

    @Test func aCommandTheHostNeverAnswersTimesOut() async throws {
        let factory = FakeHostSocketFactory()
        let client = makeClient(factory: factory) { $0.listTimeout = 0.05 }
        client.setEndpoint(PickyHostEndpoint(port: 51234))
        let socket = try #require(factory.sockets.first)
        socket.deliver(HostJSON.hello)
        do {
            _ = try await client.listPickleDaemons()
            #expect(Bool(false), "the list should have timed out")
        } catch let error as PickyHostClientError {
            #expect(error == .timedOut(command: "listPickleDaemons", seconds: 0.05))
        }
    }

    @Test func spawnWaitsLongerThanTheHostsOwnSpawnTimeout() {
        // The Host gives up on a child after 30 s and says so; the client must still be listening.
        #expect(PickyHostClient.Configuration(token: "t").spawnTimeout > 30)
    }
}

@MainActor
struct PickyHostChildSpawnerTests {
    @Test func hostSpawnErrorsBecomeTheFailuresThePoolUnderstandsFromStructuredFieldsOnly() {
        func failure(_ code: PickyHostErrorCode, _ message: String, exitCode: Int? = nil, timeoutSeconds: Double? = nil) -> PickyChildDaemonSpawnFailure {
            PickyHostChildSpawner.spawnFailure(for: .host(code: code, message: message, exitCode: exitCode, timeoutSeconds: timeoutSeconds))
        }
        #expect(failure(.pickleDaemonAlreadyRunning, "x") == .alreadyRunning)
        #expect(failure(.pickleDaemonSpawnTimeout, "not ready", timeoutSeconds: 45) == .timedOut(seconds: 45))
        #expect(failure(.pickleDaemonSpawnFailed, "exited", exitCode: 7) == .exitedBeforeReady(exitCode: 7))
        // Wording is never parsed: a message that looks like an exit report maps to nothing special.
        #expect(failure(.pickleDaemonSpawnFailed, "Child daemon for s1 exited before it was ready (code 7).") == .failed("Child daemon for s1 exited before it was ready (code 7)."))
        #expect(failure(.pickleDaemonSpawnTimeout, "was not ready within 30s.") == .failed("was not ready within 30s."))
        #expect(failure(.pickleDaemonSpawnFailed, "Child daemon for s1 was released before it was ready.") == .failed("Child daemon for s1 was released before it was ready."))
        #expect(failure(.hostShuttingDown, "The Host is shutting down.") == .failed("The Host is shutting down."))
        #expect(PickyHostChildSpawner.spawnFailure(for: .notConnected("down")) == .hostUnavailable("down"))
    }

    @Test func aSpawnFailureReachesThePoolWithTheHostsExitCode() async throws {
        let factory = FakeHostSocketFactory()
        let client = makeClient(factory: factory)
        let spawner = PickyHostChildSpawner(client: client)
        client.setEndpoint(PickyHostEndpoint(port: 51234))
        let socket = try #require(factory.sockets.first)
        socket.deliver(HostJSON.hello)

        let spawn = Task { try await spawner.spawnChild(sessionId: "s1", cwd: "/w", launch: launch) }
        try await waitUntil { socket.sent.count == 1 }
        let command = try #require(try socket.sentCommands().first)
        socket.deliver(HostJSON.event("error", #""commandId":"\#(command.id)","code":"pickleDaemonSpawnFailed","message":"gone","exitCode":9"#))
        do {
            _ = try await spawn.value
            #expect(Bool(false), "the spawn should have failed")
        } catch let failure as PickyChildDaemonSpawnFailure {
            #expect(failure == .exitedBeforeReady(exitCode: 9))
        }
    }

    @Test func releaseCountsAnAlreadyGoneOrReplacedChildAsAnswered() async throws {
        let factory = FakeHostSocketFactory()
        let client = makeClient(factory: factory)
        let spawner = PickyHostChildSpawner(client: client)
        client.setEndpoint(PickyHostEndpoint(port: 51234))
        let socket = try #require(factory.sockets.first)
        socket.deliver(HostJSON.hello)

        for code in ["pickleDaemonNotRunning", "pickleDaemonGenerationMismatch"] {
            let before = socket.sent.count
            let release = Task { try await spawner.releaseChild(sessionId: "s1", generation: 2) }
            try await waitUntil { socket.sent.count == before + 1 }
            let command = try #require(try socket.sentCommands().last)
            socket.deliver(HostJSON.error(commandId: command.id, code: code, message: "gone"))
            try await release.value
        }
    }

    @Test func exitsAndConnectionsReachThePool() async throws {
        let factory = FakeHostSocketFactory()
        let client = makeClient(factory: factory)
        let spawner = PickyHostChildSpawner(client: client)
        var exits: [PickyChildDaemonExit] = []
        var connected = 0
        spawner.onChildExited = { exits.append($0) }
        spawner.onHostConnected = { connected += 1 }
        client.setEndpoint(PickyHostEndpoint(port: 51234))
        let socket = try #require(factory.sockets.first)
        socket.deliver(HostJSON.hello)
        socket.deliver(HostJSON.exited(sessionId: "s1", generation: 2, exitCode: 11, requested: false))
        try await waitUntil { connected == 1 && exits.count == 1 }
        #expect(exits == [PickyChildDaemonExit(sessionId: "s1", generation: 2, exitCode: 11, signal: nil, requested: false)])
    }
}
