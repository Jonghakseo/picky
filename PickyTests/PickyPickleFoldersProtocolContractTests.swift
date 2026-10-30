//
//  PickyPickleFoldersProtocolContractTests.swift
//  PickyTests
//
//  The Host's Pickle folder messages are defined in agentd/src/host/pickle-folders-protocol.ts and pinned by one
//  fixture per message in contracts/pickle-folders-protocol/. The TypeScript half is
//  agentd/src/host/pickle-folders-protocol.test.ts; this is the Swift half: the bytes the app sends match the
//  fixtures, and the snapshot the Host sends decodes.
//

import Foundation
import Testing
@testable import Picky

private let commandFixtures = [
    "forget-frequent-pickle-folder.command.json",
    "pin-pickle-folder.command.json",
    "record-pickle-folder.command.json",
    "remove-recent-pickle-folder.command.json",
    "reorder-pinned-pickle-folders.command.json",
    "seed-pickle-folders.command.json",
    "unpin-pickle-folder.command.json",
]
private let eventFixtures = [
    "pickle-folders-snapshot-for-command.event.json",
    "pickle-folders-snapshot.event.json",
]

struct PickyPickleFoldersProtocolContractTests {
    private func fixtureData(_ name: String) throws -> Data {
        let url = try #require(try fixtureURLs(in: "contracts/pickle-folders-protocol").first { $0.lastPathComponent == name }, "Missing fixture \(name)")
        return try Data(contentsOf: url)
    }

    private func object(_ data: Data) throws -> NSDictionary {
        try #require(try JSONSerialization.jsonObject(with: data) as? NSDictionary)
    }

    /// Every fixture in the folder is covered here, so a message added on the TypeScript side cannot slip past the app.
    @Test func everyFixtureIsExercised() throws {
        let names = try fixtureURLs(in: "contracts/pickle-folders-protocol").map(\.lastPathComponent)
        #expect(names == (commandFixtures + eventFixtures).sorted())
    }

    @Test func commandsTheAppBuildsMatchTheirFixtures() throws {
        let built: [String: (id: String, intent: PickyPickleFoldersIntent)] = [
            "seed-pickle-folders.command.json": ("folders-cmd-seed-001", .seed(
                pinned: ["/Users/example/work/picky", "/Users/example/work/site"],
                recent: ["/Users/example/scratch", "/tmp/demo"]
            )),
            "record-pickle-folder.command.json": ("folders-cmd-record-001", .record(cwd: "/Users/example/work/picky")),
            "remove-recent-pickle-folder.command.json": ("folders-cmd-remove-001", .removeRecent(cwd: "/tmp/demo")),
            "forget-frequent-pickle-folder.command.json": ("folders-cmd-forget-frequent-001", .forgetFrequent(cwd: "/Users/example/work/site")),
            "pin-pickle-folder.command.json": ("folders-cmd-pin-001", .pin(cwd: "/Users/example/scratch")),
            "unpin-pickle-folder.command.json": ("folders-cmd-unpin-001", .unpin(cwd: "/Users/example/work/site")),
            "reorder-pinned-pickle-folders.command.json": ("folders-cmd-reorder-001", .reorderPinned(cwds: ["/Users/example/work/site", "/Users/example/work/picky"])),
        ]
        #expect(Set(built.keys) == Set(commandFixtures))
        for (name, entry) in built {
            let encoded = try JSONEncoder.pickyAgentProtocolEncoder().encode(PickyCommandEnvelope.pickleFolders(entry.intent, id: entry.id))
            #expect(try object(encoded) == object(fixtureData(name)), "\(name) differs from what the app sends")
        }
    }

    @Test func aSnapshotCarriesTheFixtureValues() throws {
        let decoder = JSONDecoder.pickyAgentProtocolDecoder()
        let plain = try decoder.decode(PickyEventEnvelope.self, from: fixtureData("pickle-folders-snapshot.event.json"))
        guard case .pickleFoldersSnapshot(let snapshot) = plain.event else { Issue.record("not a snapshot"); return }
        #expect(snapshot.revision == 4)
        #expect(snapshot.seeded)
        #expect(snapshot.commandId == nil)
        #expect(snapshot.pinned == ["/Users/example/work/picky"])
        #expect(snapshot.recent == ["/Users/example/scratch", "/tmp/demo"])
        #expect(snapshot.frequent == ["/Users/example/work/site", "/Users/example/scratch"])

        let echo = try decoder.decode(PickyEventEnvelope.self, from: fixtureData("pickle-folders-snapshot-for-command.event.json"))
        guard case .pickleFoldersSnapshot(let answer) = echo.event else { Issue.record("not a snapshot"); return }
        #expect(answer.commandId == "folders-cmd-pin-001")
        #expect(!answer.seeded)
        #expect(answer.pinned.isEmpty && answer.recent.isEmpty)
    }
}
