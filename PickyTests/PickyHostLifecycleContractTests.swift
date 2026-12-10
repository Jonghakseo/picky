//
//  PickyHostLifecycleContractTests.swift
//  PickyTests
//
//  The Host's lifecycle commands (`hostStatus`, `stopHost`, `retireHost`) are the one part of the Host protocol a different build
//  speaks, so their shape is fixed across versions (docs/host-background-mode.md, "Lifecycle commands"). agentd defines them in
//  agentd/src/host/lifecycle-protocol.ts and pins one fixture per message in contracts/host-lifecycle/, which its own tests read;
//  this is the Swift half. Kept apart from contracts/host/ (PickyHostProtocolContractTests) because these fixtures also hold
//  messages of other protocol versions.
//

import Foundation
import Testing
@testable import Picky

private let lifecycleCommandFixtures = [
    "host-status.command.json",
    "host-status-other-version.command.json",
    "stop-host.command.json",
    "retire-host.command.json",
    "retire-host-other-version.command.json",
]
private let lifecycleEventFixtures = [
    "host-status-report.event.json",
    "host-stopping.event.json",
    "host-retiring.event.json",
    "error-not-supported.event.json",
    "error-host-run-mismatch.event.json",
    "host-status-report-retiring.event.json",
    "retire-host-idle-accepted.event.json",
]

struct PickyHostLifecycleContractTests {
    private func fixtureData(_ name: String) throws -> Data {
        let url = try #require(try fixtureURLs(in: "contracts/host-lifecycle").first { $0.lastPathComponent == name }, "Missing fixture \(name)")
        return try Data(contentsOf: url)
    }

    @Test func everyLifecycleFixtureIsExercised() throws {
        let names = Set(try fixtureURLs(in: "contracts/host-lifecycle").map(\.lastPathComponent))
        #expect(names == Set(lifecycleCommandFixtures + lifecycleEventFixtures))
    }

