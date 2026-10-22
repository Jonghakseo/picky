//
//  PickyDockMoveFixturesTests.swift
//  PickyTests
//
//  `contracts/dock-layout/moves/*.json` hold, for layouts with hidden (archived) entries at the top, in the middle,
//  inside a group and at the bottom, every HUD index move with the anchor the app sends for it and the layout the
//  Mac app's former index primitives produced. The Host's anchored moves are checked against the same files in
//  `agentd/src/host/dock-layout-moves.test.ts`. Here the app's side is checked: the index-to-anchor translation and the
//  drag preview, so what the user sees between a drop and the Host's answer is what the Host then holds.
//

import Foundation
import Testing
@testable import Picky

private struct MoveFixture: Decodable {
    struct SessionMove: Decodable {
        struct Destination: Decodable {
            let kind: String
            let index: Int?
            let groupId: String?
            let memberIndex: Int?
        }
        let sessionId: String
        let destination: Destination
        let anchor: PickyDockSessionDestination
        let expected: [String]
        let label: String?

        var container: PickyDockContainer {
            destination.kind == "topLevel"
                ? .topLevel(index: destination.index ?? 0)
                : .group(id: destination.groupId ?? "", memberIndex: destination.memberIndex ?? 0)
        }
    }
    struct GroupMove: Decodable {
        let groupId: String
        let toTopLevelIndex: Int
        let anchor: PickyDockPlacement
        let expected: [String]
    }
    let layout: PickyDockLayout
    let sessionMoves: [SessionMove]
    let groupMoves: [GroupMove]
}

private func shape(_ layout: PickyDockLayout) -> [String] {
    layout.entries.map {
        switch $0 {
        case .session(let id): id
        case .group(let group): "\(group.id)[\(group.memberSessionIDs.joined(separator: ","))]"
        }
    }
}

struct PickyDockMoveFixturesTests {
    private func fixtures() throws -> [(name: String, fixture: MoveFixture)] {
        let urls = try fixtureURLs(in: "contracts/dock-layout/moves")
        return try urls.map { (name: $0.lastPathComponent, fixture: try JSONDecoder().decode(MoveFixture.self, from: Data(contentsOf: $0))) }
    }

    @Test func foldersAreCovered() throws {
        #expect(try fixtures().map(\.name) == ["adjacent-groups.json", "flat.json", "hidden-edges.json"])
    }

    @Test func everyIndexMoveTranslatesToTheAnchorTheHostIsGiven() throws {
        for (name, fixture) in try fixtures() {
            #expect(!fixture.sessionMoves.isEmpty)
            for move in fixture.sessionMoves {
                let anchor = PickyDockMoveAnchors.sessionDestination(layout: fixture.layout, sessionID: move.sessionId, destination: move.container)
                #expect(anchor == move.anchor, "\(name): \(move.sessionId) \(move.destination.kind) \(move.destination.index ?? move.destination.memberIndex ?? -99)")
            }
            for move in fixture.groupMoves {
                let anchor = PickyDockMoveAnchors.groupPlacement(layout: fixture.layout, groupID: move.groupId, toTopLevelIndex: move.toTopLevelIndex)
                #expect(anchor == move.anchor, "\(name): group \(move.groupId) to \(move.toTopLevelIndex)")
            }
        }
    }

    @Test func theDragPreviewPlacesEveryMoveWhereTheHostWill() throws {
        for (name, fixture) in try fixtures() {
            for move in fixture.sessionMoves {
                let label = "\(name): \(move.sessionId) \(move.destination.kind) \(move.destination.index ?? move.destination.memberIndex ?? -99)"
                let preview = PickyHUDDockRenderPolicy.placing(sessionID: move.sessionId, at: move.container, in: fixture.layout)
                #expect(shape(preview) == move.expected, "\(label)")
                // What the dock shows between a drop and the Host's answer is the stored anchor applied, not the index again.
                let committing = PickyHUDDockRenderPolicy.placing(sessionID: move.sessionId, destination: move.anchor, in: fixture.layout)
                #expect(shape(committing) == move.expected, "\(label) (anchored)")
            }
            for move in fixture.groupMoves {
                let preview = PickyHUDDockRenderPolicy.groupPreviewLayout(layout: fixture.layout, draggedGroupID: move.groupId, toTopLevelIndex: move.toTopLevelIndex)
                #expect(shape(preview) == move.expected, "\(name): group \(move.groupId) to \(move.toTopLevelIndex)")
                let committing = PickyHUDDockRenderPolicy.placing(groupID: move.groupId, placement: move.anchor, in: fixture.layout)
                #expect(shape(committing) == move.expected, "\(name): group \(move.groupId) to \(move.toTopLevelIndex) (anchored)")
            }
        }
    }

    @Test func aDropOntoAGroupThatIsGoneChangesNothing() {
        let layout = PickyDockLayout(entries: [.session(id: "a"), .session(id: "b")])
        #expect(PickyDockMoveAnchors.sessionDestination(layout: layout, sessionID: "a", destination: .group(id: "gone", memberIndex: 0)) == nil)
        #expect(PickyHUDDockRenderPolicy.placing(sessionID: "a", at: .group(id: "gone", memberIndex: 0), in: layout) == layout)
        #expect(PickyHUDDockRenderPolicy.placing(sessionID: "a", destination: .group(id: "gone", placement: .end), in: layout) == layout)
    }

    @Test func anAnchorThatIsGoneMeansTheEndOfTheContainer() {
        let layout = PickyDockLayout(entries: [.session(id: "a"), .session(id: "b"), .session(id: "c")])
        let moved = PickyHUDDockRenderPolicy.placing(sessionID: "a", destination: .topLevel(.before(anchorID: "vanished")), in: layout)
        #expect(shape(moved) == ["b", "c", "a"])
    }
}
