//
//  PickyHostProtocolContractTests.swift
//  PickyTests
//
//  The Host's wire protocol is defined in agentd/src/host/protocol.ts and pinned by one fixture per
//  message in contracts/host/. The TypeScript side validates the same files
//  (agentd/src/host/protocol.test.ts); this is the Swift half. A change to either side that the
//  other does not follow fails here.
//

import Foundation
import Testing
@testable import Picky

private let hostCommandFixtures = [
    "spawn-pickle-daemon.command.json",
    "release-pickle-daemon.command.json",
    "release-all-pickle-daemons.command.json",
    "list-pickle-daemons.command.json",
]
private let hostEventFixtures = [
    "hello.event.json",
    "pickle-daemon-spawned.event.json",
    "pickle-daemon-released.event.json",
    "all-pickle-daemons-released.event.json",
    "pickle-daemon-list.event.json",
    "pickle-daemon-exited.event.json",
    "error.event.json",
    "error-spawn-failed.event.json",
    "error-spawn-timeout.event.json",
]

struct PickyHostProtocolContractTests {
    private func fixtureData(_ name: String) throws -> Data {
        let url = try #require(try fixtureURLs(in: "contracts/host").first { $0.lastPathComponent == name }, "Missing fixture \(name)")
        return try Data(contentsOf: url)
    }

    /// Every fixture in the folder is covered here, so a message added on the TypeScript side cannot
    /// slip past the Swift client unnoticed.
    @Test func everyHostFixtureIsExercised() throws {
        let names = Set(try fixtureURLs(in: "contracts/host").map(\.lastPathComponent))
        #expect(names == Set(hostCommandFixtures + hostEventFixtures))
    }

