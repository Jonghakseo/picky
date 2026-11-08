//
//  PickyDockLayoutProtocolContractTests.swift
//  PickyTests
//
//  The Host's dock layout messages are defined in agentd/src/host/dock-layout-protocol.ts and pinned by one fixture per
//  message in contracts/dock-layout-protocol/. The TypeScript half is agentd/src/host/dock-layout-protocol.test.ts; this
//  is the Swift half: the bytes the app sends match the fixtures, and the snapshot the Host sends decodes.
//

import Foundation
import Testing
@testable import Picky

private let commandFixtures = [
    "add-dock-group-members.command.json",
    "create-dock-group.command.json",
    "move-dock-group.command.json",
    "move-dock-session.command.json",
    "remove-dock-group-members.command.json",
    "remove-dock-group.command.json",
    "rename-dock-group.command.json",
    "seed-dock-layout.command.json",
    "set-dock-group-collapsed-default.command.json",
    "set-dock-group-color.command.json",
]
private let eventFixtures = [
    "dock-layout-snapshot-for-command.event.json",
    "dock-layout-snapshot.event.json",
]

struct PickyDockLayoutProtocolContractTests {
    private func fixtureData(_ name: String) throws -> Data {
        let url = try #require(try fixtureURLs(in: "contracts/dock-layout-protocol").first { $0.lastPathComponent == name }, "Missing fixture \(name)")
        return try Data(contentsOf: url)
    }

    private func object(_ data: Data) throws -> NSDictionary {
        try #require(try JSONSerialization.jsonObject(with: data) as? NSDictionary)
    }

    /// Every fixture in the folder is covered here, so a message added on the TypeScript side cannot slip past the app.
    @Test func everyFixtureIsExercised() throws {
        let names = try fixtureURLs(in: "contracts/dock-layout-protocol").map(\.lastPathComponent)
        #expect(names == (commandFixtures + eventFixtures).sorted())
    }

    @Test func commandsTheAppBuildsMatchTheirFixtures() throws {
        let groupID = "7B1D2C3E-0000-4000-8000-000000000002"
        let releaseGroupID = "7B1D2C3E-0000-4000-8000-000000000001"
        let seedFixture = try object(fixtureData("seed-dock-layout.command.json"))
        let seedLayout = try JSONDecoder().decode(
            PickyDockLayout.self,
            from: JSONSerialization.data(withJSONObject: try #require(seedFixture["layout"]))
        )
        let built: [String: (id: String, intent: PickyDockLayoutIntent)] = [
            "seed-dock-layout.command.json": ("dock-cmd-seed-001", .seed(
                layout: seedLayout,
                expandAllGroups: true,
                legacyManualOrder: ["session-3", "session-2", "session-1"],
                appendOrder: ["session-4", "session-5"]
            )),
            "create-dock-group.command.json": ("dock-cmd-create-001", .createGroup(groupID: groupID, name: "Reviews", memberSessionIDs: ["session-1", "session-4"], colorRaw: 2)),
            "rename-dock-group.command.json": ("dock-cmd-rename-001", .renameGroup(groupID: groupID, name: "Reviews this week")),
            "set-dock-group-color.command.json": ("dock-cmd-color-001", .setGroupColor(groupID: groupID, colorRaw: 4)),
            "set-dock-group-collapsed-default.command.json": ("dock-cmd-collapsed-001", .setGroupCollapsedDefault(groupID: groupID, isCollapsed: true)),
            "remove-dock-group.command.json": ("dock-cmd-remove-001", .removeGroup(groupID: groupID)),
            "add-dock-group-members.command.json": ("dock-cmd-add-001", .addGroupMembers(groupID: releaseGroupID, sessionIDs: ["session-4", "session-5"])),
            "remove-dock-group-members.command.json": ("dock-cmd-ungroup-001", .removeGroupMembers(sessionIDs: ["session-2"])),
            "move-dock-session.command.json": ("dock-cmd-move-session-001", .moveSession(
                sessionID: "session-4",
                destination: .group(id: releaseGroupID, placement: .before(anchorID: "session-3"))
            )),
            "move-dock-group.command.json": ("dock-cmd-move-group-001", .moveGroup(groupID: releaseGroupID, placement: .after(anchorID: "session-1"))),
        ]
        #expect(Set(built.keys) == Set(commandFixtures))
        for (name, entry) in built {
            let encoded = try JSONEncoder.pickyAgentProtocolEncoder().encode(PickyCommandEnvelope.dockLayout(entry.intent, id: entry.id))
            #expect(try object(encoded) == object(fixtureData(name)), "\(name) differs from what the app sends")
        }
    }

    @Test(arguments: eventFixtures)
    func everySnapshotFixtureDecodes(name: String) throws {
        let envelope = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: fixtureData(name))
        guard case .dockLayoutSnapshot(let snapshot) = envelope.event else {
            Issue.record("\(name) did not decode as a dock layout snapshot")
            return
        }
        #expect(snapshot.revision >= 0)
    }

    @Test func aSnapshotCarriesTheFixtureValues() throws {
        let decoder = JSONDecoder.pickyAgentProtocolDecoder()
        let plain = try decoder.decode(PickyEventEnvelope.self, from: fixtureData("dock-layout-snapshot.event.json"))
        guard case .dockLayoutSnapshot(let snapshot) = plain.event else { Issue.record("not a snapshot"); return }
        #expect(snapshot.revision == 3)
        #expect(snapshot.seeded)
        #expect(snapshot.commandId == nil)
        #expect(snapshot.layout.groups.first?.isCollapsed == true)
        #expect(snapshot.layout.groups.first?.memberSessionIDs == ["session-2", "session-3"])

        let echo = try decoder.decode(PickyEventEnvelope.self, from: fixtureData("dock-layout-snapshot-for-command.event.json"))
        guard case .dockLayoutSnapshot(let answer) = echo.event else { Issue.record("not a snapshot"); return }
        #expect(answer.commandId == "dock-cmd-create-001")
        #expect(!answer.seeded)
        #expect(answer.layout == .empty)
    }
}
