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
    private let inbox = FakeWebSocketInbox()
    private var continuation: AsyncStream<FakeWebSocketInbox.Frame>.Continuation { inbox.continuation }
    private var _sent: [String] = []
    private var _cancelled = false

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
        try await inbox.receive()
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

        let spawn = Task { try await client.spawnPickleDaemon(sessionId: "s1", cwd: "/w") }
        try await waitUntil { socket.sent.count == 1 }
        let command = try #require(try socket.sentCommands().first)
        #expect(command.command == .spawnPickleDaemon(sessionId: "s1", cwd: "/w"))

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

    @Test func hostStatusDecodesTheBuildLifetimeAndWork() async throws {
        let factory = FakeHostSocketFactory()
        let client = makeClient(factory: factory)
        client.setEndpoint(PickyHostEndpoint(port: 51234))
        let socket = try #require(factory.sockets.first)
        socket.deliver(HostJSON.hello)

        let status = Task { try await client.hostStatus() }
        try await waitUntil { socket.sent.count == 1 }
        let command = try #require(try socket.sentCommands().first)
        #expect(command.command == .hostStatus)
        socket.deliver(HostJSON.event("hostStatusReport", #""commandId":"\#(command.id)","buildId":"0.30.0+abc","lifetime":"background","pid":4242,"runId":"run-1","retiring":false,"work":{"runningPickles":2,"mainTurnRunning":true,"runningTasks":1}"#))
        let answer = try await status.value
        #expect(answer == PickyHostStatusEvent(
            commandId: command.id, buildId: "0.30.0+abc", lifetime: .background, pid: 4242, runId: "run-1",
            retiring: false, work: PickyHostWork(runningPickles: 2, mainTurnRunning: true, runningTasks: 1)
        ))
    }

    /// A Host that is exiting may close the socket before it answers `stopHost`; that still means the command went through.
    @Test func stopHostCompletesWhenTheHostClosesTheConnectionInsteadOfAnswering() async throws {
        let factory = FakeHostSocketFactory()
        let client = makeClient(factory: factory)
        client.setEndpoint(PickyHostEndpoint(port: 51234))
        let socket = try #require(factory.sockets.first)
        socket.deliver(HostJSON.hello)

        let stop = Task { try await client.stopHost(runId: "run-7") }
        try await waitUntil { socket.sent.count == 1 }
        #expect(try socket.sentCommands().first?.command == .stopHost(runId: "run-7"))
        socket.drop()
        try await stop.value
    }

    /// A newer Host may answer a lifecycle command with an event type this app does not know; its `commandId` still answers.
    @Test func anAnswerOfAnUnknownTypeStillCompletesItsCommand() async throws {
        let factory = FakeHostSocketFactory()
        let client = makeClient(factory: factory)
        client.setEndpoint(PickyHostEndpoint(port: 51234))
        let socket = try #require(factory.sockets.first)
        socket.deliver(HostJSON.hello)

        let stop = Task { try await client.stopHost() }
        try await waitUntil { socket.sent.count == 1 }
        let command = try #require(try socket.sentCommands().first)
        socket.deliver(HostJSON.event("hostStoppingLater", #""commandId":"\#(command.id)""#))
        try await stop.value
        #expect(!socket.cancelled)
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

    @Test func aDroppedSocketFailsWaitingCommandsAndReconnects() async throws {
        let factory = FakeHostSocketFactory()
        let client = makeClient(factory: factory)
        client.setEndpoint(PickyHostEndpoint(port: 51234))
        let first = try #require(factory.sockets.first)
        first.deliver(HostJSON.hello)

        let spawn = Task { try await client.spawnPickleDaemon(sessionId: "s1", cwd: "/w") }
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
        let respawn = Task { try await client.spawnPickleDaemon(sessionId: "s2", cwd: "/w") }
        let second = factory.sockets[1]
        try await waitUntil { second.sent.count == 1 }
        let command = try #require(try second.sentCommands().first)
        second.deliver(HostJSON.spawned(commandId: command.id, sessionId: "s2", generation: 1, port: 51600))
        #expect(try await respawn.value.sessionId == "s2")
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
struct PickyHostChildReleaserTests {
    private func listing(_ children: [(session: String, generation: Int)]) -> String {
        let entries = children.map { #"{"sessionId":"\#($0.session)","generation":\#($0.generation),"port":49000,"adopted":false}"# }.joined(separator: ",")
        return HostJSON.event("pickleDaemonList", #""commandId":"%ID%","children":[\#(entries)]"#)
    }

    /// Answers the Host's `listPickleDaemons` with `children`, and returns the release commands the client sent after it.
    private func release(sessionId: String, listed children: [(session: String, generation: Int)], answer: (PickyHostCommandEnvelope) -> String?) async throws -> [PickyHostCommandEnvelope] {
        let factory = FakeHostSocketFactory()
        let client = makeClient(factory: factory)
        let releaser = PickyHostChildReleaser(client: client)
        client.setEndpoint(PickyHostEndpoint(port: 51234))
        let socket = try #require(factory.sockets.first)
        socket.deliver(HostJSON.hello)

        let released = Task { await releaser.releaseChild(sessionId: sessionId) }
        try await waitUntil { socket.sent.count == 1 }
        let list = try #require(try socket.sentCommands().first)
        #expect(list.command == .listPickleDaemons)
        socket.deliver(listing(children).replacingOccurrences(of: "%ID%", with: list.id))
        // One release per matching child, each answered by `answer`.
        let matching = children.filter { $0.session == sessionId }.count
        for index in 0..<matching {
            try await waitUntil { socket.sent.count == 2 + index }
            let command = try #require(try socket.sentCommands().last)
            if let reply = answer(command) { socket.deliver(reply) }
        }
        await released.value
        return try socket.sentCommands().dropFirst().map { $0 }
    }

    @Test func releaseAsksTheHostWhichChildrenRunAndReleasesOnlyTheSessionsOwnGeneration() async throws {
        let commands = try await release(sessionId: "s1", listed: [("s1", 3), ("s2", 1)]) { command in
            HostJSON.released(commandId: command.id, sessionId: "s1", generation: 3)
        }
        #expect(commands.map(\.command) == [.releasePickleDaemon(sessionId: "s1", generation: 3)])
    }

    @Test func aSessionWithNoChildReleasesNothing() async throws {
        let commands = try await release(sessionId: "s1", listed: [("s2", 1)]) { _ in nil }
        #expect(commands.isEmpty)
    }

    @Test func releaseCountsAnAlreadyGoneOrReplacedChildAsAnswered() async throws {
        for code in ["pickleDaemonNotRunning", "pickleDaemonGenerationMismatch"] {
            // `release` returns only once the releaser did, so a swallowed error is what lets this finish.
            let commands = try await release(sessionId: "s1", listed: [("s1", 2)]) { command in
                HostJSON.error(commandId: command.id, code: code, message: "gone")
            }
            #expect(commands.map(\.command) == [.releasePickleDaemon(sessionId: "s1", generation: 2)])
        }
    }
}
