//
//  PickyDockGroupingTests.swift
//  PickyTests
//
//  Coverage for the layout-to-render projection that drives the Pickle dock rail with
//  user-created groups, and for the drop resolver. The rules that change the layout
//  live in the Host (agentd/src/host/dock-layout-policy.test.ts); the index-to-anchor
//  translation and the drag preview are pinned in PickyDockMoveFixturesTests.
//

import XCTest
@testable import Picky

final class PickyDockGroupingTests: XCTestCase {

    // MARK: - Projection

    func testProjectorEmitsOneTopLevelSlotPerGroupInDockOrder() {
        let layout = PickyDockLayout(entries: [
            .session(id: "s1"),
            .group(PickyDockGroup(id: "g1", name: "Web", color: .teal, memberSessionIDs: ["s2", "s3"])),
            .session(id: "s4")
        ])
        let projection = PickyDockProjector.project(
            layout: layout,
            visibleSessionIDs: ["s1", "s2", "s3", "s4"]
        )
        XCTAssertEqual(projection.items.count, 3)
        XCTAssertEqual(projection.slots.map(\.visibleIndex), [0, 1, 2])
        XCTAssertEqual(
            projection.slots.map(\.target),
            [
                .session(id: "s1", container: .topLevel(index: 0)),
                .group(id: "g1"),
                .session(id: "s4", container: .topLevel(index: 2)),
            ]
        )
    }

    func testExpandedGroupProjectsItsVisibleMembersInlineInPersistedOrder() {
        let layout = PickyDockLayout(entries: [
            .group(PickyDockGroup(id: "g1", name: "Web", color: .teal, memberSessionIDs: ["s2", "archived", "s1"], isCollapsed: false)),
            .session(id: "s3")
        ])
        let projection = PickyDockProjector.project(layout: layout, visibleSessionIDs: ["s1", "s2", "s3"])
        XCTAssertEqual(projection.items.count, 2)
        XCTAssertEqual(
            projection.slots.map(\.target),
            [
                .group(id: "g1"),
                // Member indices address the full stored list, archived members included.
                .session(id: "s2", container: .group(id: "g1", memberIndex: 0)),
                .session(id: "s1", container: .group(id: "g1", memberIndex: 2)),
                .session(id: "s3", container: .topLevel(index: 1)),
            ]
        )
        XCTAssertEqual(projection.visibleMemberIDs(inGroup: "g1"), ["s2", "s1"])
    }

    func testNumberShortcutsFollowVisibleRowsAndSkipCollapsedMembers() {
        let layout = PickyDockLayout(entries: [
            .session(id: "s1"),
            .group(PickyDockGroup(id: "closed", memberSessionIDs: ["hidden"])),
            .group(PickyDockGroup(id: "open", memberSessionIDs: ["s2", "s3"], isCollapsed: false)),
            .session(id: "s4"),
        ])
        let projection = PickyDockProjector.project(layout: layout, visibleSessionIDs: ["s1", "hidden", "s2", "s3", "s4"])

        XCTAssertEqual(projection.shortcutSessionIDs, ["s1", "s2", "s3", "s4"])
        XCTAssertEqual(projection.shortcutNumber(forSessionID: "s2"), 2)
        XCTAssertNil(projection.shortcutNumber(forSessionID: "hidden"))
        // The collapsed group's header stands in for its hidden member.
        XCTAssertEqual(projection.scrollTargetID(forSessionID: "hidden"), "group:closed")
        XCTAssertEqual(projection.scrollTargetID(forSessionID: "s3"), "session:s3")
    }

    func testProjectorAppendsBrandNewSessionsAtBottom() {
        let layout = PickyDockLayout(entries: [.session(id: "s1")])
        let projection = PickyDockProjector.project(layout: layout, visibleSessionIDs: ["s1", "s2"])
        XCTAssertEqual(projection.slots.compactMap(\.sessionID), ["s1", "s2"])
    }

    func testProjectorKeepsAGroupSlotWhenItsMembersAreNotVisible() {
        let layout = PickyDockLayout(entries: [
            .session(id: "s1"),
            .group(PickyDockGroup(id: "g1", name: "G", color: .teal, memberSessionIDs: ["archived"])),
            .session(id: "s2")
        ])
        let projection = PickyDockProjector.project(layout: layout, visibleSessionIDs: ["s1", "s2"])
        XCTAssertEqual(projection.slots.count, 3)
        XCTAssertEqual(projection.slots[1].target, .group(id: "g1"))
        XCTAssertEqual(projection.slots[1].visibleIndex, 1)
    }

