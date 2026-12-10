//
//  PickyReviewPoliciesTests.swift
//  PickyTests
//
//  Contracts of the review window: what starts collapsed, where comments and
//  the inline editor appear, which view a HUD entry lands on, gutter markers
//  in the file viewer, and the message sent to the Pickle.
//

import Foundation
import Testing
@testable import Picky

struct PickyReviewPoliciesTests {
    /// Uncommitted changes: removed lines count in HEAD, the rest in the working tree.
    private static let uncommitted = PickyReviewNumbering(oldSide: .commit("head"), newSide: .workingTree)
    /// The whole branch: removed lines count in the fork point instead.
    private static let branch = PickyReviewNumbering(oldSide: .commit("fork-point"), newSide: .workingTree)

    // MARK: Fixtures

    private static func line(_ kind: PickyReviewLineKind, old: Int = 0, new: Int = 0, _ text: String = "x") -> PickyReviewDiffLine {
        PickyReviewDiffLine(kind: kind, oldNumber: old, newNumber: new, text: text)
    }

    /// One hunk: context 10, removed 11, added 11–12, context 12/13.
    private static let editedFile = PickyReviewFileDiff(
        path: "Sources/App.swift",
        status: .modified,
        hunks: [PickyReviewHunk(header: "@@ -10,3 +10,4 @@", lines: [
            line(.context, old: 10, new: 10),
            line(.deletion, old: 11),
            line(.addition, new: 11),
            line(.addition, new: 12),
            line(.context, old: 12, new: 13),
        ])]
    )

    private static func file(_ path: String, changedLines: Int, isBinary: Bool = false) -> PickyReviewFileDiff {
        let lines = (0..<changedLines).map { line(.addition, new: $0 + 1) }
        return PickyReviewFileDiff(
            path: path,
            status: .added,
            isBinary: isBinary,
            hunks: lines.isEmpty ? [] : [PickyReviewHunk(header: "@@", lines: lines)]
        )
    }

    // MARK: Collapse

    @Test func largeAndGeneratedFilesStartCollapsedButSmallAndBinaryFilesDoNot() {
        #expect(PickyReviewCollapsePolicy.startsCollapsed(Self.file("big.swift", changedLines: 801)))
        #expect(!PickyReviewCollapsePolicy.startsCollapsed(Self.file("medium.swift", changedLines: 800)))
        #expect(PickyReviewCollapsePolicy.startsCollapsed(Self.file("agentd/pnpm-lock.yaml", changedLines: 3)))
        #expect(PickyReviewCollapsePolicy.startsCollapsed(Self.file("Picky/Resources/Localizable.xcstrings", changedLines: 3)))
        #expect(PickyReviewCollapsePolicy.startsCollapsed(Self.file("web/dist/index.js", changedLines: 3)))
        #expect(!PickyReviewCollapsePolicy.startsCollapsed(Self.file("logo.png", changedLines: 0, isBinary: true)))
        #expect(PickyReviewCollapsePolicy.reason(for: Self.file("logo.png", changedLines: 0, isBinary: true)) == .binary)
    }

