//
//  PickyReviewContextExpansionTests.swift
//  PickyTests
//
//  Revealing the unchanged lines a diff hides above, between, and below its
//  hunks, as the Changes viewer shows them after the reviewer clicks ↑, ↓, or ↕.
//

import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyReviewContextExpansionTests {
    /// 60 lines on the new side. Lines 1 and 2 are new (old line 1 removed); the rest moved down by one.
    private static let newLines = (1...60).map { "line \($0)" }

    private static func ctx(_ new: Int) -> PickyReviewDiffLine {
        PickyReviewDiffLine(kind: .context, oldNumber: new - 1, newNumber: new, text: newLines[new - 1])
    }

    /// Hunk A changes the top (new 1–5), hunk B sits at new 26–31, hunk C at new 35–41.
    /// Gaps: 6–25 above B (20 lines), 32–34 above C (3 lines), 42–60 below C.
    private static let file = PickyReviewFileDiff(path: "Sources/App.swift", status: .modified, hunks: [
        PickyReviewHunk(header: "@@ -1,4 +1,5 @@", lines: [
            PickyReviewDiffLine(kind: .deletion, oldNumber: 1, newNumber: 0, text: "old line 1"),
            PickyReviewDiffLine(kind: .addition, oldNumber: 0, newNumber: 1, text: newLines[0]),
            PickyReviewDiffLine(kind: .addition, oldNumber: 0, newNumber: 2, text: newLines[1]),
            ctx(3), ctx(4), ctx(5),
        ]),
        PickyReviewHunk(header: "@@ -25,6 +26,6 @@ func body()", lines: [
            ctx(26), ctx(27), ctx(28),
            PickyReviewDiffLine(kind: .deletion, oldNumber: 28, newNumber: 0, text: "old 28"),
            PickyReviewDiffLine(kind: .addition, oldNumber: 0, newNumber: 29, text: newLines[28]),
            ctx(30), ctx(31),
        ]),
        PickyReviewHunk(header: "@@ -34,7 +35,7 @@ func tail()", lines: [
            ctx(35), ctx(36), ctx(37),
            PickyReviewDiffLine(kind: .deletion, oldNumber: 37, newNumber: 0, text: "old 37"),
            PickyReviewDiffLine(kind: .addition, oldNumber: 0, newNumber: 38, text: newLines[37]),
            ctx(39), ctx(40), ctx(41),
        ]),
    ])

    private func openStore(lines: [String] = Self.newLines, files: [PickyReviewFileDiff] = [Self.file]) async -> PickyReviewStore {
        let store = PickyReviewStore(
            context: PickyReviewSessionContext(sessionID: "pickle", title: "Pickle", cwd: "/repo", isRunning: { false }, send: { _ in }),
            loader: PickyReviewTextLoader(files: files, lines: lines)
        )
        await store.open(.changes(.uncommitted)).value
        return store
    }

    private func shownLines(_ store: PickyReviewStore) -> [[Int]] {
        store.diffSnapshot.files[0].hunks.map { $0.lines.filter { $0.kind != .deletion }.map(\.newNumber) }
    }

    @Test func gapsComeFromTheHunkHeadersBeforeAnythingIsRead() async {
        let store = await openStore()
        let gaps = store.diffSnapshot.gaps[0]
        #expect(gaps?.above[0] == nil, "hunk A starts at line 1")
        #expect(gaps?.above[1] == PickyReviewHiddenLines(first: 6, last: 25, oldOffset: 1))
        #expect(gaps?.above[2] == PickyReviewHiddenLines(first: 32, last: 34, oldOffset: 1))
        // Three unchanged lines end hunk C, so the file may go on; how far is not known yet.
        #expect(gaps?.below == PickyReviewHiddenLines(first: 42, last: nil, oldOffset: 1))
        #expect(store.diffRows.contains(.hiddenBelow(file: 0)))
        #expect(PickyReviewContextExpansion.buttons(for: gaps!.above[2]!, isBelowLastHunk: false) == .all)
        #expect(PickyReviewContextExpansion.buttons(for: gaps!.below!, isBelowLastHunk: true) == .down)
    }

    @Test func revealingAShortGapJoinsTheTwoHunksWithTheFilesLinesAndOldNumbers() async {
        let store = await openStore()
        await store.revealHiddenLines(path: Self.file.path, first: 32, direction: .all)?.value

        #expect(shownLines(store) == [[1, 2, 3, 4, 5], Array(26...41)])
        let revealed = store.diffSnapshot.files[0].hunks[1].lines.first { $0.newNumber == 33 }
        #expect(revealed == PickyReviewDiffLine(kind: .context, oldNumber: 32, newNumber: 33, text: "line 33"))
        #expect(store.diffSnapshot.gaps[0]?.above[1] == PickyReviewHiddenLines(first: 6, last: 25, oldOffset: 1))
        // Find searches the revealed lines too.
        store.find.present()
        store.find.update(query: "line 33")
        #expect(store.find.matches.count == 1)
    }

    @Test func downAndUpRevealTwentyLinesFromEachSideOfALongGap() async {
        let lines = (1...80).map { $0 <= 60 ? Self.newLines[$0 - 1] : "line \($0)" }
        let store = await openStore(lines: lines)
        await store.revealHiddenLines(path: Self.file.path, first: 42, direction: .down)?.value
        #expect(shownLines(store).last == Array(35...61), "↓ under the last hunk reveals 20 lines")
        #expect(store.diffSnapshot.gaps[0]?.below == PickyReviewHiddenLines(first: 62, last: 80, oldOffset: 1))

        await store.revealHiddenLines(path: Self.file.path, first: 62, direction: .up)?.value
        #expect(shownLines(store).last == Array(35...80))
        #expect(store.diffSnapshot.gaps[0]?.below == nil)
        #expect(!store.diffRows.contains(.hiddenBelow(file: 0)))
    }

    @Test func theRowBelowTheLastHunkGoesAwayWhenTheFileEndsThere() async {
        let store = await openStore(lines: Array(Self.newLines.prefix(41)))
        await store.revealHiddenLines(path: Self.file.path, first: 42, direction: .down)?.value
        #expect(store.diffSnapshot.gaps[0]?.below == nil)
        #expect(!store.diffRows.contains(.hiddenBelow(file: 0)))
        #expect(shownLines(store).count == 3, "nothing was revealed")
    }

    @Test func aFileThatChangedSinceTheDiffRevealsNothingAndAsksForARefresh() async {
        var changed = Self.newLines
        changed[2] = "edited after the diff"
        let store = await openStore(lines: changed)
        await store.revealHiddenLines(path: Self.file.path, first: 32, direction: .all)?.value

        #expect(store.hasNewChanges)
        #expect(shownLines(store).count == 3)
        #expect(store.diffSnapshot.gaps[0] == nil, "no expand buttons for a version the diff does not describe")
    }

    @Test func aCommentOnARevealedLineShowsUnderIt() async throws {
        let store = await openStore()
        await store.revealHiddenLines(path: Self.file.path, first: 32, direction: .all)?.value
        store.beginDraft(anchor: PickyReviewLineAnchor(path: Self.file.path, side: .new, startLine: 33, endLine: 33), excerpt: "line 33", origin: .changes)
        store.submitDraft(text: "Why is this here?")

        let rows = store.diffRows
        let commentRow = try #require(rows.firstIndex(of: .comment(index: 0)))
        guard case .line(let ref) = rows[commentRow - 1] else {
            Issue.record("the comment does not follow a line")
            return
        }
        #expect(store.diffSnapshot.files[ref.file].hunks[ref.hunk].lines[ref.line].newNumber == 33)
    }

    @Test func addedFilesHaveNothingToReveal() async {
        let added = PickyReviewFileDiff(path: "New.swift", status: .added, hunks: [
            PickyReviewHunk(header: "@@ -0,0 +1,3 @@", lines: (1...3).map { PickyReviewDiffLine(kind: .addition, oldNumber: 0, newNumber: $0, text: "a\($0)") }),
        ])
        let store = await openStore(files: [added])
        #expect(store.diffSnapshot.gaps.isEmpty)
    }
}

/// A diff and one text answer for every file read.
struct PickyReviewTextLoader: PickyReviewLoading {
    let files: [PickyReviewFileDiff]
    let lines: [String]

    func probe(cwd: String) async -> PickyReviewRepository? {
        PickyReviewRepository(root: cwd, isGitRepository: true, branchName: "feature", baseRef: "origin/main", baseCommit: "abc123")
    }

    func loadDiff(repository: PickyReviewRepository, scope: PickyReviewScope) async throws -> PickyReviewDiff {
        PickyReviewDiff(scope: scope, files: files)
    }

    func listCommits(repository: PickyReviewRepository) async throws -> [PickyReviewCommit] { [] }

    func listFiles(repository: PickyReviewRepository, revision: PickyReviewRevision) async -> PickyReviewFileListing {
        PickyReviewFileListing(paths: files.map(\.path), isTruncated: false)
    }

    func readFile(repository: PickyReviewRepository, path: String, revision: PickyReviewRevision) async -> PickyReviewFileContent {
        .text(lines: lines, isTruncated: false)
    }
}