    func testEmptyGroupKeepsItsHeaderSlot() {
        let layout = PickyDockLayout(entries: [
            .session(id: "s1"),
            .session(id: "s2"),
            .group(PickyDockGroup(id: "g3", memberSessionIDs: []))
        ])
        let projection = PickyDockProjector.project(layout: layout, visibleSessionIDs: ["s1", "s2"])
        XCTAssertEqual(projection.slots[2].visibleIndex, 2)
        XCTAssertEqual(projection.slots[2].target, .group(id: "g3"))
    }

    func testRenderItemsHaveStableIdentityAcrossTopLevelReorder() {
        let layout = PickyDockLayout(entries: [
            .session(id: "s1"),
            .group(PickyDockGroup(id: "g1", memberSessionIDs: ["s2"]))
        ])
        let before = PickyDockProjector.project(layout: layout, visibleSessionIDs: ["s1", "s2"])
        let reordered = PickyHUDDockRenderPolicy.groupPreviewLayout(layout: layout, draggedGroupID: "g1", toTopLevelIndex: 0)
        let after = PickyDockProjector.project(layout: reordered, visibleSessionIDs: ["s1", "s2"])

        XCTAssertEqual(before.items.map(\.stableID), ["session:s1", "group:g1"])
        XCTAssertEqual(after.items.map(\.stableID), ["group:g1", "session:s1"])
        XCTAssertEqual(PickyDockRenderItem.group(PickyDockGroup(id: "g1")).stableID, "group:g1")
    }

    func testCycleOrderChangesWhenTopLevelDockOrderIsReordered() {
        let layout = PickyDockLayout(entries: [
            .group(PickyDockGroup(id: "g", memberSessionIDs: ["b", "a"])),
            .session(id: "c")
        ])
        let activeSessionIDs = ["a", "b", "c", "new"]
        let before = PickyDockProjector.cycleSessionIDs(layout: layout, activeSessionIDs: activeSessionIDs)
        let reordered = PickyHUDDockRenderPolicy.groupPreviewLayout(layout: layout, draggedGroupID: "g", toTopLevelIndex: 1)
        let after = PickyDockProjector.cycleSessionIDs(layout: reordered, activeSessionIDs: activeSessionIDs)

        XCTAssertEqual(before, ["b", "a", "c", "new"])
        XCTAssertEqual(after, ["c", "b", "a", "new"])
    }

    func testScrollTargetUsesOwningFolderForGroupedActiveSession() {
        let layout = PickyDockLayout(entries: [
            .session(id: "s1"),
            .group(PickyDockGroup(id: "g1", memberSessionIDs: ["s2"]))
        ])
        let projection = PickyDockProjector.project(layout: layout, visibleSessionIDs: ["s1", "s2"])

        XCTAssertEqual(projection.scrollTargetID(forSessionID: "s1"), "session:s1")
        XCTAssertEqual(projection.scrollTargetID(forSessionID: "s2"), "group:g1")
    }

    func testHiddenArchivedMemberOrderingUsesFullMemberIndexPolicy() {
        let memberIDs = ["hidden1", "hidden2", "m1", "m2", "m3"]
        let activeIDs: Set<String> = ["m1", "m2", "m3"]
        let insertionIndex = PickyDockGroupMemberIndexPolicy.fullMemberIndex(
            forVisibleIndex: 3,
            memberSessionIDs: memberIDs,
            activeSessionIDs: activeIDs
        )
        XCTAssertEqual(insertionIndex, memberIDs.count)
        let layout = PickyDockLayout(entries: [
            .group(PickyDockGroup(id: "g1", memberSessionIDs: memberIDs)),
            .session(id: "loose")
        ])
        // Landing after the last stored member, hidden ones included, is the end of the group for the Host too.
        XCTAssertEqual(
            PickyDockMoveAnchors.sessionDestination(layout: layout, sessionID: "loose", destination: .group(id: "g1", memberIndex: insertionIndex)),
            .group(id: "g1", placement: .end)
        )
        let moved = PickyHUDDockRenderPolicy.placing(sessionID: "loose", at: .group(id: "g1", memberIndex: insertionIndex), in: layout)
        XCTAssertEqual(moved.group(withID: "g1")?.memberSessionIDs, memberIDs + ["loose"])
    }

    // MARK: - Color defaults

    func testNewGroupColorIsAnUnusedAccentAndNeverGray() {
        let draws = [0, 0.2, 0.4, 0.6, 0.8, 0.999]
        let fresh = Set(draws.map { PickyDockGroupColor.forNewGroup(existing: [], random: $0) })
        XCTAssertEqual(fresh, [.teal, .amber, .blue, .pink, .purple, .red])
        let used: [PickyDockGroupColor] = [.teal, .red, .gray]
        let picks = Set(draws.map { PickyDockGroupColor.forNewGroup(existing: used, random: $0) })
        XCTAssertEqual(picks, [.amber, .blue, .pink, .purple])
    }