    @Test func collapsedAndBinaryFilesShowANoticeInsteadOfLines() {
        let output = PickyReviewDiffRowBuilder.build(
            files: [Self.file("agentd/pnpm-lock.yaml", changedLines: 5), Self.file("logo.png", changedLines: 0, isBinary: true)],
            numbering: Self.uncommitted,
            collapsedPaths: ["agentd/pnpm-lock.yaml"],
            comments: [],
            draft: nil
        )

        #expect(output.rows == [
            .fileHeader(file: 0), .notice(file: 0), .fileGap(file: 0),
            .fileHeader(file: 1), .notice(file: 1), .fileGap(file: 1),
        ])
        #expect(output.headerRowByFile == [0: 0, 1: 3])
    }

    @Test func aFileCollapsedByTheReviewerHasNoNotice() {
        let output = PickyReviewDiffRowBuilder.build(files: [Self.editedFile], numbering: Self.uncommitted, collapsedPaths: [Self.editedFile.path], comments: [], draft: nil)

        #expect(output.rows == [.fileHeader(file: 0), .fileGap(file: 0)])
    }

    // MARK: Comments in the diff

    @Test func commentsFollowTheLastLineTheyCoverOnTheRightSide() {
        let newSide = PickyReviewComment(
            anchor: PickyReviewLineAnchor(path: Self.editedFile.path, side: .new, startLine: 11, endLine: 12),
            excerpt: "",
            text: "new"
        )
        let oldSide = PickyReviewComment(
            anchor: PickyReviewLineAnchor(path: Self.editedFile.path, side: .old, startLine: 11, endLine: 11, revision: .commit("head")),
            excerpt: "",
            text: "old"
        )
        let otherFile = PickyReviewComment(
            anchor: PickyReviewLineAnchor(path: "Other.swift", side: .new, startLine: 12, endLine: 12),
            excerpt: "",
            text: "elsewhere"
        )

        let rows = PickyReviewDiffRowBuilder.build(
            files: [Self.editedFile],
            numbering: Self.uncommitted,
            collapsedPaths: [],
            comments: [newSide, oldSide, otherFile],
            draft: nil
        ).rows

        #expect(rows == [
            .fileHeader(file: 0),
            .hunkHeader(file: 0, hunk: 0),
            .line(PickyReviewLineRef(file: 0, hunk: 0, line: 0)),
            .line(PickyReviewLineRef(file: 0, hunk: 0, line: 1)),
            .comment(index: 1),
            .line(PickyReviewLineRef(file: 0, hunk: 0, line: 2)),
            .line(PickyReviewLineRef(file: 0, hunk: 0, line: 3)),
            .comment(index: 0),
            .line(PickyReviewLineRef(file: 0, hunk: 0, line: 4)),
            .fileGap(file: 0),
        ])
    }

    @Test func aCommentOnRemovedLinesOnlyShowsInTheScopeWhoseBaseNumberedThem() {
        let removed = PickyReviewComment(
            anchor: PickyReviewLineAnchor(path: Self.editedFile.path, side: .old, startLine: 11, endLine: 11, revision: .commit("head")),
            excerpt: "",
            text: "why remove?"
        )
        let added = PickyReviewComment(
            anchor: PickyReviewLineAnchor(path: Self.editedFile.path, side: .new, startLine: 12, endLine: 12),
            excerpt: "",
            text: "nice"
        )

        let sameScope = PickyReviewDiffRowBuilder.build(files: [Self.editedFile], numbering: Self.uncommitted, collapsedPaths: [], comments: [removed, added], draft: nil).rows
        let otherScope = PickyReviewDiffRowBuilder.build(files: [Self.editedFile], numbering: Self.branch, collapsedPaths: [], comments: [removed, added], draft: nil).rows

        #expect(sameScope.contains(.comment(index: 0)))
        #expect(sameScope.contains(.comment(index: 1)))
        // Line 11 of the fork point is a different line; working-tree comments still match.
        #expect(!otherScope.contains(.comment(index: 0)))
        #expect(otherScope.contains(.comment(index: 1)))
    }

    @Test func theEditorAppearsOnlyInTheViewerThatOpenedItAndReplacesTheEditedComment() {
        let anchor = PickyReviewLineAnchor(path: Self.editedFile.path, side: .new, startLine: 13, endLine: 13)
        let comment = PickyReviewComment(anchor: anchor, excerpt: "", text: "saved")
        let editing = PickyReviewDraft(editingCommentID: comment.id, anchor: anchor, excerpt: "", origin: .changes)

        let diffRows = PickyReviewDiffRowBuilder.build(files: [Self.editedFile], numbering: Self.uncommitted, collapsedPaths: [], comments: [comment], draft: editing).rows
        #expect(diffRows.filter { $0 == .draft }.count == 1)
        #expect(!diffRows.contains(.comment(index: 0)))
        #expect(diffRows.firstIndex(of: .draft) == diffRows.firstIndex(of: .line(PickyReviewLineRef(file: 0, hunk: 0, line: 4))).map { $0 + 1 })

        let fileRows = PickyReviewFileRowBuilder.build(path: Self.editedFile.path, lineCount: 20, numbering: .files(.workingTree), comments: [comment], draft: editing)
        #expect(!fileRows.contains(.draft))
        #expect(!fileRows.contains(.comment(index: 0)))

        let filesDraft = PickyReviewDraft(editingCommentID: nil, anchor: anchor, excerpt: "", origin: .files)
        let rowsWithFilesDraft = PickyReviewFileRowBuilder.build(path: Self.editedFile.path, lineCount: 20, numbering: .files(.workingTree), comments: [comment], draft: filesDraft)
        #expect(rowsWithFilesDraft[12...15] == [.line(13), .comment(index: 0), .draft, .line(14)])
        #expect(!PickyReviewDiffRowBuilder.build(files: [Self.editedFile], numbering: Self.uncommitted, collapsedPaths: [], comments: [], draft: filesDraft).rows.contains(.draft))
    }

    @Test func aSelectionWithNewLinesAnchorsOnTheNewSideSoItAlsoShowsInTheFileViewer() {
        let mixed = PickyReviewDraftAnchor.anchor(path: "a", lines: [Self.line(.deletion, old: 11), Self.line(.addition, new: 11), Self.line(.addition, new: 12)])
        #expect(mixed == PickyReviewLineAnchor(path: "a", side: .new, startLine: 11, endLine: 12))

        let removedOnly = PickyReviewDraftAnchor.anchor(path: "a", lines: [Self.line(.deletion, old: 4), Self.line(.deletion, old: 5)])
        #expect(removedOnly == PickyReviewLineAnchor(path: "a", side: .old, startLine: 4, endLine: 5))
    }

    // MARK: Side by side

    /// context 1, removed 2-3, added 2, context 4/3, added 4.
    private static let blockFile = PickyReviewFileDiff(
        path: "src/app.ts",
        status: .modified,
        hunks: [PickyReviewHunk(header: "@@ -1,4 +1,4 @@", lines: [
            line(.context, old: 1, new: 1, "a"),
            line(.deletion, old: 2, "b"),
            line(.deletion, old: 3, "c"),
            line(.addition, new: 2, "B"),
            line(.context, old: 4, new: 3, "d"),
            line(.addition, new: 4, "e"),
        ])]
    )

    @Test func sideBySideRowsPairRemovedAndAddedLinesAndLeaveTheShorterSideEmpty() {
        let hunk = Self.blockFile.hunks[0]

        #expect(PickyReviewLinePairing.splitRows(hunk) == [
            .init(left: 0, right: 0),
            .init(left: 1, right: 3),
            .init(left: 2, right: nil),
            .init(left: 4, right: 4),
            .init(left: nil, right: 5),
        ])
        #expect(PickyReviewLinePairing.partners(hunk) == [1: 3, 3: 1])
    }

    @Test func commentsFollowTheirSideInBothLayouts() {
        let path = Self.blockFile.path
        let onRemoved = PickyReviewComment(anchor: PickyReviewLineAnchor(path: path, side: .old, startLine: 2, endLine: 3, revision: .commit("head")), excerpt: "", text: "removed")
        let onUnchangedOld = PickyReviewComment(anchor: PickyReviewLineAnchor(path: path, side: .old, startLine: 4, endLine: 4, revision: .commit("head")), excerpt: "", text: "left of d")
        let onAdded = PickyReviewComment(anchor: PickyReviewLineAnchor(path: path, side: .new, startLine: 2, endLine: 2), excerpt: "", text: "added")
        let comments = [onRemoved, onUnchangedOld, onAdded]

        let split = PickyReviewDiffRowBuilder.build(files: [Self.blockFile], numbering: Self.uncommitted, layout: .split, collapsedPaths: [], comments: comments, draft: nil).rows
        func row(_ left: Int?, _ right: Int?) -> PickyReviewDiffRow { .splitLine(PickyReviewSplitRef(file: 0, hunk: 0, left: left, right: right)) }
        #expect(split == [
            .fileHeader(file: 0), .hunkHeader(file: 0, hunk: 0),
            row(0, 0),
            row(1, 3), .comment(index: 2),
            row(2, nil), .comment(index: 0),
            row(4, 4), .comment(index: 1),
            row(nil, 5),
            .fileGap(file: 0),
        ])

        // The single column shows the same comments after the same lines,
        // including one left on the old side of an unchanged line.
        let unified = PickyReviewDiffRowBuilder.build(files: [Self.blockFile], numbering: Self.uncommitted, collapsedPaths: [], comments: comments, draft: nil).rows
        func line(_ index: Int) -> PickyReviewDiffRow { .line(PickyReviewLineRef(file: 0, hunk: 0, line: index)) }
        #expect(unified == [
            .fileHeader(file: 0), .hunkHeader(file: 0, hunk: 0),
            line(0), line(1), line(2), .comment(index: 0), line(3), .comment(index: 2), line(4), .comment(index: 1), line(5),
            .fileGap(file: 0),
        ])
    }

    @Test func aSideBySideSelectionAnchorsOnTheHalfItStartedIn() {
        let lines = Self.blockFile.hunks[0].lines

        // Left half: removed lines and the unchanged line by their old numbers.
        #expect(PickyReviewDraftAnchor.anchor(path: "f", lines: [lines[2], lines[4]], side: .old)
            == PickyReviewLineAnchor(path: "f", side: .old, startLine: 3, endLine: 4))
        // Right half: added lines and the unchanged line by their new numbers.
        #expect(PickyReviewDraftAnchor.anchor(path: "f", lines: [lines[3], lines[4], lines[5]], side: .new)
            == PickyReviewLineAnchor(path: "f", side: .new, startLine: 2, endLine: 4))
        // Only added lines on the left side has nothing to anchor to.
        #expect(PickyReviewDraftAnchor.anchor(path: "f", lines: [lines[3]], side: .old) == nil)
    }

    @Test func changedWordsAreFoundBetweenPairedLines() throws {
        let rename = try #require(PickyReviewInlineDiff.changes(old: "let total = compute(price)", new: "let total = compute(price, tax)"))
        #expect(rename.old.isEmpty)
        #expect(rename.new == [NSRange(location: 25, length: 5)])

        let word = try #require(PickyReviewInlineDiff.changes(old: "import styled from 'styled-components';", new: "import { css } from 'styled-components';"))
        #expect(word.old == [NSRange(location: 7, length: 6)])
        #expect(word.new == [NSRange(location: 7, length: 7)])

        // UTF-16 ranges for Korean text.
        let korean = try #require(PickyReviewInlineDiff.changes(old: "// 기존 값을 쓴다", new: "// 새 값을 쓴다"))
        #expect(korean.old == [NSRange(location: 3, length: 2)])
        #expect(korean.new == [NSRange(location: 3, length: 1)])

        // Rewritten lines get no emphasis rather than tinting every word.
        #expect(PickyReviewInlineDiff.changes(old: "return a", new: "throw ValidationError.missingField(name)") == nil)
        #expect(PickyReviewInlineDiff.changes(old: "same", new: "same") == .init(old: [], new: []))
    }

    // MARK: File viewer markers

    @Test func changeMarksPlaceAddedModifiedAndRemovedLinesInTheWholeFile() {
        let file = PickyReviewFileDiff(path: "a.swift", status: .modified, hunks: [
            PickyReviewHunk(header: "@@ -1,6 +1,7 @@", lines: [
                Self.line(.context, old: 1, new: 1),
                Self.line(.addition, new: 2),
                Self.line(.context, old: 2, new: 3),
                Self.line(.deletion, old: 3),
                Self.line(.addition, new: 4),
                Self.line(.context, old: 4, new: 5),
                Self.line(.deletion, old: 5),
                Self.line(.context, old: 6, new: 6),
            ]),
            PickyReviewHunk(header: "@@ -20,1 +21,0 @@", lines: [
                Self.line(.deletion, old: 20),
            ]),
        ])

        let marks = PickyReviewChangeMarks.compute(file)

        #expect(marks.marks == [2: .added, 4: .modified])
        // The removal-only hunk `+21,0` removed lines after line 21.
        #expect(marks.removalsBefore == [6: 1, 22: 1])
        #expect(marks.blockStarts == [2, 4, 6, 22])
        #expect(marks.nextBlock(after: 4) == 6)
        #expect(marks.previousBlock(before: 4) == 2)
        #expect(PickyReviewChangeMarks.compute(nil) == .none)
    }

    // MARK: Entry

    @Test func theHeaderButtonOpensWhateverHasSomethingToShow() {
        #expect(PickyReviewEntryPolicy.automaticDestination(isGitRepository: false, uncommittedIsEmpty: nil, supportsBranchScope: false, branchIsEmpty: nil) == .files)
        #expect(PickyReviewEntryPolicy.automaticDestination(isGitRepository: true, uncommittedIsEmpty: false, supportsBranchScope: true, branchIsEmpty: nil) == .changes(.uncommitted))
        #expect(PickyReviewEntryPolicy.automaticDestination(isGitRepository: true, uncommittedIsEmpty: true, supportsBranchScope: true, branchIsEmpty: false) == .changes(.branch))
        #expect(PickyReviewEntryPolicy.automaticDestination(isGitRepository: true, uncommittedIsEmpty: true, supportsBranchScope: true, branchIsEmpty: true) == .files)
        #expect(PickyReviewEntryPolicy.automaticDestination(isGitRepository: true, uncommittedIsEmpty: true, supportsBranchScope: false, branchIsEmpty: nil) == .files)
    }

    @Test func aBranchRequestWithoutABaseFallsBackToUncommittedChanges() {
        let withBase = PickyReviewRepository(root: "/r", isGitRepository: true, branchName: "f", baseRef: "origin/main", baseCommit: "abc")
        let withoutBase = PickyReviewRepository(root: "/r", isGitRepository: true, branchName: "f", baseRef: nil, baseCommit: nil)

        #expect(PickyReviewEntryPolicy.effectiveScope(.branch, repository: withBase) == .branch)
        #expect(PickyReviewEntryPolicy.effectiveScope(.branch, repository: withoutBase) == .uncommitted)
        #expect(PickyReviewEntryPolicy.effectiveScope(.uncommitted, repository: withBase) == .uncommitted)
    }

    @Test func aQueuedOrRunningPickleReceivesTheReviewAfterItsCurrentResponse() {
        #expect(PickyReviewDeliveryPolicy.isRunning(.running))
        #expect(PickyReviewDeliveryPolicy.isRunning(.queued))
        #expect(!PickyReviewDeliveryPolicy.isRunning(.completed))
        #expect(!PickyReviewDeliveryPolicy.isRunning(.waiting_for_input))
        #expect(!PickyReviewDeliveryPolicy.isRunning(nil))
    }

    // MARK: Send bar

    /// The bar is one row: how to start and a quiet way to write an overall comment while nothing is pending, otherwise what
    /// will be sent and the send control, and a failure in the summary's place for as long as what failed is still pending.
    @Test func theSendBarShowsWhatIsPendingOrHowToStartAndKeepsAFailureVisible() {
        typealias Bar = PickyReviewSendBarPresentation

        #expect(Bar.make(pendingCount: 0, hasOverallComment: false, sendState: .idle) == Bar(status: .hint, action: .writeOverallComment))
        #expect(Bar.make(pendingCount: 2, hasOverallComment: false, sendState: .idle)
            == Bar(status: .summary(L10n.t("hud.review.send.summary.comments", Int64(2))), action: .send(isEnabled: true)))
        #expect(Bar.make(pendingCount: 0, hasOverallComment: true, sendState: .idle)
            == Bar(status: .summary(L10n.t("hud.review.send.summary.overallOnly")), action: .send(isEnabled: true)))
        #expect(Bar.make(pendingCount: 2, hasOverallComment: true, sendState: .idle)
            == Bar(status: .summary(L10n.t("hud.review.send.summary.commentsAndOverall", Int64(2))), action: .send(isEnabled: true)))
        #expect(Bar.make(pendingCount: 2, hasOverallComment: true, sendState: .sending)
            == Bar(status: .summary(L10n.t("hud.review.send.summary.commentsAndOverall", Int64(2))), action: .send(isEnabled: false)))
        #expect(Bar.make(pendingCount: 1, hasOverallComment: false, sendState: .failed("offline"))
            == Bar(status: .failed("offline"), action: .send(isEnabled: true)))
        // Everything that failed was deleted afterwards: the failure is about nothing any more.
        #expect(Bar.make(pendingCount: 0, hasOverallComment: false, sendState: .failed("offline")) == Bar(status: .hint, action: .writeOverallComment))
    }

    // MARK: Message

    @Test func nothingIsSentWithoutCommentsOrAnOverallNote() {
        let sent = PickyReviewComment(anchor: PickyReviewLineAnchor(path: "a", side: .new, startLine: 1, endLine: 1), excerpt: "", text: "done", isSent: true)

        #expect(PickyReviewPromptBuilder.message(scopeDescription: "scope", comments: [sent], overallComment: "   ") == nil)
    }

    @Test func theMessageQuotesUnsentCommentsGroupedByFileAndAddsTheOverallNote() throws {
        let first = PickyReviewComment(
            anchor: PickyReviewLineAnchor(path: "b.swift", side: .new, startLine: 3, endLine: 4),
            excerpt: "let x = 1\nlet y = 2",
            text: "Rename these"
        )
        let second = PickyReviewComment(anchor: PickyReviewLineAnchor(path: "a.swift", side: .old, startLine: 9, endLine: 9), excerpt: "oldCall()", text: "Why remove?")
        let third = PickyReviewComment(anchor: PickyReviewLineAnchor(path: "b.swift", side: .new, startLine: 20, endLine: 20), excerpt: "", text: "Typo")
        let alreadySent = PickyReviewComment(anchor: PickyReviewLineAnchor(path: "c.swift", side: .new, startLine: 1, endLine: 1), excerpt: "", text: "Sent before", isSent: true)

        let message = try #require(PickyReviewPromptBuilder.message(
            scopeDescription: "SCOPE-DETAIL",
            comments: [first, second, third, alreadySent],
            overallComment: "  Looks good otherwise  "
        ))

        #expect(message.contains("SCOPE-DETAIL"))
        let bIndex = try #require(message.range(of: "## b.swift")).lowerBound
        let aIndex = try #require(message.range(of: "## a.swift")).lowerBound
        #expect(bIndex < aIndex)
        #expect(message.contains("Rename these"))
        #expect(message.contains("  > let x = 1\n  > let y = 2"))
        #expect(message.contains("Why remove?"))
        #expect(message.contains("Typo"))
        #expect(!message.contains("Sent before"))
        #expect(message.contains("Looks good otherwise"))
        #expect(!message.contains("  Looks good otherwise  "))
    }

    @Test func eachFileHeadingNamesTheVersionItsLineNumbersCountIn() throws {
        func comment(_ side: PickyReviewLineSide, _ revision: PickyReviewRevision, _ text: String) -> PickyReviewComment {
            PickyReviewComment(anchor: PickyReviewLineAnchor(path: "a.swift", side: side, startLine: 2, endLine: 2, revision: revision), excerpt: "", text: text)
        }
        let removedSinceHead = comment(.old, .commit("head111"), "Removed since HEAD")
        let removedSinceFork = comment(.old, .commit("fork222"), "Removed since the fork point")
        let inCommit = comment(.new, .commit("abc1234def"), "In the commit")
        let inWorkingTree = comment(.new, .workingTree, "In the working tree")
        func heading(_ hash: String) -> String { "## a.swift (\(L10n.t("hud.review.prompt.atCommit", hash)))" }
        let workingTreeHeading = "## a.swift (\(L10n.t("hud.review.prompt.workingTree")))"

        // "Line 2" is four different lines here; every heading says which version it counts in.
        let mixed = try #require(PickyReviewPromptBuilder.message(
            scopeDescription: "scope", scope: .uncommitted, comments: [removedSinceHead, removedSinceFork, inCommit, inWorkingTree], overallComment: ""
        ))
        #expect(mixed.contains(heading("head111")))
        #expect(mixed.contains(heading("fork222")))
        #expect(mixed.contains(heading("abc1234")))
        #expect(mixed.contains(workingTreeHeading))

        // Working-tree comments alone need no label, unless they are sent from a commit view.
        let plain = try #require(PickyReviewPromptBuilder.message(scopeDescription: "scope", scope: .uncommitted, comments: [inWorkingTree], overallComment: ""))
        #expect(plain.contains("## a.swift\n"))
        let fromCommit = try #require(PickyReviewPromptBuilder.message(scopeDescription: "scope", scope: .commit("abc1234def"), comments: [inWorkingTree], overallComment: ""))
        #expect(fromCommit.contains(workingTreeHeading))
    }

    @Test func aLineNumberOnlyMatchesTheVersionItCountsIn() {
        let inCommit = PickyReviewLineAnchor(path: "a.swift", side: .new, startLine: 1, endLine: 3, revision: .commit("c1"))
        let inWorkingTree = PickyReviewLineAnchor(path: "a.swift", side: .new, startLine: 1, endLine: 3)
        let removedFromC1 = PickyReviewLineAnchor(path: "a.swift", side: .old, startLine: 1, endLine: 3, revision: .commit("c1"))
        let commitC1 = PickyReviewNumbering(oldSide: .commit("c0"), newSide: .commit("c1"))
        let commitC2 = PickyReviewNumbering(oldSide: .commit("c1"), newSide: .commit("c2"))

        #expect(inCommit.covers(path: "a.swift", side: .new, line: 2, numbering: commitC1))
        #expect(!inCommit.covers(path: "a.swift", side: .new, line: 2, numbering: commitC2))
        #expect(!inCommit.covers(path: "a.swift", side: .new, line: 2, numbering: Self.uncommitted))
        #expect(inWorkingTree.covers(path: "a.swift", side: .new, line: 2, numbering: Self.uncommitted))
        #expect(!inWorkingTree.covers(path: "a.swift", side: .new, line: 2, numbering: commitC1))
        // Lines removed from c1 show wherever c1 is the old side, such as the next commit's diff.
        #expect(removedFromC1.covers(path: "a.swift", side: .old, line: 2, numbering: commitC2))
        #expect(!removedFromC1.covers(path: "a.swift", side: .old, line: 2, numbering: Self.uncommitted))
        #expect(!removedFromC1.isVisible(in: .files(.commit("c1"))), "the Files viewer has no old side")
    }

    @Test func aRenamedFilesRemovedLinesAreSentUnderTheOldPathAndItsNewLinesUnderTheNewOne() throws {
        let numbering = PickyReviewNumbering(oldSide: .commit("base111"), newSide: .workingTree)
        let removed = try #require(PickyReviewLineAnchor(path: "new/name.swift", sourcePath: "old/name.swift", side: .old, startLine: 5, endLine: 5)
            .numbered(by: numbering))
        let added = try #require(PickyReviewLineAnchor(path: "new/name.swift", side: .new, startLine: 7, endLine: 7).numbered(by: numbering))

        // The viewers still match both by the file on screen.
        #expect(removed.covers(path: "new/name.swift", side: .old, line: 5, numbering: numbering))
        #expect(added.covers(path: "new/name.swift", side: .new, line: 7, numbering: numbering))
        let message = try #require(PickyReviewPromptBuilder.message(
            scopeDescription: "scope",
            comments: [
                PickyReviewComment(anchor: removed, excerpt: "gone()", text: "Why remove?"),
                PickyReviewComment(anchor: added, excerpt: "kept()", text: "Rename"),
            ],
            overallComment: ""
        ))
        #expect(message.contains("## old/name.swift (\(L10n.t("hud.review.prompt.atCommit", "base111")))"))
        #expect(message.contains("## new/name.swift"))
        // A path that did not change needs no second name.
        #expect(PickyReviewLineAnchor(path: "a.swift", sourcePath: "a.swift", side: .old, startLine: 1, endLine: 1)
            == PickyReviewLineAnchor(path: "a.swift", side: .old, startLine: 1, endLine: 1))
    }

    @Test func anOverallNoteAloneIsAReview() throws {
        let message = try #require(PickyReviewPromptBuilder.message(scopeDescription: "scope", comments: [], overallComment: "Ship it"))

        #expect(message.contains("Ship it"))
        #expect(!message.contains("##"))
    }

    // MARK: Tree

    @Test func singleChildFoldersCompactAndFoldersSortBeforeFiles() {
        let nodes = PickyReviewTreeBuilder.build(paths: [
            "agentd/src/domain/git-diff.ts",
            "Picky/HUD/Review/A.swift",
            "Picky/HUD/B.swift",
            "README.md",
        ])

        #expect(nodes.map(\.name) == ["agentd/src/domain", "Picky/HUD", "README.md"])
        let picky = nodes[1]
        #expect(picky.children.map(\.name) == ["Review", "B.swift"])
        #expect(picky.filePaths.sorted() == ["Picky/HUD/B.swift", "Picky/HUD/Review/A.swift"])

        let collapsed = PickyReviewTreeBuilder.foldersWithout(["Picky/HUD/B.swift"], in: nodes)
        #expect(collapsed.contains(nodes[0].id))
        #expect(collapsed.contains(picky.children[0].id))
        #expect(!collapsed.contains(picky.id))
        #expect(PickyReviewTreeBuilder.ancestorFolderIDs(of: "Picky/HUD/Review/A.swift").contains(picky.children[0].id))
    }

    // MARK: Opening files on disk

    @Test func aDeletedFileCannotBeOpenedAndRevealsItsFolderInstead() {
        let present = PickyReviewFileMenuPolicy.entries(isFolder: false, isKnownMissing: false)
        #expect(present.map(\.action) == [.openInDefaultApp, .revealInFinder, .copyPath])
        #expect(present.map(\.isEnabled) == [true, true, true])

        let deleted = PickyReviewFileMenuPolicy.entries(isFolder: false, isKnownMissing: true)
        #expect(deleted.map(\.action) == [.openInDefaultApp, .revealFolderInFinder, .copyPath])
        #expect(deleted.first?.isEnabled == false)

        // A folder has no default app to open in.
        #expect(PickyReviewFileMenuPolicy.entries(isFolder: true, isKnownMissing: false).map(\.action) == [.revealInFinder, .copyPath])
    }

    @Test func aMissingPathRevealsTheClosestFolderButNeverLeavesTheRoot() {
        let existing: Set<String> = ["/repo", "/repo/Sources", "/"]
        let exists = { existing.contains($0) }
        let gone = URL(fileURLWithPath: "/repo/Sources/Old/Gone.swift")
        #expect(PickyReviewLocalFile.closestExisting(gone, root: "/repo", exists: exists)?.path == "/repo/Sources")
        // With the root gone too, nothing above it is offered.
        #expect(PickyReviewLocalFile.closestExisting(gone, root: "/repo", exists: { $0 == "/" }) == nil)
        #expect(PickyReviewLocalFile.closestExisting(URL(fileURLWithPath: "/other"), root: "/repo", exists: exists) == nil)
    }
}
