//
//  PickyReviewTimelineTests.swift
//  PickyTests
//
//  The review sidebar's timeline replaces the Uncommitted / Whole Branch /
//  By Commit switch, so every run of rows must ask for the scope the old
//  switch would have shown, and the branch picker must keep dozens of local
//  branches out of the way until the reviewer searches.
//

import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyReviewTimelineTests {
    private static func commit(_ hash: String, inBase: Bool = false) -> PickyReviewCommit {
        PickyReviewCommit(hash: hash, shortHash: String(hash.prefix(4)), subject: hash, author: "Picky", date: Date(timeIntervalSince1970: 1_775_000_000), isInBase: inBase)
    }

    private static let history = [commit("c3"), commit("c2"), commit("c1", inBase: true)]

    private static func timeline(workingTree: Bool = true, baseRef: String? = "origin/main") -> PickyReviewTimeline {
        PickyReviewTimelinePolicy.timeline(commits: history, includesWorkingTree: workingTree, workingTree: nil, baseRef: baseRef)
    }

    @Test func runsOfRowsAskForTheScopesTheOldSwitchShowed() {
        let timeline = Self.timeline()
        #expect(timeline.nodes.map(\.id) == [PickyReviewTimelineNode.workingTreeID, "c3", "c2"])
        #expect(timeline.baseRef == "origin/main")

        let cases: [(ClosedRange<Int>, PickyReviewScope)] = [
            (0...0, .uncommitted),
            (0...2, .branch),
            (0...1, .range(from: "c3", to: nil)),
            (1...1, .commit("c3")),
            (1...2, .range(from: "c2", to: "c3")),
        ]
        for (rows, scope) in cases {
            #expect(PickyReviewTimelinePolicy.scope(for: rows, in: timeline) == scope)
            #expect(PickyReviewTimelinePolicy.selection(for: scope, in: timeline) == rows)
        }
    }

    @Test func withoutABaseTheRecentHistoryIsListedAndAWholeRunIsNotTheBranchScope() {
        let timeline = Self.timeline(baseRef: nil)
        #expect(timeline.nodes.map(\.id) == [PickyReviewTimelineNode.workingTreeID, "c3", "c2", "c1"])
        #expect(PickyReviewTimelinePolicy.scope(for: 0...3, in: timeline) == .range(from: "c1", to: nil))
        #expect(PickyReviewTimelinePolicy.selection(for: .branch, in: timeline) == 0...0)
    }

    @Test func anotherBranchHasNoWorkingTreeAndOpensOnItsNewCommits() {
        let timeline = Self.timeline(workingTree: false)
        #expect(timeline.nodes.map(\.id) == ["c3", "c2"])
        #expect(PickyReviewTimelinePolicy.defaultRows(in: timeline) == 0...1)
        #expect(PickyReviewTimelinePolicy.scope(for: 0...1, in: timeline) == .range(from: "c2", to: "c3"))
        #expect(PickyReviewTimelinePolicy.selection(for: .uncommitted, in: timeline) == nil)
    }

    @Test func aHistoryCutOffAtTheCapDoesNotClaimToBeTheWholeBranch() {
        let cut = (0..<PickyReviewGitService.maxListedCommits).map { Self.commit("n\($0)") }
        let timeline = PickyReviewTimelinePolicy.timeline(commits: cut, includesWorkingTree: true, workingTree: nil, baseRef: "origin/main")
        #expect(timeline.isTruncated)
        #expect(timeline.baseRef == nil)
        let oldest = cut[cut.count - 1].hash
        #expect(PickyReviewTimelinePolicy.scope(for: 0...cut.count, in: timeline) == .range(from: oldest, to: nil))
        // The whole-branch diff covers every listed row, so the highlight does too.
        #expect(PickyReviewTimelinePolicy.selection(for: .branch, in: timeline) == 0...cut.count)

        // Reaching a commit the base has means the whole branch was listed.
        let reached = Array(cut.dropLast()) + [Self.commit("old", inBase: true)]
        #expect(PickyReviewTimelinePolicy.timeline(commits: reached, includesWorkingTree: true, workingTree: nil, baseRef: "origin/main").isTruncated == false)
    }

    @Test func arrowsMoveOneRowAndShiftArrowsMoveTheEndAwayFromTheAnchor() {
        let plain = PickyReviewTimelinePolicy.moved(1...1, anchor: 1, by: 1, extending: false, count: 4)
        #expect(plain.rows == 2...2)

        let grown = PickyReviewTimelinePolicy.moved(1...1, anchor: 1, by: 1, extending: true, count: 4)
        #expect(grown.rows == 1...2)
        let further = PickyReviewTimelinePolicy.moved(grown.rows, anchor: grown.anchor, by: 1, extending: true, count: 4)
        #expect(further.rows == 1...3)
        let back = PickyReviewTimelinePolicy.moved(further.rows, anchor: further.anchor, by: -1, extending: true, count: 4)
        #expect(back.rows == 1...2)
        // Past the anchor the run grows the other way, and never past the ends.
        let flipped = PickyReviewTimelinePolicy.moved(1...1, anchor: 1, by: -1, extending: true, count: 4)
        #expect(flipped.rows == 0...1)
        #expect(PickyReviewTimelinePolicy.moved(0...0, anchor: 0, by: -1, extending: false, count: 4).rows == 0...0)
    }

    @Test func aDraggedCommitAreaHeightKeepsRoomForTheFileTreeAndIsRestoredInTheNextWindow() {
        let policy = PickyReviewTimelineHeightPolicy.self
        #expect(policy.height(10, sidebarHeight: 800) == policy.minimumHeight)
        #expect(policy.height(700, sidebarHeight: 800) == 800 - policy.minimumFileTreeHeight)
        #expect(policy.height(300, sidebarHeight: 800) == 300)

        var saved: CGFloat?
        let preference = PickyReviewLayoutPreference(
            load: { .unified }, save: { _ in },
            loadTimelineHeight: { saved }, saveTimelineHeight: { saved = $0 }
        )
        let context = PickyReviewSessionContext(sessionID: "s", title: "Pickle", cwd: "/repo", isRunning: { false }, send: { _ in })
        PickyReviewStore(context: context, layoutPreference: preference).setTimelineHeight(300)
        #expect(PickyReviewStore(context: context, layoutPreference: preference).timelineHeight == 300)

        // Double-clicking the divider fits the commits again, in later windows too.
        PickyReviewStore(context: context, layoutPreference: preference).setTimelineHeight(nil)
        #expect(PickyReviewStore(context: context, layoutPreference: preference).timelineHeight == nil)
    }

    // MARK: Branch picker

    private static func branch(_ name: String, daysAgo: Double, worktree: String? = nil) -> PickyReviewBranch {
        PickyReviewBranch(name: name, tipCommit: name, committerDate: Date(timeIntervalSince1970: 1_775_000_000 - daysAgo * 86_400), worktreePath: worktree)
    }

    private static let branches: [PickyReviewBranch] = [
        branch("feature/current", daysAgo: 0, worktree: "/work/current"),
        branch("feature/ink", daysAgo: 1, worktree: "/work/ink"),
    ] + (0..<12).map { branch("chore/old-\($0)", daysAgo: Double(2 + $0)) } + [
        branch("main", daysAgo: 30, worktree: "/work/main"),
    ]

    @Test func aDetachedHeadStillHasARowForThisPickle() {
        let content = PickyReviewBranchPickerPolicy.content(
            branches: Self.branches, currentBranch: "a1b2c3d", baseRef: "origin/main", pinned: [], otherPickles: [], query: ""
        )
        #expect(content.sections.first?.0 == .thisPickle)
        #expect(content.sections.first?.1.map(\.branch.name) == ["a1b2c3d"])
        #expect(content.rows.filter { $0.branch.name != "a1b2c3d" }.count + content.hiddenCount == Self.branches.count)
    }

    @Test func dozensOfBranchesStayHiddenUntilTheReviewerSearches() {
        let content = PickyReviewBranchPickerPolicy.content(
            branches: Self.branches,
            currentBranch: "feature/current",
            baseRef: "origin/main",
            pinned: ["chore/old-9"],
            otherPickles: [PickyReviewPickleFolder(title: "Ink fix", cwd: "/work/ink/app")],
            query: ""
        )
        #expect(content.sections.map(\.0) == [.thisPickle, .otherPickles, .pinned, .recent])
        #expect(content.sections[1].1.map(\.detail) == [.pickle("Ink fix")])
        #expect(content.sections[2].1.map(\.branch.name) == ["chore/old-9", "main"])
        #expect(content.sections[2].1.map(\.detail).last == .base)
        #expect(content.sections[3].1.count == PickyReviewBranchPickerPolicy.recentLimit)
        #expect(content.rows.count + content.hiddenCount == Self.branches.count)

        let search = PickyReviewBranchPickerPolicy.content(
            branches: Self.branches, currentBranch: "feature/current", baseRef: "origin/main",
            pinned: [], otherPickles: [PickyReviewPickleFolder(title: "Ink fix", cwd: "/work/ink")], query: "INK"
        )
        #expect(search.sections.map(\.0) == [.results(total: 1)])
        #expect(search.rows.map(\.branch.name) == ["feature/ink"])
        #expect(search.hiddenCount == 0)
    }
}