    @Test(arguments: hostCommandFixtures)
    func commandEncodesToItsFixtureIgnoringIdAndTimestamp(name: String) throws {
        let fixture = try fixtureData(name)
        let envelope = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyHostCommandEnvelope.self, from: fixture)
        let encoded = try JSONEncoder.pickyAgentProtocolEncoder().encode(envelope)
        #expect(try normalized(encoded) == normalized(fixture), "\(name) does not round-trip through the Swift model")
    }

    /// The app builds a command from values, not from a fixture; the bytes it sends must match too.
    @Test func commandsTheAppBuildsMatchTheirFixtures() throws {
        let built: [String: PickyHostCommand] = [
            "spawn-pickle-daemon.command.json": .spawnPickleDaemon(
                sessionId: "session-1",
                cwd: "/Users/example/work/picky",
                launch: PickyChildDaemonLaunch(
                    piCodingAgentDir: "/Users/example/.pi/agent",
                    piBinaryPath: "/usr/local/bin/pi",
                    archivedPickleAutoDelete: false,
                    pickleModel: "anthropic/claude-sonnet",
                    pickleThinkingLevel: "high"
                )
            ),
            "release-pickle-daemon.command.json": .releasePickleDaemon(sessionId: "session-1", generation: 2),
            "release-all-pickle-daemons.command.json": .releaseAllPickleDaemons,
            "list-pickle-daemons.command.json": .listPickleDaemons,
        ]
        #expect(Set(built.keys) == Set(hostCommandFixtures))
        for (name, command) in built {
            let encoded = try JSONEncoder.pickyAgentProtocolEncoder().encode(PickyHostCommandEnvelope(command: command))
            #expect(try normalized(encoded) == normalized(fixtureData(name)), "\(name) differs from what the app sends")
        }
    }

    @Test func aLaunchWithoutOptionalFieldsOmitsThemFromTheWire() throws {
        let launch = PickyChildDaemonLaunch(piCodingAgentDir: "/pi", archivedPickleAutoDelete: true)
        let envelope = PickyHostCommandEnvelope(command: .spawnPickleDaemon(sessionId: "s", cwd: "/w", launch: launch))
        let object = try #require(JSONSerialization.jsonObject(with: JSONEncoder.pickyAgentProtocolEncoder().encode(envelope)) as? [String: Any])
        let wireLaunch = try #require(object["launch"] as? [String: Any])
        #expect(Set(wireLaunch.keys) == ["piCodingAgentDir", "archivedPickleAutoDelete"])
    }

    @Test(arguments: hostEventFixtures)
    func everyHostEventFixtureDecodes(name: String) throws {
        let envelope = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyHostEventEnvelope.self, from: fixtureData(name))
        #expect(envelope.protocolVersion == pickyAgentProtocolVersion)
        if case .unknown(let type) = envelope.event { Issue.record("\(name) decoded as unknown event \(type)") }
    }

    @Test func eventsCarryTheFixtureValues() throws {
        let decoder = JSONDecoder.pickyAgentProtocolDecoder()
        func event(_ name: String) throws -> PickyHostEvent {
            try decoder.decode(PickyHostEventEnvelope.self, from: fixtureData(name)).event
        }
        #expect(try event("hello.event.json") == .hello(serverName: "picky-host", supportedProtocolVersions: ["2026-08-25"]))
        #expect(try event("pickle-daemon-spawned.event.json") == .pickleDaemonSpawned(
            PickyHostSpawnedEvent(commandId: "host-cmd-spawn-001", sessionId: "session-1", generation: 2, port: 51234)
        ))
        #expect(try event("pickle-daemon-released.event.json") == .pickleDaemonReleased(
            PickyHostReleasedEvent(commandId: "host-cmd-release-001", sessionId: "session-1", generation: 2)
        ))
        #expect(try event("all-pickle-daemons-released.event.json") == .allPickleDaemonsReleased(
            PickyHostAllReleasedEvent(commandId: "host-cmd-release-all-001", released: [
                PickyHostReleasedDaemon(sessionId: "session-1", generation: 2),
                PickyHostReleasedDaemon(sessionId: "session-2", generation: 1),
            ])
        ))
        #expect(try event("pickle-daemon-list.event.json") == .pickleDaemonList(
            PickyHostDaemonListEvent(
                commandId: "host-cmd-list-001",
                primary: PickyHostPrimaryInfo(pid: 4100, port: 17631),
                children: [
                    PickyHostDaemonListEntry(sessionId: "session-1", generation: 2, port: 51234, adopted: false),
                    PickyHostDaemonListEntry(sessionId: "session-2", generation: 1, port: 51240, adopted: true),
                ]
            )
        ))
        #expect(try event("pickle-daemon-exited.event.json") == .pickleDaemonExited(
            PickyHostDaemonExitedEvent(sessionId: "session-1", generation: 2, exitCode: 0, signal: nil, requested: true)
        ))
        #expect(try event("error.event.json") == .error(
            PickyHostErrorEvent(
                code: .pickleDaemonGenerationMismatch,
                message: "Child daemon for session-1 is generation 3, not 2.",
                commandId: "host-cmd-release-001"
            )
        ))
        // The structured details of a failed spawn: the Swift side maps from these, not from the message.
        #expect(try event("error-spawn-failed.event.json") == .error(
            PickyHostErrorEvent(
                code: .pickleDaemonSpawnFailed,
                message: "Child daemon for session-1 exited before it was ready (code 7).",
                commandId: "host-cmd-spawn-001",
                exitCode: 7
            )
        ))
        #expect(try event("error-spawn-timeout.event.json") == .error(
            PickyHostErrorEvent(
                code: .pickleDaemonSpawnTimeout,
                message: "Child daemon for session-1 was not ready within 30s.",
                commandId: "host-cmd-spawn-001",
                timeoutSeconds: 30
            )
        ))
    }

    @Test func answersCarryTheCommandTheyAnswer() throws {
        let decoder = JSONDecoder.pickyAgentProtocolDecoder()
        let answered = [
            ("pickle-daemon-spawned.event.json", "host-cmd-spawn-001"),
            ("pickle-daemon-released.event.json", "host-cmd-release-001"),
            ("all-pickle-daemons-released.event.json", "host-cmd-release-all-001"),
            ("pickle-daemon-list.event.json", "host-cmd-list-001"),
            ("error.event.json", "host-cmd-release-001"),
            ("error-spawn-failed.event.json", "host-cmd-spawn-001"),
            ("error-spawn-timeout.event.json", "host-cmd-spawn-001"),
        ]
        for (name, commandId) in answered {
            #expect(try decoder.decode(PickyHostEventEnvelope.self, from: fixtureData(name)).event.commandId == commandId, "\(name)")
        }
        for name in ["hello.event.json", "pickle-daemon-exited.event.json"] {
            #expect(try decoder.decode(PickyHostEventEnvelope.self, from: fixtureData(name)).event.commandId == nil, "\(name)")
        }
    }

    @Test func anUnknownEventTypeOrErrorCodeDoesNotBreakDecoding() throws {
        let decoder = JSONDecoder.pickyAgentProtocolDecoder()
        let future = Data(#"{"id":"e","protocolVersion":"2026-08-25","timestamp":"2026-05-01T00:00:00.000Z","type":"hostMetrics","load":1}"#.utf8)
        #expect(try decoder.decode(PickyHostEventEnvelope.self, from: future).event == .unknown(type: "hostMetrics"))
        let newCode = Data(#"{"id":"e","protocolVersion":"2026-08-25","timestamp":"2026-05-01T00:00:00.000Z","type":"error","code":"somethingNew","message":"m","commandId":"c"}"#.utf8)
        let error = try decoder.decode(PickyHostEventEnvelope.self, from: newCode).event
        #expect(error == .error(PickyHostErrorEvent(code: .unknown("somethingNew"), message: "m", commandId: "c")))
        #expect(error.commandId == "c")
    }

    /// The JSON object without the fields that legitimately differ between two sends.
    private func normalized(_ data: Data) throws -> NSDictionary {
        var object = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
        object.removeValue(forKey: "id")
        object.removeValue(forKey: "timestamp")
        return object as NSDictionary
    }
}
