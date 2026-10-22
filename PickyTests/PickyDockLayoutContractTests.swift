//
//  PickyDockLayoutContractTests.swift
//  PickyTests
//
//  The dock layout's JSON is the format the app writes under the `dockLayout` key of
//  settings.json and the Host stores in Host/dock-layout.json. The fixtures in
//  contracts/dock-layout/ pin it; the TypeScript half is agentd/src/host/dock-layout-policy.test.ts.
//  A change to the model or to the Host's schema that the other side does not follow fails here.
//

import Foundation
import Testing
@testable import Picky

private let dockLayoutFixtures = [
    "collapsed-group.json",
    "empty.json",
    "groups-with-members.json",
    "sessions-only.json",
]

struct PickyDockLayoutContractTests {
    private func fixtureData(_ name: String) throws -> Data {
        let url = try #require(try fixtureURLs(in: "contracts/dock-layout").first { $0.lastPathComponent == name }, "Missing fixture \(name)")
        return try Data(contentsOf: url)
    }

    /// Every fixture in the folder is covered here, so a shape added on the TypeScript side cannot slip past the app.
    @Test func everyDockLayoutFixtureIsExercised() throws {
        let names = try fixtureURLs(in: "contracts/dock-layout").map(\.lastPathComponent)
        #expect(names == dockLayoutFixtures)
    }

    @Test(arguments: dockLayoutFixtures)
    func fixtureDecodesAndEncodesBackToTheSameJSON(name: String) throws {
        let fixture = try fixtureData(name)
        let layout = try JSONDecoder().decode(PickyDockLayout.self, from: fixture)
        let encoded = try JSONEncoder().encode(layout)
        let expected = try JSONSerialization.jsonObject(with: fixture) as? NSDictionary
        let actual = try JSONSerialization.jsonObject(with: encoded) as? NSDictionary
        #expect(actual == expected, "\(name) does not round-trip through PickyDockLayout")
    }

    @Test func groupFixtureCarriesTheValuesTheHostMustPreserve() throws {
        let layout = try JSONDecoder().decode(PickyDockLayout.self, from: fixtureData("groups-with-members.json"))
        let group = try #require(layout.groups.first)
        #expect(group.name == "Release work")
        #expect(group.color == .blue)
        #expect(group.memberSessionIDs == ["session-2", "session-3"])
        #expect(group.isCollapsed == false)
        #expect(layout.groups.count == 2)
    }
}