    func testNewGroupColorFallsBackToTheLeastUsedAccent() {
        let existing: [PickyDockGroupColor] = [.teal, .amber, .blue, .pink, .purple, .red, .teal, .amber, .blue, .pink, .purple]
        XCTAssertEqual(PickyDockGroupColor.forNewGroup(existing: existing, random: 0.5), .red)
    }

    func testPaletteUsesNotionDisplayOrder() {
        XCTAssertEqual(
            PickyDockGroupColor.palette,
            [.gray, .amber, .teal, .blue, .purple, .pink, .red]
        )
    }

    // MARK: - Drag drop resolution (PickyDockDropResolver)

    func testFolderDropUsesFullMemberIndexWhenArchivedMembersPrecedeVisibleRows() {
        let layout = PickyDockLayout(entries: [
            .session(id: "loose"),
            .group(PickyDockGroup(id: "g", memberSessionIDs: ["archived", "active"]))
        ])
        let projection = PickyDockProjector.project(
            layout: layout,
            visibleSessionIDs: ["loose", "active"]
        )
        let slotCandidates = projection.slots.compactMap { slot -> PickyDockDropResolver.SlotCandidate? in
            guard let container = slot.container else { return nil }
            return .init(container: container, center: 0)
        }
        let group = try! XCTUnwrap(layout.group(withID: "g"))
        let groupCandidate = PickyDockDropResolver.EmptyGroupCandidate(
            groupID: group.id,
            memberIndex: PickyDockGroupMemberIndexPolicy.fullMemberIndex(
                forVisibleIndex: 0,
                memberSessionIDs: group.memberSessionIDs,
                activeSessionIDs: ["loose", "active"]
            ),
            center: 100
        )

        let destination = PickyDockDropResolver.resolveDropContainer(
            draggedSessionID: "loose",
            cursorAxis: 100,
            slotCandidates: slotCandidates,
            emptyGroupCandidates: [groupCandidate],
            layout: layout,
            slotPitch: 100,
            visibleSessionIDs: layout.allKnownSessionIDs
        )

        XCTAssertEqual(destination, .group(id: "g", memberIndex: 1))
        let moved = PickyHUDDockRenderPolicy.placing(sessionID: "loose", at: try! XCTUnwrap(destination), in: layout)
        XCTAssertEqual(moved.group(withID: "g")?.memberSessionIDs, ["archived", "loose", "active"])
    }

    func testDropInsideBottomFolderBoundsUsesTheFolderCandidate() {
        let layout = PickyDockLayout(entries: [
            .session(id: "loose"),
            .group(PickyDockGroup(id: "empty", memberSessionIDs: []))
        ])
        let projection = PickyDockProjector.project(layout: layout, visibleSessionIDs: ["loose"])
        let slotCandidates = projection.slots.compactMap { slot -> PickyDockDropResolver.SlotCandidate? in
            guard let container = slot.container else { return nil }
            return .init(container: container, center: 0)
        }

        let destination = PickyDockDropResolver.resolveDropContainer(
            draggedSessionID: "loose",
            cursorAxis: 127,
            slotCandidates: slotCandidates,
            emptyGroupCandidates: [.init(groupID: "empty", center: 100, halfExtent: 27)],
            layout: layout,
            slotPitch: 100,
            visibleSessionIDs: layout.allKnownSessionIDs
        )

        XCTAssertEqual(destination, .group(id: "empty", memberIndex: 0))
    }

    func testDragPastBottomFolderBoundsAppendsAtTopLevel() {
        let layout = PickyDockLayout(entries: [
            .session(id: "loose"),
            .group(PickyDockGroup(id: "empty", memberSessionIDs: []))
        ])

        let destination = PickyDockDropResolver.resolveDropContainer(
            draggedSessionID: "loose",
            cursorAxis: 128,
            slotCandidates: [.init(container: .topLevel(index: 0), center: 0)],
            emptyGroupCandidates: [.init(groupID: "empty", center: 100, halfExtent: 27)],
            layout: layout,
            slotPitch: 100,
            visibleSessionIDs: layout.allKnownSessionIDs
        )

        XCTAssertEqual(destination, .topLevel(index: 2))
    }

    /// When the last entry is an ungrouped session, dragging past it appends at
    /// the top level as before.
    func testDragPastBottomUngroupedSessionAppendsTopLevel() {
        let layout = PickyDockLayout(entries: [
            .session(id: "a"),
            .session(id: "b")
        ])
        let result = PickyDockDropResolver.resolveDropContainer(
            draggedSessionID: "a",
            cursorAxis: 180,
            slotCandidates: [
                .init(container: .topLevel(index: 0), center: 0),
                .init(container: .topLevel(index: 1), center: 100)
            ],
            emptyGroupCandidates: [],
            layout: layout,
            slotPitch: 100,
            visibleSessionIDs: layout.allKnownSessionIDs
        )
        XCTAssertEqual(result, .topLevel(index: 2))
    }