    /// A command of any protocol version reads, and the app writes it back byte for byte (apart from the id), the version included.
    @Test(arguments: lifecycleCommandFixtures)
    func commandRoundTripsThroughTheSwiftModel(name: String) throws {
        let fixture = try fixtureData(name)
        let envelope = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyHostCommandEnvelope.self, from: fixture)
        let encoded = try JSONEncoder.pickyAgentProtocolEncoder().encode(envelope)
        #expect(try normalized(encoded) == normalized(fixture), "\(name) does not round-trip through the Swift model")
    }

    @Test func theCommandsTheAppSendsMatchTheirFixtures() throws {
        let runId = "5d0c7b2e-3f1a-4c8e-9a51-1b2c3d4e5f60"
        let built: [String: PickyHostCommand] = [
            "host-status.command.json": .hostStatus,
            "stop-host.command.json": .stopHost(runId: runId),
            "retire-host.command.json": .retireHost(when: .idle, runId: nil),
        ]
        for (name, command) in built {
            let encoded = try JSONEncoder.pickyAgentProtocolEncoder().encode(PickyHostCommandEnvelope(command: command))
            #expect(try normalized(encoded) == normalized(fixtureData(name)), "\(name) differs from what the app sends")
        }
    }

    @Test func everyAnswerDecodesToItsEventAndAnswersItsCommand() throws {
        let decoder = JSONDecoder.pickyAgentProtocolDecoder()
        func envelope(_ name: String) throws -> PickyHostEventEnvelope {
            try decoder.decode(PickyHostEventEnvelope.self, from: fixtureData(name))
        }
        #expect(try envelope("host-status-report.event.json").event == .hostStatus(PickyHostStatusEvent(
            commandId: "cmd-host-status-1", buildId: "0.21.0+812.abc1234", lifetime: .background, pid: 4242,
            runId: "5d0c7b2e-3f1a-4c8e-9a51-1b2c3d4e5f60", retiring: false,
            work: PickyHostWork(runningPickles: 2, mainTurnRunning: false, runningTasks: 1)
        )))
        // A Host that finishes its work before it retires reports so, and whether it still adopts its daemons (added for U4).
        #expect(try envelope("host-status-report-retiring.event.json").event == .hostStatus(PickyHostStatusEvent(
            commandId: "cmd-host-status-2", buildId: "0.21.0+812.abc1234", lifetime: .background, pid: 4242,
            runId: "5d0c7b2e-3f1a-4c8e-9a51-1b2c3d4e5f60", retiring: true,
            work: PickyHostWork(runningPickles: 1, mainTurnRunning: false, runningTasks: 2), adopting: false
        )))
        #expect(try envelope("retire-host-idle-accepted.event.json").event == .hostRetiring(commandId: "cmd-retire-host-1", when: .idle))
        #expect(try envelope("host-stopping.event.json").event == .hostStopping(commandId: "cmd-stop-host-1"))
        #expect(try envelope("host-retiring.event.json").event == .hostRetiring(commandId: "cmd-retire-host-1", when: .now))
        // A lifecycle error's code is an open string: a code this app does not know still fails the command it answers.
        #expect(try envelope("error-not-supported.event.json").event == .error(PickyHostErrorEvent(
            code: .unknown("notSupported"), message: "This Host cannot finish its work before it retires; retire it now instead.",
            commandId: "cmd-retire-host-1"
        )))
        #expect(try envelope("error-host-run-mismatch.event.json").event.commandId == "cmd-retire-host-2")
    }

    /// The Host client completes `stopHost` with the Host's `hostStopping`.
    @Test @MainActor func theHostClientTakesHostStoppingAsTheAnswerToStopHost() async throws {
        let factory = LifecycleSocketFactory()
        var configuration = PickyHostClient.Configuration(token: "t")
        configuration.reconnectDelay = 0.01
        let client = PickyHostClient(configuration: configuration, socketFactory: factory)
        client.setEndpoint(PickyHostEndpoint(port: 51234))
        let socket = try #require(factory.sockets.first)
        socket.deliver(#"{"id":"h","protocolVersion":"2026-08-25","timestamp":"2026-12-10T07:00:00.000Z","type":"hello","serverName":"picky-host","supportedProtocolVersions":["2026-08-25"]}"#)
        let stop = Task { try await client.stopHost(runId: "r") }
        let deadline = Date().addingTimeInterval(2)
        while socket.sent.isEmpty, Date() < deadline { try await Task.sleep(nanoseconds: 5_000_000) }
        let sent = try #require(socket.sent.first)
        let id = try #require(try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyHostCommandEnvelope.self, from: Data(sent.utf8)).id as String?)
        let answer = String(decoding: try fixtureData("host-stopping.event.json"), as: UTF8.self).replacingOccurrences(of: "cmd-stop-host-1", with: id)
        socket.deliver(answer)
        try await stop.value
        #expect(!socket.cancelled)
    }

    private func normalized(_ data: Data) throws -> NSDictionary {
        var object = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
        object.removeValue(forKey: "id")
        object.removeValue(forKey: "timestamp")
        return object as NSDictionary
    }
}

private final class LifecycleSocket: PickyWebSocketTask, @unchecked Sendable {
    private let lock = NSLock()
    private let inbox = FakeWebSocketInbox()
    private var _sent: [String] = []
    private var _cancelled = false
    var sent: [String] { lock.withLock { _sent } }
    var cancelled: Bool { lock.withLock { _cancelled } }
    func deliver(_ json: String) { inbox.continuation.yield(.success(.string(json))) }
    func resume() {}
    func send(_ message: URLSessionWebSocketTask.Message) async throws {
        if case .string(let text) = message { lock.withLock { _sent.append(text) } }
    }
    func receive() async throws -> URLSessionWebSocketTask.Message { try await inbox.receive() }
    func cancel(with closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {
        lock.withLock { _cancelled = true }
        inbox.continuation.finish()
    }
}

private final class LifecycleSocketFactory: PickyWebSocketTaskMaking {
    private(set) var sockets: [LifecycleSocket] = []
    func makeWebSocketTask(url: URL, token: String) -> PickyWebSocketTask {
        let socket = LifecycleSocket()
        sockets.append(socket)
        return socket
    }
}
