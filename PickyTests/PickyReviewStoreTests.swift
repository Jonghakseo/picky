//
//  PickyReviewStoreTests.swift
//  PickyTests
//
//  Review window state through its public commands: where an entry point
//  lands, how comments are added, edited, protected, and sent.
//

import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyReviewStoreTests {
    private static let repository = PickyReviewRepository(
        root: "/repo",
        isGitRepository: true,
        branchName: "feature",
        baseRef: "origin/main",
        baseCommit: "abc123"
    )

    private static let changedFile = PickyReviewFileDiff(
        path: "Sources/App.swift",
        status: .modified,
        hunks: [PickyReviewHunk(header: "@@ -1,2 +1,2 @@", lines: [
            PickyReviewDiffLine(kind: .deletion, oldNumber: 1, newNumber: 0, text: "old"),
            PickyReviewDiffLine(kind: .addition, oldNumber: 0, newNumber: 1, text: "new"),
            PickyReviewDiffLine(kind: .context, oldNumber: 2, newNumber: 2, text: "same"),
        ])]
    )

    private static let lockfile = PickyReviewFileDiff(
        path: "pnpm-lock.yaml",
        status: .modified,
        hunks: [PickyReviewHunk(header: "@@ -1 +1 @@", lines: [
            PickyReviewDiffLine(kind: .addition, oldNumber: 0, newNumber: 1, text: "lock"),
        ])]
    )

    private func makeStore(
        loader: any PickyReviewLoading,
        cwd: String? = "/repo",
        isRunning: Bool = false,
        send: @escaping (String) async throws -> Void = { _ in }
    ) -> PickyReviewStore {
        PickyReviewStore(
            context: PickyReviewSessionContext(sessionID: "pickle", title: "Pickle", cwd: cwd, isRunning: { isRunning }, send: send),
            loader: loader
        )
    }

    // MARK: Entry

    @Test func anAutomaticOpenLandsOnTheBranchWhenNothingIsUncommitted() async {
        let loader = FakeReviewLoader(repository: Self.repository, diffs: [.uncommitted: [], .branch: [Self.changedFile]])
        let store = makeStore(loader: loader)

        await store.open(.automatic).value

        #expect(store.mode == .changes)
        #expect(store.scope == .branch)
        #expect(store.diffFiles.map(\.path) == ["Sources/App.swift"])
    }

    @Test func anAutomaticOpenLandsOnTheFileTreeWhenNothingChanged() async {
        let loader = FakeReviewLoader(repository: Self.repository, diffs: [.uncommitted: [], .branch: []])
        let store = makeStore(loader: loader)

        await store.open(.automatic).value

        #expect(store.mode == .files)
        #expect(store.listing.value?.paths == ["README.md", "Sources/App.swift"])
    }

    @Test func aFolderOutsideGitOpensTheFileTree() async {
        let folder = PickyReviewRepository(root: "/notes", isGitRepository: false, branchName: nil, baseRef: nil, baseCommit: nil)
        let store = makeStore(loader: FakeReviewLoader(repository: folder, diffs: [:]))

        await store.open(.changes(.uncommitted)).value

        #expect(store.mode == .changes)
        #expect(store.loadedRepository?.isGitRepository == false)
        #expect(store.listing.value != nil)
    }

    @Test func theChipOpensUncommittedChangesWithGeneratedFilesCollapsed() async {
        let loader = FakeReviewLoader(repository: Self.repository, diffs: [.uncommitted: [Self.changedFile, Self.lockfile], .branch: []])
        let store = makeStore(loader: loader)

        await store.open(.changes(.uncommitted)).value

        #expect(store.scope == .uncommitted)
        #expect(store.collapsedPaths == ["pnpm-lock.yaml"])
        #expect(store.diffRows.contains(.notice(file: 1)))
    }

    @Test(arguments: [
        (PickyReviewOpenRequest.automatic, PickyReviewScope.uncommitted),
        (.automatic, .branch),
        (.changes(.uncommitted), .uncommitted),
        (.changes(.branch), .branch),
        (.changes(.commit("c3c3c3c3")), .commit("c3c3c3c3")),
    ])
    func theDiffStreamFollowsTheSidebarFolderOrder(request: PickyReviewOpenRequest, scope: PickyReviewScope) async {
        let paths = [
            "README.md", "src/README.md", "src/app/help/catalog/coupon.ts",
            "src/app/help/catalog/index.ts", "src/app/help/meta.ts",
            "src/features/coupon.ts", "tests/case10.ts", "tests/case2.ts", "package.json",
        ]
        let files = paths.map { PickyReviewFileDiff(path: $0, status: .modified, hunks: Self.changedFile.hunks) }
        let store = makeStore(loader: FakeReviewLoader(
            repository: Self.repository, diffs: [scope: files], commits: Self.history
        ))
        let expected = [
            "src/app/help/catalog/coupon.ts", "src/app/help/catalog/index.ts", "src/app/help/meta.ts",
            "src/features/coupon.ts", "src/README.md", "tests/case2.ts", "tests/case10.ts",
            "package.json", "README.md",
        ]

        await store.open(request).value

        #expect(store.scope == scope)
        let treePaths = PickyReviewTreeBuilder.flatten(
            store.treeNodes(mode: .changes, query: "", changedOnly: false), collapsed: []
        ).compactMap { $0.node.path }
        #expect(treePaths == expected)
        #expect(store.currentDiffPath == expected.first)
        for layout in [PickyReviewDiffLayout.unified, .split] {
            store.select(layout: layout)
            let snapshot = store.diffSnapshot
            let streamPaths = snapshot.rows.compactMap { row -> String? in
                guard case .fileHeader(let file) = row else { return nil }
                return snapshot.files[file].path
            }
            #expect(streamPaths == expected)
        }
        await store.checkForChanges()?.value
        #expect(!store.hasNewChanges, "the same files in loader order are not new changes")
        let rowsVersion = store.diffRowsVersion
        await store.refresh().value
        #expect(store.diffRowsVersion == rowsVersion, "refreshing the same content preserves the rows")
        #expect(store.diffFiles.map(\.path) == expected)
    }

    @Test func markingAFileViewedCollapsesItAndUnmarkingExpandsIt() async {
        let loader = FakeReviewLoader(repository: Self.repository, diffs: [.uncommitted: [Self.changedFile]])
        let store = makeStore(loader: loader)
        await store.open(.changes(.uncommitted)).value

        store.toggleViewed(path: Self.changedFile.path)
        #expect(store.diffRows == [.fileHeader(file: 0), .fileGap(file: 0)])

        store.toggleViewed(path: Self.changedFile.path)
        #expect(store.diffRows.contains(.hunkHeader(file: 0, hunk: 0)))
    }

    @Test func aViewedFileComesBackWhenThePickleChangesItAgain() async {
        let loader = MutableReviewLoader(repository: Self.repository, files: [Self.changedFile])
        let store = makeStore(loader: loader)
        await store.open(.changes(.uncommitted)).value
        store.toggleViewed(path: Self.changedFile.path)

        // Same content after a refresh: still viewed and collapsed.
        await store.refresh().value
        #expect(store.viewedPaths == [Self.changedFile.path])
        #expect(store.collapsedPaths.contains(Self.changedFile.path))

        // New edits to the same file: it needs another look.
        loader.files = [PickyReviewFileDiff(path: Self.changedFile.path, status: .modified, hunks: [PickyReviewHunk(header: "@@ -1 +1 @@", lines: [
            PickyReviewDiffLine(kind: .addition, oldNumber: 0, newNumber: 1, text: "newer"),
        ])])]
        await store.refresh().value
        #expect(store.viewedPaths.isEmpty)
        #expect(!store.collapsedPaths.contains(Self.changedFile.path))
    }

    @Test func clickingTheChipAgainReadsTheCurrentChanges() async {
        let loader = MutableReviewLoader(repository: Self.repository, files: [Self.changedFile])
        let store = makeStore(loader: loader)
        await store.open(.changes(.uncommitted)).value

        loader.files = [Self.changedFile, Self.lockfile]
        await store.open(.changes(.uncommitted)).value

        #expect(store.diffFiles.map(\.path) == [Self.changedFile.path, Self.lockfile.path])
    }

    // MARK: Changes since the last load

    @Test func newChangesAreMarkedWithoutMovingTheRowsUntilTheReviewerRefreshes() async {
        let loader = MutableReviewLoader(repository: Self.repository, files: [Self.changedFile])
        let store = makeStore(loader: loader)
        await store.open(.changes(.uncommitted)).value
        let shownRows = store.diffRowsVersion

        await store.checkForChanges()?.value
        #expect(!store.hasNewChanges, "nothing changed yet")

        // The Pickle edits another file while the reviewer reads.
        loader.files = [Self.changedFile, Self.lockfile]
        await store.checkForChanges()?.value
        #expect(store.hasNewChanges)
        #expect(store.diffRowsVersion == shownRows, "the rows on screen stay where they are")
        #expect(store.diffFiles.map(\.path) == [Self.changedFile.path])

        await store.refresh().value
        #expect(!store.hasNewChanges)
        #expect(store.diffFiles.map(\.path) == [Self.changedFile.path, Self.lockfile.path])
    }

    @Test func refreshingWithNothingNewLeavesTheRowsAlone() async {
        let loader = MutableReviewLoader(repository: Self.repository, files: [Self.changedFile])
        let store = makeStore(loader: loader)
        await store.open(.changes(.uncommitted)).value
        let shownRows = store.diffRowsVersion

        await store.refresh().value

        #expect(store.diffRowsVersion == shownRows, "an unchanged diff is not rebuilt under the reviewer")
    }

    // MARK: Layout

    @Test func choosingSideBySideRebuildsTheRowsAndSavesTheChoice() async {
        let saved = SavedLayouts()
        let store = PickyReviewStore(
            context: PickyReviewSessionContext(sessionID: "pickle", title: "Pickle", cwd: "/repo", isRunning: { false }, send: { _ in }),
            loader: FakeReviewLoader(repository: Self.repository, diffs: [.uncommitted: [Self.changedFile]]),
            layoutPreference: PickyReviewLayoutPreference(load: { .unified }, save: { saved.values.append($0) })
        )
        await store.open(.changes(.uncommitted)).value
        #expect(store.diffRows.contains(.line(PickyReviewLineRef(file: 0, hunk: 0, line: 0))))

        store.select(layout: .split)

        #expect(saved.values == [.split])
        #expect(store.diffRows.contains(.splitLine(PickyReviewSplitRef(file: 0, hunk: 0, left: 0, right: 1))))
        #expect(store.diffRows.contains(.splitLine(PickyReviewSplitRef(file: 0, hunk: 0, left: 2, right: 2))))
        #expect(!store.diffRows.contains { if case .line = $0 { return true } else { return false } })
    }

    @Test func theLayoutChoiceLivesInSettingsAndAnUnknownValueFallsBack() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("picky-review-layout-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let url = directory.appendingPathComponent("settings.json")
        let settingsStore = PickySettingsStore(url: url)

        #expect(PickyReviewLayoutPreference.backed(by: settingsStore).load() == .unified)
        PickyReviewLayoutPreference.backed(by: settingsStore).save(.split)
        await PickySettingsPersistenceCoordinator.shared(for: settingsStore).flush()
        #expect(PickyReviewLayoutPreference.backed(by: settingsStore).load() == .split)

        // A value written by a newer build must not reset the rest of the file.
        var json = try #require(try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        json["reviewDiffLayout"] = "threePane"
        json["reportViewerOutlinePresented"] = true
        try JSONSerialization.data(withJSONObject: json).write(to: url)
        #expect(settingsStore.load().reviewDiffLayout == .unified)
        #expect(settingsStore.load().reportViewerOutlinePresented)
    }

    // MARK: Comments
    // MARK: Comments

    @Test func savedCommentsCanBeEditedAndEmptyingAnEditKeepsTheOriginal() async throws {
        let store = makeStore(loader: FakeReviewLoader(repository: Self.repository, diffs: [.uncommitted: [Self.changedFile]]))
        await store.open(.changes(.uncommitted)).value
        let anchor = PickyReviewLineAnchor(path: Self.changedFile.path, side: .new, startLine: 1, endLine: 1)

        #expect(store.beginDraft(anchor: anchor, excerpt: "new", origin: .changes))
        store.submitDraft(text: "  First thought  ")
        let comment = try #require(store.comments.first)
        #expect(comment.text == "First thought")

        #expect(store.beginEditing(commentID: comment.id, origin: .files))
        #expect(store.draftText == "First thought")
        store.submitDraft(text: "Second thought")
        #expect(store.comments.map(\.text) == ["Second thought"])

        #expect(store.beginEditing(commentID: comment.id, origin: .changes))
        store.submitDraft(text: "   ")
        #expect(store.comments.map(\.text) == ["Second thought"])

        store.deleteComment(id: comment.id)
        #expect(store.comments.isEmpty)
    }

    @Test func aCommentOnRemovedLinesRemembersWhichScopeNumberedThem() async throws {
        let store = makeStore(loader: FakeReviewLoader(repository: Self.repository, diffs: [.uncommitted: [Self.changedFile], .branch: [Self.changedFile]]))
        await store.open(.changes(.branch)).value

        store.beginDraft(anchor: PickyReviewLineAnchor(path: Self.changedFile.path, side: .old, startLine: 1, endLine: 1), excerpt: "old", origin: .changes)
        store.submitDraft(text: "Why remove this?")

        #expect(store.comments.first?.anchor.revision == .commit(FakeReviewLoader.forkPoint))
        #expect(store.diffRows.contains(.comment(index: 0)))
        await store.select(scope: .uncommitted)?.value
        #expect(!store.diffRows.contains(.comment(index: 0)))
    }

    @Test func aNewDraftNeverReplacesUnsentTextInTheOpenEditor() async {
        let store = makeStore(loader: FakeReviewLoader(repository: Self.repository, diffs: [.uncommitted: [Self.changedFile]]))
        await store.open(.changes(.uncommitted)).value
        let first = PickyReviewLineAnchor(path: Self.changedFile.path, side: .new, startLine: 1, endLine: 1)
        let second = PickyReviewLineAnchor(path: Self.changedFile.path, side: .new, startLine: 2, endLine: 2)

        store.beginDraft(anchor: first, excerpt: "", origin: .changes)
        store.draftText = "half-written note"

        #expect(!store.beginDraft(anchor: second, excerpt: "", origin: .changes))
        #expect(store.draft?.anchor == first)
        #expect(store.draftText == "half-written note")
    }

    // MARK: By commit

    private static let commitFile = PickyReviewFileDiff(
        path: "Sources/App.swift",
        status: .modified,
        hunks: [PickyReviewHunk(header: "@@ -1,2 +1,3 @@", lines: [
            PickyReviewDiffLine(kind: .context, oldNumber: 1, newNumber: 1, text: "old"),
            PickyReviewDiffLine(kind: .addition, oldNumber: 0, newNumber: 2, text: "added in the commit"),
            PickyReviewDiffLine(kind: .context, oldNumber: 2, newNumber: 3, text: "same"),
        ])]
    )

    private static func commit(_ hash: String, _ subject: String, inBase: Bool = false) -> PickyReviewCommit {
        PickyReviewCommit(hash: hash, shortHash: String(hash.prefix(4)), subject: subject, author: "Picky", date: Date(timeIntervalSince1970: 1_775_000_000), isInBase: inBase)
    }

    private static let history = [
        commit("c3c3c3c3", "Third"),
        commit("c2c2c2c2", "Second"),
        commit("c1c1c1c1", "First", inBase: true),
    ]

    @Test func byCommitOpensTheNewestCommitAndStepsThroughTheHistory() async {
        let readme = PickyReviewFileDiff(path: "README.md", status: .modified, hunks: Self.commitFile.hunks)
        let loader = FakeReviewLoader(
            repository: Self.repository,
            diffs: [.uncommitted: [Self.changedFile], .commit("c3c3c3c3"): [Self.commitFile], .commit("c2c2c2c2"): [readme]],
            commits: Self.history
        )
        let store = makeStore(loader: loader)
        await store.open(.changes(.uncommitted)).value

        await store.select(scopeKind: .commits)?.value
        #expect(store.scope == .commit("c3c3c3c3"))
        #expect(store.selectedCommit?.subject == "Third")
        #expect(store.diffFiles.map(\.path) == ["Sources/App.swift"])
        #expect(store.adjacentCommit(.newer) == nil)

        await store.selectAdjacentCommit(.older)?.value
        #expect(store.scope == .commit("c2c2c2c2"))
        #expect(store.diffFiles.map(\.path) == ["README.md"])
        await store.selectAdjacentCommit(.older)?.value
        #expect(store.adjacentCommit(.older) == nil)
        #expect(store.diffFiles.isEmpty)

        // Coming back to By Commit reopens the commit looked at last.
        await store.select(scope: .uncommitted)?.value
        await store.select(scopeKind: .commits)?.value
        #expect(store.scope == .commit("c1c1c1c1"))
    }

    @Test func aCommentInACommitStaysWithThatCommitAndNamesItWhenSent() async throws {
        let loader = FakeReviewLoader(
            repository: Self.repository,
            diffs: [.uncommitted: [Self.changedFile], .commit("c3c3c3c3"): [Self.commitFile]],
            commits: Self.history
        )
        let store = makeStore(loader: loader)
        await store.open(.changes(.uncommitted)).value
        await store.select(commit: "c3c3c3c3")?.value

        store.beginDraft(anchor: PickyReviewLineAnchor(path: Self.commitFile.path, side: .new, startLine: 2, endLine: 2), excerpt: "added in the commit", origin: .changes)
        store.submitDraft(text: "Name this better")

        #expect(store.diffRows.contains(.comment(index: 0)))
        #expect(store.commentCount(path: Self.commitFile.path) == 1)
        let message = try #require(store.pendingMessage())
        #expect(message.contains("## \(Self.commitFile.path) (\(L10n.t("hud.review.prompt.atCommit", "c3c3")))"))

        // Line 2 of the working tree is a different line: the comment does not follow.
        await store.select(scope: .uncommitted)?.value
        #expect(!store.diffRows.contains(.comment(index: 0)))
        #expect(store.commentCount(path: Self.commitFile.path) == 0)
        store.openFile(path: Self.commitFile.path, line: nil)
        try await waitUntil { !store.fileRows.isEmpty }
        #expect(store.fileRows.contains(.line(2)))
        #expect(!store.fileRows.contains(.comment(index: 0)))
    }

    @Test func theFilesViewerShowsTheFilesAsTheyWereInTheCommit() async throws {
        let loader = FakeReviewLoader(
            repository: Self.repository,
            diffs: [.uncommitted: [Self.changedFile], .commit("c3c3c3c3"): [Self.commitFile]],
            commits: Self.history,
            files: [.commit("c3c3c3c3"): [Self.commitFile.path: ["old", "added in the commit", "same"]]]
        )
        let store = makeStore(loader: loader)
        await store.open(.changes(.uncommitted)).value
        store.openFile(path: Self.commitFile.path, line: nil)
        try await waitUntil { store.openFile == .loaded(.text(lines: ["new", "same"], isTruncated: false)) }

        await store.select(commit: "c3c3c3c3")?.value
        #expect(store.openFile == .loaded(.text(lines: ["old", "added in the commit", "same"], isTruncated: false)))
        #expect(store.listing.value?.paths == [Self.commitFile.path])

        await store.select(scope: .uncommitted)?.value
        #expect(store.openFile == .loaded(.text(lines: ["new", "same"], isTruncated: false)))
        #expect(store.listing.value?.paths == ["README.md", "Sources/App.swift"])
    }

    @Test func theAlwaysAvailableEntryOpensTodaysFilesEvenWhenACommitWasLeftOpen() async {
        let loader = FakeReviewLoader(
            repository: Self.repository,
            diffs: [.commit("c3c3c3c3"): [Self.commitFile]],
            commits: Self.history,
            files: [.commit("c3c3c3c3"): [Self.commitFile.path: ["old", "added in the commit", "same"]]]
        )
        let store = makeStore(loader: loader)
        await store.open(.changes(.uncommitted)).value
        await store.select(commit: "c3c3c3c3")?.value

        // Nothing is uncommitted or on the branch, so the entry lands on the file tree.
        await store.open(.automatic).value

        #expect(store.mode == .files)
        #expect(store.scope == .uncommitted)
        #expect(store.listing.value?.paths == ["README.md", "Sources/App.swift"])
    }

    @Test func aCommentOnRemovedLinesStaysWithItsCommitWhenHEADMoves() async throws {
        let loader = MutableReviewLoader(repository: Self.repository, files: [Self.changedFile])
        loader.oldSides = [.uncommitted: "head1111"]
        let store = makeStore(loader: loader)
        await store.open(.changes(.uncommitted)).value
        store.beginDraft(anchor: PickyReviewLineAnchor(path: Self.changedFile.path, side: .old, startLine: 1, endLine: 1), excerpt: "old", origin: .changes)
        store.submitDraft(text: "Keep this line")
        #expect(store.diffRows.contains(.comment(index: 0)))

        // The Pickle commits: HEAD moves to c2, whose parent is head1111.
        loader.commits = [Self.commit("c2c2c2c2", "Commit the change")]
        loader.oldSides = [.uncommitted: "c2c2c2c2", .commit("c2c2c2c2"): "head1111"]
        await store.refresh().value
        // Removed line 1 of head1111 is not removed line 1 of c2.
        #expect(!store.diffRows.contains(.comment(index: 0)))

        // The commit that removed the line shows the comment again.
        await store.select(commit: "c2c2c2c2")?.value
        #expect(store.diffRows.contains(.comment(index: 0)))
        let message = try #require(store.pendingMessage())
        #expect(message.contains("## \(Self.changedFile.path) (\(L10n.t("hud.review.prompt.atCommit", "head111")))"))
    }

    @Test func startingACommentSavesTextLeftInAnEditorThatIsOutOfView() async {
        let loader = FakeReviewLoader(
            repository: Self.repository,
            diffs: [.uncommitted: [Self.changedFile], .commit("c3c3c3c3"): [Self.commitFile]],
            commits: Self.history
        )
        let store = makeStore(loader: loader)
        await store.open(.changes(.uncommitted)).value
        store.beginDraft(anchor: PickyReviewLineAnchor(path: Self.changedFile.path, side: .old, startLine: 1, endLine: 1), excerpt: "old", origin: .changes)
        store.draftText = "Half-written thought"

        // On screen, the open editor keeps its place.
        #expect(!store.beginDraft(anchor: PickyReviewLineAnchor(path: Self.changedFile.path, side: .new, startLine: 2, endLine: 2), excerpt: "same", origin: .changes))

        // In a commit, that editor is out of view: a new comment keeps its text as a comment.
        await store.select(commit: "c3c3c3c3")?.value
        #expect(!store.diffRows.contains(.draft))
        #expect(store.beginDraft(anchor: PickyReviewLineAnchor(path: Self.commitFile.path, side: .new, startLine: 2, endLine: 2), excerpt: "added", origin: .changes))
        #expect(store.comments.map(\.text) == ["Half-written thought"])
        #expect(store.draft?.anchor.path == Self.commitFile.path)
        #expect(store.diffRows.contains(.draft))
    }

    @Test func everyUnsentCommentIsListedForSendingWhereverItWasWritten() async throws {
        let loader = FakeReviewLoader(
            repository: Self.repository,
            diffs: [.uncommitted: [Self.changedFile], .commit("c3c3c3c3"): [Self.commitFile]],
            commits: Self.history
        )
        let store = makeStore(loader: loader)
        await store.open(.changes(.uncommitted)).value
        store.beginDraft(anchor: PickyReviewLineAnchor(path: Self.changedFile.path, side: .new, startLine: 1, endLine: 1), excerpt: "new", origin: .changes)
        store.submitDraft(text: "Working tree note")
        await store.select(commit: "c3c3c3c3")?.value
        store.beginDraft(anchor: PickyReviewLineAnchor(path: Self.commitFile.path, side: .new, startLine: 2, endLine: 2), excerpt: "added", origin: .changes)
        store.submitDraft(text: "Commit note")

        // The commit view shows only its own comment, but both are listed for sending.
        #expect(store.diffRows.filter { if case .comment = $0 { return true } else { return false } }.count == 1)
        #expect(store.pendingComments.map(\.text) == ["Working tree note", "Commit note"])

        let workingTreeNote = try #require(store.pendingComments.first)
        store.deleteComment(id: workingTreeNote.id)
        #expect(store.pendingComments.map(\.text) == ["Commit note"])
        #expect(try #require(store.pendingMessage()).contains("Working tree note") == false)
    }

    @Test func closingTheWindowDuringAScopeSwitchKeepsItsContentReleased() async throws {
        let loader = FakeReviewLoader(repository: Self.repository, diffs: [.uncommitted: [Self.changedFile], .branch: [Self.changedFile]])
        let store = makeStore(loader: loader)
        await store.open(.changes(.uncommitted)).value
        store.openFile(path: Self.changedFile.path, line: 1)
        try await waitUntil { store.openFile.value != nil }

        let switching = store.select(scope: .branch)
        store.releaseLoadedContent()
        await switching?.value

        #expect(store.listing == .idle, "the file list was released with the window")
        #expect(store.openFile == .idle)
        #expect(store.fileScrollRequest == nil)
        #expect(store.treeNodes(mode: .changes, query: "", changedOnly: false).isEmpty, "no tree of the closed window lingers")
    }

    @Test func aRefreshMovesOffACommitThatLeftTheHistory() async {
        let mutable = MutableReviewLoader(repository: Self.repository, files: [Self.changedFile])
        mutable.commits = Self.history
        let store = makeStore(loader: mutable)
        await store.open(.changes(.uncommitted)).value
        await store.select(commit: "c3c3c3c3")?.value

        mutable.commits = [Self.commit("c4c4c4c4", "Amended third")] + Self.history.dropFirst()
        await store.refresh().value

        #expect(store.scope == .commit("c4c4c4c4"))
    }

    private func waitUntil(_ predicate: () -> Bool) async throws {
        for _ in 0..<200 {
            if predicate() { return }
            try await Task.sleep(nanoseconds: 5_000_000)
        }
        Issue.record("condition not met")
    }

    // MARK: Sidebar width

    @Test func theSidebarWidthIsSavedAndStaysWithinTheWindow() async throws {
        let saved = SavedWidths()
        let store = PickyReviewStore(
            context: PickyReviewSessionContext(sessionID: "pickle", title: "Pickle", cwd: "/repo", isRunning: { false }, send: { _ in }),
            loader: FakeReviewLoader(repository: Self.repository, diffs: [:]),
            layoutPreference: PickyReviewLayoutPreference(load: { .unified }, save: { _ in }, loadSidebarWidth: { 360 }, saveSidebarWidth: { saved.values.append($0) })
        )
        #expect(store.sidebarWidth == 360)

        store.setSidebarWidth(420)
        store.setSidebarWidth(nil)
        #expect(saved.values == [420, nil])

        #expect(PickyReviewSidebarWidthPolicy.width(saved: nil, windowWidth: 1_180) == 300)
        #expect(PickyReviewSidebarWidthPolicy.width(saved: 100, windowWidth: 1_180) == 200)
        #expect(PickyReviewSidebarWidthPolicy.width(saved: 900, windowWidth: 1_180) == 640)
        // A narrow window keeps room for the viewer.
        #expect(PickyReviewSidebarWidthPolicy.width(saved: 500, windowWidth: 800) == 380)

        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("picky-review-sidebar-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let settingsStore = PickySettingsStore(url: directory.appendingPathComponent("settings.json"))
        #expect(PickyReviewLayoutPreference.backed(by: settingsStore).loadSidebarWidth() == nil)
        PickyReviewLayoutPreference.backed(by: settingsStore).saveSidebarWidth(352)
        await PickySettingsPersistenceCoordinator.shared(for: settingsStore).flush()
        #expect(PickyReviewLayoutPreference.backed(by: settingsStore).loadSidebarWidth() == 352)
    }

    // MARK: Sending

    @Test func anOverallNoteAloneCanBeSentAndClearsAfterDelivery() async throws {
        let sent = SentMessages()
        let store = makeStore(loader: FakeReviewLoader(repository: Self.repository, diffs: [.uncommitted: [Self.changedFile]]), send: { sent.append($0) })
        await store.open(.changes(.uncommitted)).value
        #expect(!store.canSend)

        store.overallComment = "Looks good, ship it"
        #expect(store.canSend)
        await store.send()

        #expect(sent.messages.count == 1)
        #expect(sent.messages.first?.contains("Looks good, ship it") == true)
        #expect(store.overallComment.isEmpty)
        #expect(store.sendState == .idle)
    }

    @Test func deliveredCommentsAreMarkedSentAndAFailedSendKeepsThemPending() async throws {
        let store = makeStore(
            loader: FakeReviewLoader(repository: Self.repository, diffs: [.uncommitted: [Self.changedFile]]),
            send: { _ in throw FakeSendError.offline }
        )
        await store.open(.changes(.uncommitted)).value
        store.beginDraft(anchor: PickyReviewLineAnchor(path: Self.changedFile.path, side: .new, startLine: 1, endLine: 1), excerpt: "new", origin: .changes)
        store.submitDraft(text: "Please rename")

        await store.send()

        #expect(store.pendingCommentCount == 1)
        if case .failed = store.sendState {} else { Issue.record("expected a failed send state") }

        let sent = SentMessages()
        let delivering = makeStore(
            loader: FakeReviewLoader(repository: Self.repository, diffs: [.uncommitted: [Self.changedFile]]),
            send: { sent.append($0) }
        )
        await delivering.open(.changes(.uncommitted)).value
        delivering.beginDraft(anchor: PickyReviewLineAnchor(path: Self.changedFile.path, side: .new, startLine: 1, endLine: 1), excerpt: "new", origin: .changes)
        delivering.submitDraft(text: "Please rename")
        await delivering.send()

        #expect(sent.messages.first?.contains("Please rename") == true)
        #expect(sent.messages.first?.contains("> new") == true)
        #expect(delivering.pendingCommentCount == 0)
        #expect(delivering.comments.first?.isSent == true)
        #expect(!delivering.beginEditing(commentID: try #require(delivering.comments.first?.id), origin: .changes))
    }
}

private enum FakeSendError: Error {
    case offline
}

@MainActor
private final class SavedLayouts {
    var values: [PickyReviewDiffLayout] = []
}

@MainActor
private final class SentMessages {
    private(set) var messages: [String] = []
    func append(_ message: String) { messages.append(message) }
}

private struct FakeReviewLoader: PickyReviewLoading {
    let repository: PickyReviewRepository?
    let diffs: [PickyReviewScope: [PickyReviewFileDiff]]
    var commits: [PickyReviewCommit] = []
    /// Files per revision; the working tree when a revision is missing.
    var files: [PickyReviewRevision: [String: [String]]] = [:]

    func probe(cwd: String) async -> PickyReviewRepository? { repository }

    static let head = "head-commit"
    static let forkPoint = "fork-point-commit"

    func loadDiff(repository: PickyReviewRepository, scope: PickyReviewScope) async throws -> PickyReviewDiff {
        guard repository.isGitRepository else { throw PickyReviewLoadError.notGitRepository }
        // Each scope's removed lines count in a different commit, as with Git.
        let oldSide = switch scope {
        case .uncommitted: Self.head
        case .branch: Self.forkPoint
        case .commit(let hash): "parent-of-\(hash)"
        }
        return PickyReviewDiff(scope: scope, files: diffs[scope] ?? [], oldSideCommit: oldSide)
    }

    func listCommits(repository: PickyReviewRepository) async throws -> [PickyReviewCommit] { commits }

    func listFiles(repository: PickyReviewRepository, revision: PickyReviewRevision) async -> PickyReviewFileListing {
        if let tree = files[revision] { return PickyReviewFileListing(paths: tree.keys.sorted(), isTruncated: false) }
        return PickyReviewFileListing(paths: ["README.md", "Sources/App.swift"], isTruncated: false)
    }

    func readFile(repository: PickyReviewRepository, path: String, revision: PickyReviewRevision) async -> PickyReviewFileContent {
        if let tree = files[revision] { return tree[path].map { .text(lines: $0, isTruncated: false) } ?? .missing }
        return .text(lines: ["new", "same"], isTruncated: false)
    }
}

/// Loader whose working tree the test changes between loads.
private final class MutableReviewLoader: PickyReviewLoading, @unchecked Sendable {
    let repository: PickyReviewRepository
    private let lock = NSLock()
    private var storedFiles: [PickyReviewFileDiff]
    private var storedCommits: [PickyReviewCommit] = []
    private var storedOldSides: [PickyReviewScope: String] = [:]

    init(repository: PickyReviewRepository, files: [PickyReviewFileDiff]) {
        self.repository = repository
        storedFiles = files
    }

    var files: [PickyReviewFileDiff] {
        get { lock.withLock { storedFiles } }
        set { lock.withLock { storedFiles = newValue } }
    }

    var commits: [PickyReviewCommit] {
        get { lock.withLock { storedCommits } }
        set { lock.withLock { storedCommits = newValue } }
    }

    /// The commit each scope's old side counts in; Git's empty tree when missing.
    var oldSides: [PickyReviewScope: String] {
        get { lock.withLock { storedOldSides } }
        set { lock.withLock { storedOldSides = newValue } }
    }

    func probe(cwd: String) async -> PickyReviewRepository? { repository }

    func loadDiff(repository: PickyReviewRepository, scope: PickyReviewScope) async throws -> PickyReviewDiff {
        PickyReviewDiff(scope: scope, files: files, oldSideCommit: oldSides[scope] ?? PickyReviewGitService.emptyTreeHash)
    }

    func listCommits(repository: PickyReviewRepository) async throws -> [PickyReviewCommit] { commits }

    func listFiles(repository: PickyReviewRepository, revision: PickyReviewRevision) async -> PickyReviewFileListing {
        PickyReviewFileListing(paths: files.map(\.path), isTruncated: false)
    }

    func readFile(repository: PickyReviewRepository, path: String, revision: PickyReviewRevision) async -> PickyReviewFileContent {
        .text(lines: [], isTruncated: false)
    }
}

@MainActor
private final class SavedWidths {
    var values: [CGFloat?] = []
}