    func testDragPastTopFolderBoundsInsertsAtTopLevelZero() {
        let layout = PickyDockLayout(entries: [
            .group(PickyDockGroup(id: "g", memberSessionIDs: [])),
            .session(id: "b")
        ])
        let result = PickyDockDropResolver.resolveDropContainer(
            draggedSessionID: "b",
            cursorAxis: -45,
            slotCandidates: [.init(container: .topLevel(index: 1), center: 100)],
            emptyGroupCandidates: [.init(groupID: "g", center: 0, halfExtent: 27)],
            layout: layout,
            slotPitch: 100,
            visibleSessionIDs: layout.allKnownSessionIDs
        )
        XCTAssertEqual(result, .topLevel(index: 0))
    }

    /// Top escape still works when the first entry is an ungrouped session.
    func testDragAboveTopUngroupedSessionInsertsAtTopLevelZero() {
        let layout = PickyDockLayout(entries: [
            .session(id: "a"),
            .session(id: "b")
        ])
        let result = PickyDockDropResolver.resolveDropContainer(
            draggedSessionID: "b",
            cursorAxis: -80,
            slotCandidates: [
                .init(container: .topLevel(index: 0), center: 0),
                .init(container: .topLevel(index: 1), center: 100)
            ],
            emptyGroupCandidates: [],
            layout: layout,
            slotPitch: 100,
            visibleSessionIDs: layout.allKnownSessionIDs
        )
        XCTAssertEqual(result, .topLevel(index: 0))
    }

    // MARK: Hidden (archived) entries at the edges

    /// An archived Pickle keeps its place at the top level, so the first stored entry can be one the dock does not draw.
    /// The edge the pointer reaches is the first visible entry: here a folder, whose badge must still accept the drop.
    func testAHiddenFirstEntryDoesNotTurnADropOnTheTopFolderIntoAnEscape() {
        let layout = PickyDockLayout(entries: [
            .session(id: "hidden-top"),
            .group(PickyDockGroup(id: "g", memberSessionIDs: [])),
            .session(id: "b")
        ])
        let result = PickyDockDropResolver.resolveDropContainer(
            draggedSessionID: "b",
            cursorAxis: 20,
            slotCandidates: [.init(container: .topLevel(index: 2), center: 100)],
            emptyGroupCandidates: [.init(groupID: "g", center: 0, halfExtent: 27)],
            layout: layout,
            slotPitch: 100,
            visibleSessionIDs: ["b"]
        )
        XCTAssertEqual(result, .group(id: "g", memberIndex: 0))
    }

    func testAHiddenLastEntryDoesNotTurnADropOnTheBottomFolderIntoAnEscape() {
        let layout = PickyDockLayout(entries: [
            .session(id: "a"),
            .group(PickyDockGroup(id: "g", memberSessionIDs: [])),
            .session(id: "hidden-bottom")
        ])
        let result = PickyDockDropResolver.resolveDropContainer(
            draggedSessionID: "a",
            cursorAxis: 110,
            slotCandidates: [.init(container: .topLevel(index: 0), center: 0)],
            emptyGroupCandidates: [.init(groupID: "g", center: 100, halfExtent: 27)],
            layout: layout,
            slotPitch: 100,
            visibleSessionIDs: ["a"]
        )
        XCTAssertEqual(result, .group(id: "g", memberIndex: 0))
    }

    func testEscapingPastTheVisibleEdgesStillLandsAtTheTopAndBottomOfTheLayout() {
        let layout = PickyDockLayout(entries: [
            .session(id: "hidden-top"),
            .session(id: "a"),
            .session(id: "b"),
            .session(id: "hidden-bottom")
        ])
        let slots: [PickyDockDropResolver.SlotCandidate] = [
            .init(container: .topLevel(index: 1), center: 0),
            .init(container: .topLevel(index: 2), center: 100)
        ]
        func resolve(_ axis: CGFloat) -> PickyDockContainer? {
            PickyDockDropResolver.resolveDropContainer(
                draggedSessionID: "a",
                cursorAxis: axis,
                slotCandidates: slots,
                emptyGroupCandidates: [],
                layout: layout,
                slotPitch: 100,
                visibleSessionIDs: ["a", "b"]
            )
        }
        XCTAssertEqual(resolve(-80), .topLevel(index: 0))
        XCTAssertEqual(resolve(180), .topLevel(index: 4))
    }
}
