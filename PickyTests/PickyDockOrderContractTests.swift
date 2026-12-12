//
//  PickyDockOrderContractTests.swift
//  PickyTests
//
//  The phone lists Pickles in the Mac Dock's order. The gateway builds that order from the Host's dock layout
//  with a port of `PickyDockProjector.cycleSessionIDs` (agentd/src/gateway/dock-order.ts); the cases in
//  contracts/dock-order/ pin both. The TypeScript half is agentd/src/gateway/dock-order.test.ts.
//

import Foundation
import Testing
@testable import Picky

private struct PickyDockOrderFixture: Decodable {
    let layout: PickyDockLayout
    let activeSessionIds: [String]
    let cycleSessionIds: [String]
}

private let dockOrderFixtures = [
    "empty-layout.json",
    "groups-contiguous.json",
    "inactive-and-unplaced.json",
    "sessions-only.json",
]

struct PickyDockOrderContractTests {
    /// Every case in the folder runs here, so one added on the TypeScript side cannot slip past the app.
    @Test func everyDockOrderFixtureIsExercised() throws {
        let names = try fixtureURLs(in: "contracts/dock-order").map(\.lastPathComponent)
        #expect(names == dockOrderFixtures)
    }

    @Test(arguments: dockOrderFixtures)
    func cycleSessionIDsMatchesTheFixture(name: String) throws {
        let url = try #require(try fixtureURLs(in: "contracts/dock-order").first { $0.lastPathComponent == name }, "Missing fixture \(name)")
        let fixture = try JSONDecoder().decode(PickyDockOrderFixture.self, from: Data(contentsOf: url))
        let order = PickyDockProjector.cycleSessionIDs(layout: fixture.layout, activeSessionIDs: fixture.activeSessionIds)
        #expect(order == fixture.cycleSessionIds, "\(name)")
    }
}
