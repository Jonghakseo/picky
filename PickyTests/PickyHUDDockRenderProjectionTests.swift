//
//  PickyHUDDockRenderProjectionTests.swift
//  PickyTests
//

import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyHUDDockRenderProjectionTests {
    private func session(_ id: String) -> PickyHUDDockSession {
        PickyHUDDockSession(session: PickySessionCard.fromAgentSession(PickyAgentSession(
            id: id, title: id, status: .completed, cwd: "/fixture", createdAt: Date(timeIntervalSince1970: 0),
            updatedAt: Date(timeIntervalSince1970: 0), lastSummary: nil, logs: [], tools: [], artifacts: [], changedFiles: [])))
    }

    private func inputs(
        layout: PickyDockLayout,
        visible: [String],
        draggingSessionID: String? = nil,
        pendingDropContainer: PickyDockContainer? = nil,
        draggingGroupID: String? = nil,
        pendingGroupTopLevelIndex: Int? = nil
    ) -> PickyHUDDockRenderProjection.Inputs {
        .init(
            layout: layout,
            baseProjection: PickyDockProjector.project(layout: layout, visibleSessionIDs: visible),
            sessions: visible.map(session),
            draggingSessionID: draggingSessionID,
            pendingDropContainer: pendingDropContainer,
            draggingGroupID: draggingGroupID,
            pendingGroupTopLevelIndex: pendingGroupTopLevelIndex
        )
    }

    /// The rail asks one cache for every row of every body. A drag that moves
    /// to another slot, or ends, must change the answer.
    @Test func cachedProjectionFollowsTheDragInFlight() {
        let layout = PickyDockLayout(entries: [
            .session(id: "a"),
            .group(PickyDockGroup(id: "g", memberSessionIDs: ["m1", "archived", "m2"], isCollapsed: false)),
            .session(id: "b"),
        ])
        let visible = ["a", "m1", "m2", "b"]
        let cache = PickyHUDDockRenderProjectionCache()

        let resting = cache.value(for: inputs(layout: layout, visible: visible))
        #expect(resting.projection.shortcutSessionIDs == ["a", "m1", "m2", "b"])

        let intoGroup = cache.value(for: inputs(
            layout: layout, visible: visible,
            draggingSessionID: "a", pendingDropContainer: .group(id: "g", memberIndex: 3)
        ))
        #expect(intoGroup.projection.shortcutSessionIDs == ["m1", "m2", "a", "b"])
        #expect(intoGroup.shortcutNumbers == ["m1": 1, "m2": 2, "a": 3, "b": 4])

        let toTheEnd = cache.value(for: inputs(
            layout: layout, visible: visible,
            draggingSessionID: "a", pendingDropContainer: .topLevel(index: 2)
        ))
        #expect(toTheEnd.projection.shortcutSessionIDs == ["m1", "m2", "b", "a"])

        let groupMoved = cache.value(for: inputs(
            layout: layout, visible: visible,
            draggingGroupID: "g", pendingGroupTopLevelIndex: 0
        ))
        #expect(groupMoved.projection.shortcutSessionIDs == ["m1", "m2", "a", "b"])

        #expect(cache.value(for: inputs(layout: layout, visible: visible)) == resting)
    }

    @Test func dragPreviewsKeepWorktreeSlotsWithoutAssigningShortcuts() {
        let layout = PickyDockLayout(entries: [
            .session(id: "a"), .group(PickyDockGroup(id: "g", memberSessionIDs: ["b"], isCollapsed: false)),
        ])
        let visible = ["a", "b"]
        let requests = [
            PickyDockWorktree(id: "pending", repository: "repo", groupID: "g", started: .distantPast),
            PickyDockWorktree(id: "failed", repository: "other", groupID: nil, started: .distantPast, failed: true),
        ]
        for var drag in [
            inputs(layout: layout, visible: visible, draggingSessionID: "a", pendingDropContainer: .topLevel(index: 1)),
            inputs(layout: layout, visible: visible, draggingGroupID: "g", pendingGroupTopLevelIndex: 0),
        ] {
            drag.baseProjection = PickyDockProjector.project(layout: layout, visibleSessionIDs: visible, worktrees: requests)
            let preview = PickyHUDDockRenderProjection.resolve(drag)
            #expect(preview.projection.slots.compactMap(\.sessionID) == ["b", "pending", "a", "failed"])
            #expect(preview.projection.worktrees == requests)
            #expect(preview.shortcutNumbers == ["b": 1, "a": 2])
        }
    }

    /// Rows read their `⌘` number from the dictionary; it has to be the number
    /// the projection itself gives, including none past nine and none inside a
    /// collapsed group.
    @Test func shortcutNumbersMatchTheProjection() {
        let loose = (1...11).map { "s\($0)" }
        let layout = PickyDockLayout(entries: [
            .group(PickyDockGroup(id: "closed", memberSessionIDs: ["hidden"], isCollapsed: true)),
        ] + loose.map { .session(id: $0) })
        let visible = ["hidden"] + loose

        let resolved = PickyHUDDockRenderProjection.resolve(inputs(layout: layout, visible: visible))

        for id in visible {
            #expect(resolved.shortcutNumbers[id] == resolved.projection.shortcutNumber(forSessionID: id), "\(id)")
        }
        #expect(resolved.shortcutNumbers["s9"] == 9)
        #expect(resolved.shortcutNumbers["s10"] == nil)
        #expect(resolved.shortcutNumbers["hidden"] == nil)
    }
}
