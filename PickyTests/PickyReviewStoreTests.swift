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

    private static let otherFile = PickyReviewFileDiff(
        path: "Sources/Other.swift",
        status: .modified,
        hunks: changedFile.hunks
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

    // MARK: The Host does not answer

    /// A probe that fails says nothing about the folder: the window shows the failure with a refresh, stays in the viewer the
    /// reviewer chose, and keeps nothing of what the last answer showed (the timeline included).
    @Test func aFailedProbeKeepsTheModeShowsTheFailureAndClearsTheTimeline() async throws {
        let loader = UnreliableReviewLoader(repository: Self.repository, commits: Self.history)
        let store = makeStore(loader: loader)
        await store.open(.changes(.uncommitted)).value
        store.select(mode: .files)
        try await waitUntil { store.listing.value != nil }
        #expect(store.commits.value?.isEmpty == false)

        loader.probeFailure = PickyRepositoryQueryError.timedOut(seconds: 60)
        await store.refresh().value

        let message = L10n.t("hud.review.error.hostUnavailable")
        #expect(store.repository == .failed(message))
        #expect(store.listing == .failed(message))
        #expect(store.commits == .failed(message), "no commits of the repository read before stay on the timeline")
        #expect(store.workingTreeSummary == nil)
        #expect(store.mode == .files, "the reviewer's viewer is not switched by a failed read")
    }

    /// A load that was replaced by a newer one or whose window went away ends as a cancellation; that is not a failure to show.
    @Test func aCancelledProbeShowsNothing() async {
        let loader = UnreliableReviewLoader(repository: Self.repository, commits: [])
        loader.probeFailure = CancellationError()
        let store = makeStore(loader: loader)
        await store.open(.changes(.uncommitted)).value
        if case .failed = store.repository { Issue.record("a cancelled load must not show an error") }
        if case .failed = store.diff { Issue.record("a cancelled load must not show an error") }
    }

    /// The window closing ends the check in flight, so the Host stops computing for a window nobody looks at.
    @Test func closingTheWindowEndsTheCheckInFlightAndLetsTheNextOneStart() async throws {
        let loader = UnreliableReviewLoader(repository: Self.repository, commits: [])
        loader.checkParksUntilCancelled = true
        let store = makeStore(loader: loader)
        await store.open(.changes(.uncommitted)).value

        let check = store.checkForChanges()
        try await waitUntil { loader.checksStarted == 1 }
        #expect(store.checkForChanges() == nil, "one check at a time")

        store.releaseLoadedContent()

        try await waitUntil { loader.checksCancelled == 1 }
        await check?.value
        #expect(!store.hasNewChanges)
        #expect(loader.releaseCount == 1, "the loader drops what it remembered for the check")
        #expect(store.diff == .idle)

        // The next window starts clean and can check again.
        await store.open(.changes(.uncommitted)).value
        #expect(store.checkForChanges() != nil)
        store.stopCheckingForChanges()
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

    @Test func theTimelinePicksOneCommitOrARunOfCommitsAndMapsWholeRunsToTheChipScopes() async {
        let readme = PickyReviewFileDiff(path: "README.md", status: .modified, hunks: Self.commitFile.hunks)
        let loader = FakeReviewLoader(
            repository: Self.repository,
            diffs: [
                .uncommitted: [Self.changedFile],
                .branch: [Self.changedFile, readme],
                .commit("c3c3c3c3"): [Self.commitFile],
                .range(from: "c2c2c2c2", to: "c3c3c3c3"): [readme],
            ],
            commits: Self.history
        )
        let store = makeStore(loader: loader)
        await store.open(.changes(.uncommitted)).value

        // The base already has c1, so the timeline is the working tree and the branch's two commits.
        #expect(store.timeline.nodes.map(\.id) == [PickyReviewTimelineNode.workingTreeID, "c3c3c3c3", "c2c2c2c2"])
        #expect(store.timelineSelection == 0...0)

        await store.selectTimelineRow(id: "c3c3c3c3")?.value
        #expect(store.scope == .commit("c3c3c3c3"))
        #expect(store.diffFiles.map(\.path) == ["Sources/App.swift"])

        await store.selectTimeline(rows: 1...2)?.value
        #expect(store.scope == .range(from: "c2c2c2c2", to: "c3c3c3c3"))
        #expect(store.diffFiles.map(\.path) == ["README.md"])
        #expect(store.timelineSelection == 1...2)

        // From the oldest new commit through the working tree is the chip's whole branch.
        await store.selectTimelineFromHere(id: "c2c2c2c2")?.value
        #expect(store.scope == .branch)
        #expect(store.timelineSelection == 0...2)
        #expect(Set(store.diffFiles.map(\.path)) == ["README.md", "Sources/App.swift"])
    }

    @Test func aKeyboardSelectionStillSettlingIsNotMistakenForNewChanges() async {
        let loader = FakeReviewLoader(
            repository: Self.repository,
            diffs: [.uncommitted: [Self.changedFile], .commit("c3c3c3c3"): [Self.commitFile]],
            commits: Self.history
        )
        let store = makeStore(loader: loader)
        await store.open(.changes(.uncommitted)).value
        await store.selectTimelineRow(id: "c3c3c3c3")?.value

        // The scope is the working tree again, but its diff has not loaded: the commit's diff is still shown.
        let settling = store.selectTimeline(rows: 0...0, settle: .seconds(30))
        #expect(store.scope == .uncommitted)
        await store.checkForChanges()?.value

        #expect(store.hasNewChanges == false)
        settling?.cancel()
    }

    @Test func anotherBranchShowsItsNewCommitsWithoutAWorkingTreeAndTheOwnBranchComesBack() async {
        let other = [Self.commit("d2d2d2d2", "Other second"), Self.commit("d1d1d1d1", "Other first"), Self.commit("c1c1c1c1", "First", inBase: true)]
        let loader = FakeReviewLoader(
            repository: Self.repository,
            diffs: [.uncommitted: [Self.changedFile], .branch: [Self.changedFile]],
            commits: Self.history,
            branchCommits: ["other": other],
            branches: [PickyReviewBranch(name: "feature", tipCommit: "c3c3c3c3", committerDate: Date()), PickyReviewBranch(name: "other", tipCommit: "d2d2d2d2", committerDate: Date())]
        )
        let store = makeStore(loader: loader)
        await store.open(.changes(.uncommitted)).value

        await store.select(branch: "other")?.value
        #expect(store.shownBranchName == "other")
        #expect(store.timeline.nodes.map(\.id) == ["d2d2d2d2", "d1d1d1d1"])
        #expect(store.scope == .range(from: "d1d1d1d1", to: "d2d2d2d2"))
        #expect(store.scopeDescription(store.scope).contains("other"))

        await store.select(branch: "feature")?.value
        #expect(store.shownBranchName == "feature")
        #expect(store.timeline.nodes.first?.id == PickyReviewTimelineNode.workingTreeID)
        #expect(store.scope == .branch)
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

    @Test func theFilesViewerShowsTheNewestEndOfThePickAndCanStepToAnotherPointWithoutLosingIt() async throws {
        let loader = FakeReviewLoader(
            repository: Self.repository,
            diffs: [.uncommitted: [Self.changedFile], .range(from: "c2c2c2c2", to: "c3c3c3c3"): [Self.commitFile]],
            commits: Self.history,
            files: [
                .commit("c3c3c3c3"): [Self.commitFile.path: ["at third"]],
                .commit("c2c2c2c2"): [Self.commitFile.path: ["at second"]],
            ]
        )
        let store = makeStore(loader: loader)
        await store.open(.changes(.uncommitted)).value
        await store.selectTimeline(rows: 1...2)?.value
        let pick = store.scope

        store.openFile(path: Self.commitFile.path, line: nil)
        try await waitUntil { store.openFile == .loaded(.text(lines: ["at third"], isTruncated: false)) }
        #expect(store.filesPointIndex == 1)

        await store.selectFilesPoint(id: "c2c2c2c2")?.value
        #expect(store.openFile == .loaded(.text(lines: ["at second"], isTruncated: false)))
        #expect(store.filesPointIndex == 2)
        #expect(store.scope == pick)

        // A new pick in Changes brings the Files viewer back to that pick's newest end.
        await store.select(scope: .uncommitted)?.value
        #expect(store.filesPointIndex == 0)
        try await waitUntil { store.openFile == .loaded(.text(lines: ["new", "same"], isTruncated: false)) }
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

    @Test func aRefreshWhoseHistoryReadFailsStaysOnTheChosenCommit() async {
        let mutable = MutableReviewLoader(repository: Self.repository, files: [Self.commitFile])
        mutable.commits = Self.history
        let store = makeStore(loader: mutable)
        await store.open(.changes(.uncommitted)).value
        await store.select(commit: "c2c2c2c2")?.value
        #expect(store.scope == .commit("c2c2c2c2"))

        mutable.commitsFail = true
        await store.refresh().value

        #expect(store.scope == .commit("c2c2c2c2"), "a failed history read does not say the commit is gone")
        #expect(store.diff.value?.scope == .commit("c2c2c2c2"))
        #expect(store.diffFiles.map(\.path) == [Self.commitFile.path])
    }

    @Test func openingTheSameFileInAnotherScopeNeverShowsTheOldScopesText() async throws {
        let path = Self.commitFile.path
        let commitText = ["old", "added in the commit", "same"]
        let loader = FakeReviewLoader(
            repository: Self.repository,
            diffs: [.uncommitted: [Self.changedFile], .commit("c3c3c3c3"): [Self.commitFile]],
            commits: Self.history,
            files: [.commit("c3c3c3c3"): [path: commitText]]
        )
        let store = makeStore(loader: loader)
        await store.open(.changes(.uncommitted)).value
        store.openFile(path: path, line: nil)
        try await waitUntil { store.openFile == .loaded(.text(lines: ["new", "same"], isTruncated: false)) }
        store.select(mode: .changes)

        // Leaving the working tree while in Changes drops the text numbered for it.
        await store.select(commit: "c3c3c3c3")?.value
        #expect(store.openFile.value == nil)
        #expect(store.fileRows.isEmpty)

        // The diff header opens the same path again, now in the commit.
        store.openFile(path: path, line: nil)
        #expect(store.mode == .files)
        #expect(store.openFile.value == nil, "the commit's text is still being read")
        #expect(store.fileRows.isEmpty)
        try await waitUntil { store.openFile == .loaded(.text(lines: commitText, isTruncated: false)) && store.listing.value != nil }
        #expect(store.listing.value?.paths == [path], "the file list is the commit's, not the working tree's")

        // A comment on line 2 quotes and numbers the commit's line.
        store.beginDraft(anchor: PickyReviewLineAnchor(path: path, side: .new, startLine: 2, endLine: 2), excerpt: commitText[1], origin: .files)
        store.submitDraft(text: "Why add this?")
        #expect(store.comments.first?.anchor.revision == .commit("c3c3c3c3"))
        #expect(store.fileRows.contains(.comment(index: 0)))
        let message = try #require(store.pendingMessage())
        #expect(message.contains("## \(path) (\(L10n.t("hud.review.prompt.atCommit", "c3c3")))"))
        #expect(message.contains("> added in the commit"))
        #expect(!message.contains("> same"))

        // Back in the working tree the same path reads its own text again.
        await store.select(scope: .uncommitted)?.value
        #expect(store.openFile == .loaded(.text(lines: ["new", "same"], isTruncated: false)))
        #expect(!store.fileRows.contains(.comment(index: 0)))
    }

    @Test func returningToTheOriginalRevisionBeforeReopeningFilesDoesNotLeaveThemLoading() async throws {
        let path = Self.commitFile.path
        let loader = FakeReviewLoader(
            repository: Self.repository,
            diffs: [.uncommitted: [Self.changedFile], .commit("c3c3c3c3"): [Self.commitFile]],
            commits: Self.history,
            files: [.commit("c3c3c3c3"): [path: ["committed"]]]
        )
        let store = makeStore(loader: loader)
        await store.open(.changes(.uncommitted)).value
        store.openFile(path: path, line: nil)
        try await waitUntil { store.openFile.value != nil }
        store.select(mode: .changes)

        // Neither intermediate scope opens Files, so its old content has been dropped but not reread.
        await store.select(commit: "c3c3c3c3")?.value
        await store.select(scope: .uncommitted)?.value
        store.openFile(path: path, line: nil)
        try await waitUntil { store.openFile.value != nil && store.listing.value != nil }

        #expect(store.openFile == .loaded(.text(lines: ["new", "same"], isTruncated: false)))
        #expect(store.listing.value?.paths == ["README.md", "Sources/App.swift"])
        #expect(!store.fileRows.isEmpty)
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

    // MARK: Unsent work across restarts

    /// Quitting, updating, or a crash used to drop every unsent comment. A new
    /// store for the same Pickle (the next launch) now brings them back; sent
    /// comments and other Pickles' work stay out.
    @Test func unsentCommentsAndTheOverallNoteSurviveARestart() async throws {
        let suiteName = "PickyReviewDraftTests.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }
        let loader = FakeReviewLoader(repository: Self.repository, diffs: [.uncommitted: [Self.changedFile]])
        let anchor = PickyReviewLineAnchor(path: Self.changedFile.path, side: .new, startLine: 1, endLine: 1)
        func store(_ sessionID: String = "pickle", send: @escaping (String) async throws -> Void = { _ in }) -> PickyReviewStore {
            PickyReviewStore(
                context: PickyReviewSessionContext(sessionID: sessionID, title: "Pickle", cwd: "/repo", isRunning: { false }, send: send),
                loader: loader,
                draftPersistence: .userDefaults(defaults)
            )
        }

        let beforeQuit = store()
        await beforeQuit.open(.changes(.uncommitted)).value
        beforeQuit.beginDraft(anchor: anchor, excerpt: "new", origin: .changes)
        beforeQuit.submitDraft(text: "Please rename")
        beforeQuit.overallComment = "Check the tests too"
        // The note is typed, so it waits for the debounce instead of saving per keystroke.
        #expect(PickyReviewDraftPersistence.userDefaults(defaults).load("pickle")?.overallComment == "")
        beforeQuit.flushDraft()

        let sent = SentMessages()
        let afterRestart = store(send: { sent.append($0) })
        #expect(afterRestart.comments.map(\.text) == ["Please rename"])
        #expect(afterRestart.comments.first?.anchor == anchor)
        #expect(afterRestart.comments.first?.excerpt == "new")
        #expect(afterRestart.comments.first?.isSent == false)
        #expect(afterRestart.overallComment == "Check the tests too")
        #expect(store("other-pickle").comments.isEmpty)

        await afterRestart.open(.changes(.uncommitted)).value
        await afterRestart.send()
        #expect(sent.messages.count == 1)
        #expect(sent.messages.first?.contains("Please rename") == true)

        let afterDelivery = store()
        #expect(afterDelivery.comments.isEmpty)
        #expect(afterDelivery.overallComment.isEmpty)
        #expect(defaults.object(forKey: PickyReviewDraftPersistence.defaultsKey) == nil)
    }

    @Test func deletingTheLastUnsentCommentClearsWhatWasSaved() async throws {
        let suiteName = "PickyReviewDraftTests.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }
        let persistence = PickyReviewDraftPersistence.userDefaults(defaults)
        let store = PickyReviewStore(
            context: PickyReviewSessionContext(sessionID: "pickle", title: "Pickle", cwd: "/repo", isRunning: { false }, send: { _ in }),
            loader: FakeReviewLoader(repository: Self.repository, diffs: [.uncommitted: [Self.changedFile]]),
            draftPersistence: persistence
        )
        await store.open(.changes(.uncommitted)).value
        store.beginDraft(anchor: PickyReviewLineAnchor(path: Self.changedFile.path, side: .new, startLine: 1, endLine: 1), excerpt: "new", origin: .changes)
        store.submitDraft(text: "Temporary")
        #expect(persistence.load("pickle")?.comments.map(\.text) == ["Temporary"])

        store.deleteComment(id: try #require(store.comments.first).id)

        #expect(persistence.load("pickle") == nil)
    }

    /// A deleted Pickle's review must not come back: the saved entry goes, and a note still waiting on its
    /// debounce does not write it again when the window closes.
    @Test func discardingTheReviewRemovesWhatWasSavedAndWhatWasPending() async throws {
        let suiteName = "PickyReviewDraftTests.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }
        let persistence = PickyReviewDraftPersistence.userDefaults(defaults)
        let store = PickyReviewStore(
            context: PickyReviewSessionContext(sessionID: "pickle", title: "Pickle", cwd: "/repo", isRunning: { false }, send: { _ in }),
            loader: FakeReviewLoader(repository: Self.repository, diffs: [.uncommitted: [Self.changedFile]]),
            draftPersistence: persistence
        )
        await store.open(.changes(.uncommitted)).value
        store.beginDraft(anchor: PickyReviewLineAnchor(path: Self.changedFile.path, side: .new, startLine: 1, endLine: 1), excerpt: "new", origin: .changes)
        store.submitDraft(text: "Unsent")
        store.overallComment = "Pending note"
        #expect(persistence.load("pickle")?.comments.map(\.text) == ["Unsent"])

        store.discardDraft()
        store.flushDraft()

        #expect(persistence.load("pickle") == nil)
        #expect(defaults.object(forKey: PickyReviewDraftPersistence.defaultsKey) == nil)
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

    // MARK: Results that arrive late

    @Test func aLateAutomaticOpenCannotMoveTheWindowOffANewerRequestOrFillItsCache() async throws {
        let loader = ControlledReviewLoader(repository: Self.repository)
        loader.setDiff([Self.changedFile], for: .uncommitted)
        loader.setDiff([Self.lockfile], for: .branch)
        loader.hold(.diff(.uncommitted))
        let store = makeStore(loader: loader)

        let stale = store.open(.automatic)
        try await waitUntil { loader.parkedCount(.diff(.uncommitted)) == 1 }
        await store.open(.changes(.branch)).value
        #expect(store.scope == .branch)

        // The old request now finishes with what it read from the working tree.
        loader.release(.diff(.uncommitted))
        await stale.value
        #expect(store.scope == .branch, "the toolbar still describes the branch the diff shows")
        #expect(store.mode == .changes)
        #expect(store.diffFiles.map(\.path) == [Self.lockfile.path])
        #expect(store.diff.value?.scope == .branch)

        // What it read must not be served as the working tree's current diff.
        loader.setDiff([Self.changedFile, Self.lockfile], for: .uncommitted)
        await store.select(scope: .uncommitted)?.value
        #expect(store.diffFiles.map(\.path) == [Self.changedFile.path, Self.lockfile.path])
    }

    @Test func anAutomaticOpenCannotOverrideWhatTheReviewerReadOnTheBranchMeanwhile() async throws {
        let loader = ControlledReviewLoader(repository: Self.repository)
        loader.setDiff([], for: .uncommitted)
        loader.setDiff([Self.lockfile], for: .branch)
        loader.hold(.diff(.branch))
        let store = makeStore(loader: loader)

        // The automatic entry starts reading the branch and sees only the lockfile.
        let automatic = store.open(.automatic)
        try await waitUntil { loader.parkedCount(.diff(.branch)) == 1 }

        // Meanwhile the reviewer picks Branch, and the Pickle's newer edits are what they read.
        loader.setDiff([Self.changedFile], for: .branch)
        let choosing = store.select(scope: .branch)
        try await waitUntil { loader.parkedCount(.diff(.branch)) == 2 }
        loader.releaseNewest(.diff(.branch))
        await choosing?.value
        #expect(store.diffFiles.map(\.path) == [Self.changedFile.path])

        loader.release(.diff(.branch))
        await automatic.value
        #expect(store.scope == .branch)
        #expect(store.mode == .changes)
        #expect(store.diffFiles.map(\.path) == [Self.changedFile.path], "the older automatic read does not replace the reviewer's")

        // Nor does it come back later from the cache.
        await store.select(scope: .uncommitted)?.value
        await store.select(scope: .branch)?.value
        #expect(store.diffFiles.map(\.path) == [Self.changedFile.path])
    }

    @Test func aRefreshDoesNotUndoTheScopeTheReviewerChoseWhileGitWasBusy() async throws {
        let loader = ControlledReviewLoader(repository: Self.repository)
        loader.setDiff([Self.changedFile], for: .uncommitted)
        loader.setDiff([Self.lockfile], for: .branch)
        let store = makeStore(loader: loader)
        await store.open(.changes(.uncommitted)).value

        loader.hold(.probe)
        let refreshing = store.refresh()
        try await waitUntil { loader.parkedCount(.probe) == 1 }
        let switching = store.select(scope: .branch)
        loader.release(.probe)
        await refreshing.value
        await switching?.value

        #expect(store.scope == .branch)
        #expect(store.diff.value?.scope == .branch)
        #expect(store.diffFiles.map(\.path) == [Self.lockfile.path])
    }

    @Test func aFailedOrPendingDiffLeavesNoStaleTreeOrChangeMarks() async throws {
        let loader = ControlledReviewLoader(repository: Self.repository)
        loader.setDiff([Self.changedFile], for: .uncommitted)
        loader.failDiff(for: .branch)
        loader.hold(.diff(.branch))
        let store = makeStore(loader: loader)
        await store.open(.changes(.uncommitted)).value
        #expect(store.treeNodes(mode: .changes, query: "", changedOnly: false).flatMap(\.filePaths) == [Self.changedFile.path])
        store.openFile(path: Self.changedFile.path, line: nil)
        try await waitUntil { store.openFile.value != nil }
        #expect(store.openFileMarks != .none, "the open file shows its changes in the gutter")

        // While the branch diff loads, nothing of the working tree's diff is listed or marked.
        let rowsVersion = store.fileRowsVersion
        let switching = store.select(scope: .branch)
        try await waitUntil { loader.parkedCount(.diff(.branch)) == 1 }
        #expect(store.diffFiles.isEmpty)
        #expect(store.treeNodes(mode: .changes, query: "", changedOnly: false).isEmpty)
        #expect(store.openFileMarks == .none)
        #expect(store.fileRowsVersion > rowsVersion, "the file viewer redraws its cells with the new marks")

        // A failed load leaves the same: no files, no marks, no rows of the previous diff.
        loader.release(.diff(.branch))
        await switching?.value
        guard case .failed = store.diff else {
            Issue.record("expected the branch diff to fail")
            return
        }
        #expect(store.diffFiles.isEmpty)
        #expect(store.treeNodes(mode: .changes, query: "", changedOnly: false).isEmpty)
        #expect(store.openFileMarks == .none)
        #expect(store.diffRows.isEmpty)
    }

    @Test func viewedProgressCountsOnlyFilesOfTheDiffOnScreen() async {
        let loader = MutableReviewLoader(repository: Self.repository, files: [Self.changedFile])
        let store = makeStore(loader: loader)
        await store.open(.changes(.uncommitted)).value
        store.toggleViewed(path: Self.changedFile.path)
        #expect(store.viewedFileCount == 1)

        loader.files = [Self.otherFile]
        await store.refresh().value

        #expect(store.diffFiles.map(\.path) == [Self.otherFile.path])
        #expect(store.viewedFileCount == 0, "the new file was not viewed")
        #expect(store.currentDiffPath == Self.otherFile.path)
        #expect(store.diffRows.contains(.hunkHeader(file: 0, hunk: 0)), "the new file is open for review")
    }

    @Test func aViewedFileStaysViewedWhenAScopeWithOtherFilesComesAndGoes() async {
        let loader = FakeReviewLoader(
            repository: Self.repository,
            diffs: [.uncommitted: [Self.changedFile], .commit("c3c3c3c3"): [Self.otherFile]],
            commits: Self.history
        )
        let store = makeStore(loader: loader)
        await store.open(.changes(.uncommitted)).value
        store.toggleViewed(path: Self.changedFile.path)

        await store.select(commit: "c3c3c3c3")?.value
        #expect(store.diffFiles.map(\.path) == [Self.otherFile.path])
        #expect(store.viewedFileCount == 0, "the commit's file was not viewed")

        await store.select(scope: .uncommitted)?.value
        #expect(store.viewedFileCount == 1, "the file reviewed before is still reviewed")
        #expect(store.diffRows == [.fileHeader(file: 0), .fileGap(file: 0)])
    }

    @Test func aViewedFileNeedsReviewWhenItsReadStateOrModesChange() async {
        let empty = PickyReviewFileDiff(path: "file.txt", status: .modified, hunks: [])
        let cases: [(PickyReviewFileDiff, PickyReviewFileDiff)] = [
            (PickyReviewFileDiff(path: "file.txt", status: .modified, isUnreadable: true, hunks: []), empty),
            (PickyReviewFileDiff(path: "file.txt", status: .modified, isTruncated: true, hunks: Self.changedFile.hunks),
             PickyReviewFileDiff(path: "file.txt", status: .modified, hunks: Self.changedFile.hunks)),
            (empty, PickyReviewFileDiff(path: "file.txt", status: .modified, oldMode: "100644", newMode: "100755", hunks: [])),
        ]
        for (before, after) in cases {
            let loader = MutableReviewLoader(repository: Self.repository, files: [before])
            let store = makeStore(loader: loader)
            await store.open(.changes(.uncommitted)).value
            store.toggleViewed(path: before.path)
            #expect(store.viewedFileCount == 1)
            loader.files = [after]

            await store.refresh().value

            #expect(store.viewedFileCount == 0, "new read availability, completeness, or modes need another review")
            #expect(!store.collapsedPaths.contains(after.path))
        }
    }

    // MARK: The overall note in the send sheet

    /// The overall note is written in the send sheet. What is typed there is in the message at once, reaches the saved draft
    /// when the sheet closes, survives a restart, comes back when the sheet opens again, and is gone from both after delivery.
    @Test func anOverallNoteWrittenInTheSendSheetIsSentSavedAndClearedAfterDelivery() async throws {
        let suiteName = "PickyReviewDraftTests.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }
        let persistence = PickyReviewDraftPersistence.userDefaults(defaults)
        let sent = SentMessages()
        func store() -> PickyReviewStore {
            PickyReviewStore(
                context: PickyReviewSessionContext(sessionID: "pickle", title: "Pickle", cwd: "/repo", isRunning: { false }, send: { sent.append($0) }),
                loader: FakeReviewLoader(repository: Self.repository, diffs: [.uncommitted: [Self.changedFile]]),
                draftPersistence: persistence
            )
        }

        let first = store()
        await first.open(.changes(.uncommitted)).value
        let sheet = PickyReviewOverallNoteEditor(store: first)
        #expect(!sheet.canSend)

        sheet.text = "Ship it\nafter the tests pass"
        #expect(sheet.canSend)
        #expect(sheet.message?.contains("Ship it\nafter the tests pass") == true)
        // Keystrokes stay in the sheet; the window behind it does not redraw for each one.
        #expect(first.overallComment.isEmpty)

        sheet.push() // the sheet closes
        #expect(first.overallComment == "Ship it\nafter the tests pass")
        first.flushDraft() // quit
        #expect(persistence.load("pickle")?.overallComment == "Ship it\nafter the tests pass")

        let afterRestart = store()
        await afterRestart.open(.changes(.uncommitted)).value
        let reopened = PickyReviewOverallNoteEditor(store: afterRestart)
        #expect(reopened.text == "Ship it\nafter the tests pass")

        await reopened.send()

        #expect(sent.messages.count == 1)
        #expect(sent.messages.first?.contains("Ship it\nafter the tests pass") == true)
        #expect(reopened.text.isEmpty)
        #expect(afterRestart.overallComment.isEmpty)
        #expect(persistence.load("pickle") == nil)
    }

    /// The sheet locks its box while a send is on its way, but the note can still change under it (the sheet closed with
    /// typing not yet pushed). The delivered note clears; words that are newer than the send stay in the box and pending.
    @Test func typingInTheSheetDuringASendStaysPendingWhenTheSentNoteIsCleared() async throws {
        let gate = GatedSender()
        let store = makeStore(
            loader: FakeReviewLoader(repository: Self.repository, diffs: [.uncommitted: [Self.changedFile]]),
            send: { await gate.send($0) }
        )
        await store.open(.changes(.uncommitted)).value
        let sheet = PickyReviewOverallNoteEditor(store: store)
        sheet.text = "First thought"

        let sending = Task { await sheet.send() }
        try await waitUntil { gate.isWaiting }
        #expect(!sheet.canSend)
        sheet.text = "First thought, and a second"
        gate.finish()
        await sending.value

        #expect(gate.messages.first?.contains("First thought") == true)
        #expect(gate.messages.first?.contains("a second") == false)
        #expect(sheet.text == "First thought, and a second")
        sheet.push()
        #expect(store.overallComment == "First thought, and a second")
        #expect(store.canSend)
    }

    /// Quitting right after typing in the open sheet saves what was typed, though it had not reached the store yet. A
    /// deleted Pickle's sheet, closing after the review was discarded, saves nothing.
    @Test func quittingWithTheSheetOpenSavesItsTypingAndADiscardedReviewStaysGone() async throws {
        let suiteName = "PickyReviewDraftTests.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }
        let persistence = PickyReviewDraftPersistence.userDefaults(defaults)
        let store = PickyReviewStore(
            context: PickyReviewSessionContext(sessionID: "pickle", title: "Pickle", cwd: "/repo", isRunning: { false }, send: { _ in }),
            loader: FakeReviewLoader(repository: Self.repository, diffs: [.uncommitted: [Self.changedFile]]),
            draftPersistence: persistence
        )
        await store.open(.changes(.uncommitted)).value
        let sheet = PickyReviewOverallNoteEditor(store: store)

        sheet.text = "Typed just before quitting"
        store.flushDraft() // quit
        #expect(persistence.load("pickle")?.overallComment == "Typed just before quitting")

        sheet.text = "Typed while the Pickle was deleted"
        store.discardDraft() // the Pickle is deleted
        sheet.push() // then its window and sheet close
        store.flushDraft()
        try await Task.sleep(for: PickyReviewStore.draftSaveDelay + .milliseconds(200))
        #expect(persistence.load("pickle") == nil)
    }

    /// A failed send is about what it carried. Once the reviewer deletes all of it, a new comment is shown as pending
    /// instead of under the old failure.
    @Test func deletingEverythingAFailedSendCarriedForgetsTheFailure() async throws {
        let store = makeStore(
            loader: FakeReviewLoader(repository: Self.repository, diffs: [.uncommitted: [Self.changedFile]]),
            send: { _ in throw FakeSendError.offline }
        )
        await store.open(.changes(.uncommitted)).value
        let anchor = PickyReviewLineAnchor(path: Self.changedFile.path, side: .new, startLine: 1, endLine: 1)
        store.beginDraft(anchor: anchor, excerpt: "new", origin: .changes)
        store.submitDraft(text: "Please rename")
        await store.send()
        if case .failed = store.sendState {} else { Issue.record("expected a failed send state") }

        store.deleteComment(id: try #require(store.comments.first).id)
        store.beginDraft(anchor: anchor, excerpt: "new", origin: .changes)
        store.submitDraft(text: "A new thought")

        #expect(store.sendState == .idle)
        #expect(PickyReviewSendBarPresentation.make(pendingCount: store.pendingCommentCount, hasOverallComment: store.hasOverallComment,
                                                    sendState: store.sendState)
            == PickyReviewSendBarPresentation(status: .summary(L10n.t("hud.review.send.summary.comments", Int64(1))), action: .send(isEnabled: true)))
    }

    // MARK: Sending while writing

    @Test func aSendCountsOnlyWhatItCarriedWhileTheReviewerKeepsWriting() async throws {
        let gate = GatedSender()
        let store = makeStore(
            loader: FakeReviewLoader(repository: Self.repository, diffs: [.uncommitted: [Self.changedFile]]),
            send: { await gate.send($0) }
        )
        await store.open(.changes(.uncommitted)).value
        store.beginDraft(anchor: PickyReviewLineAnchor(path: Self.changedFile.path, side: .new, startLine: 1, endLine: 1), excerpt: "new", origin: .changes)
        store.submitDraft(text: "First comment")
        store.overallComment = "ORIGINAL NOTE"

        let sending = Task { await store.send() }
        try await waitUntil { gate.isWaiting }
        #expect(store.sendState == .sending)
        #expect(!store.canSend, "a second send cannot start")

        // The confirmation sheet was dismissed; the reviewer writes on.
        store.beginDraft(anchor: PickyReviewLineAnchor(path: Self.changedFile.path, side: .new, startLine: 2, endLine: 2), excerpt: "same", origin: .changes)
        store.submitDraft(text: "Second comment")
        store.overallComment = "NEW NOTE"
        gate.finish()
        await sending.value

        let first = try #require(gate.messages.first)
        #expect(first.contains("First comment") && first.contains("ORIGINAL NOTE"))
        #expect(!first.contains("Second comment") && !first.contains("NEW NOTE"))
        #expect(store.comments.map(\.isSent) == [true, false])
        #expect(store.pendingComments.map(\.text) == ["Second comment"])
        #expect(store.overallComment == "NEW NOTE")
        #expect(store.sendState == .idle)
        #expect(store.canSend)

        // Nothing written in the meantime was lost, and the next message carries only that.
        let again = Task { await store.send() }
        try await waitUntil { gate.isWaiting }
        gate.finish()
        await again.value
        let second = try #require(gate.messages.last)
        #expect(gate.messages.count == 2)
        #expect(second.contains("Second comment") && second.contains("NEW NOTE"))
        #expect(!second.contains("First comment") && !second.contains("ORIGINAL NOTE"))
        #expect(store.pendingCommentCount == 0)
        #expect(store.overallComment.isEmpty)
    }

    @Test func aCommentRewordedWhileSendingStaysPendingWithItsNewText() async throws {
        let gate = GatedSender()
        let store = makeStore(
            loader: FakeReviewLoader(repository: Self.repository, diffs: [.uncommitted: [Self.changedFile]]),
            send: { await gate.send($0) }
        )
        await store.open(.changes(.uncommitted)).value
        store.beginDraft(anchor: PickyReviewLineAnchor(path: Self.changedFile.path, side: .new, startLine: 1, endLine: 1), excerpt: "new", origin: .changes)
        store.submitDraft(text: "Rename this")
        let comment = try #require(store.comments.first)

        let sending = Task { await store.send() }
        try await waitUntil { gate.isWaiting }
        #expect(store.beginEditing(commentID: comment.id, origin: .changes))
        store.submitDraft(text: "Rename this to load")
        gate.finish()
        await sending.value

        #expect(gate.messages.first?.contains("Rename this to load") == false)
        #expect(store.pendingComments.map(\.text) == ["Rename this to load"], "the reworded comment was not delivered")
    }

    @Test func aCommentBeingEditedWhenItsSendFinishesIsNotRewrittenAfterDelivery() async throws {
        let gate = GatedSender()
        let store = makeStore(
            loader: FakeReviewLoader(repository: Self.repository, diffs: [.uncommitted: [Self.changedFile]]),
            send: { await gate.send($0) }
        )
        await store.open(.changes(.uncommitted)).value
        store.beginDraft(anchor: PickyReviewLineAnchor(path: Self.changedFile.path, side: .new, startLine: 1, endLine: 1), excerpt: "new", origin: .changes)
        store.submitDraft(text: "Rename this")
        let comment = try #require(store.comments.first)

        let sending = Task { await store.send() }
        try await waitUntil { gate.isWaiting }
        #expect(store.beginEditing(commentID: comment.id, origin: .changes))
        gate.finish()
        await sending.value

        // The delivered comment keeps the words that were sent; the editor now starts a new comment.
        store.submitDraft(text: "Rename this to load")
        #expect(store.comments.map(\.text) == ["Rename this", "Rename this to load"])
        #expect(store.comments.map(\.isSent) == [true, false])
    }

    // MARK: Renamed and cut-off files

    @Test func aCommentOnALineRemovedFromARenamedFileNamesThePathThatExistedAtTheOldSide() async throws {
        let renamed = PickyReviewFileDiff(path: "new/name.swift", previousPath: "old/name.swift", status: .renamed, hunks: [
            PickyReviewHunk(header: "@@ -4,3 +4,2 @@", lines: [
                PickyReviewDiffLine(kind: .context, oldNumber: 4, newNumber: 4, text: "line 4"),
                PickyReviewDiffLine(kind: .deletion, oldNumber: 5, newNumber: 0, text: "line 5"),
                PickyReviewDiffLine(kind: .context, oldNumber: 6, newNumber: 5, text: "line 6"),
            ]),
        ])
        let sent = SentMessages()
        let store = makeStore(
            loader: FakeReviewLoader(repository: Self.repository, diffs: [.uncommitted: [renamed]]),
            send: { sent.append($0) }
        )
        await store.open(.changes(.uncommitted)).value
        let file = try #require(store.diffFiles.first)
        let removed = try #require(file.hunks.flatMap(\.lines).first { $0.kind == .deletion })

        // The viewer's own selection path builds the anchor; the store numbers, keeps, and sends it.
        let anchor = try #require(PickyReviewDraftAnchor.anchor(path: file.path, previousPath: file.previousPath, lines: [removed], side: .old))
        #expect(store.beginDraft(anchor: anchor, excerpt: removed.text, origin: .changes))
        store.submitDraft(text: "Why drop this?")
        let comment = try #require(store.comments.first)
        #expect(comment.anchor.covers(path: "new/name.swift", side: .old, line: removed.oldNumber, numbering: store.diffNumbering), "it still shows on the renamed file")
        // The location the message names is the one at the commit it names.
        #expect(comment.anchor.revisionPath == "old/name.swift")
        #expect(comment.anchor.revision == .commit(FakeReviewLoader.head))

        await store.send()
        let message = try #require(sent.messages.first)
        #expect(message.contains("## old/name.swift ("))
        #expect(!message.contains("## new/name.swift"))
        #expect(message.contains("Why drop this?"))
    }

    @Test func aFileThatWasOnlyPartlyReadSaysSoAndAFullyReadOneDoesNot() async throws {
        func lines(_ count: Int) -> [PickyReviewDiffLine] {
            (1...count).map { PickyReviewDiffLine(kind: .addition, oldNumber: 0, newNumber: $0, text: "row \($0)") }
        }
        let big = PickyReviewFileDiff(path: "big.log", status: .added, isTruncated: true, hunks: [PickyReviewHunk(header: "@@ -0,0 +1,1000 @@", lines: lines(1000))])
        let small = PickyReviewFileDiff(path: "small.txt", status: .added, hunks: [PickyReviewHunk(header: "@@ -0,0 +1 @@", lines: lines(1))])

        // Both the automatic and the explicit open reach the same rows.
        for request in [PickyReviewOpenRequest.automatic, .changes(.uncommitted)] {
            let store = makeStore(loader: FakeReviewLoader(repository: Self.repository, diffs: [.uncommitted: [big, small]]))
            await store.open(request).value
            let bigIndex = try #require(store.diffFiles.firstIndex { $0.path == "big.log" })
            let smallIndex = try #require(store.diffFiles.firstIndex { $0.path == "small.txt" })
            func notices(of file: Int) -> Int { store.diffRows.filter { $0 == .truncatedNotice(file: file) }.count }

            // Default: a file this long starts collapsed, and the warning still shows.
            #expect(store.collapsedPaths.contains("big.log"))
            #expect(notices(of: bigIndex) == 1)
            #expect(notices(of: smallIndex) == 0)
            let collapsedHeader = try #require(store.diffRows.firstIndex(of: .fileHeader(file: bigIndex)))
            #expect(store.diffRows[collapsedHeader + 1] == .notice(file: bigIndex))
            #expect(store.diffRows[collapsedHeader + 2] == .truncatedNotice(file: bigIndex))
            #expect(store.diffRows[collapsedHeader + 3] == .fileGap(file: bigIndex))

            // Expanded: the notice closes the file after the last line shown, once.
            store.toggleCollapsed(path: "big.log")
            #expect(notices(of: bigIndex) == 1)
            let noticeRow = try #require(store.diffRows.firstIndex(of: .truncatedNotice(file: bigIndex)))
            #expect(store.diffRows[noticeRow + 1] == .fileGap(file: bigIndex))
            if case .line = store.diffRows[noticeRow - 1] {} else { Issue.record("the notice should follow the last line") }

            // Marked viewed, the file collapses again and the warning stays, once.
            store.toggleViewed(path: "big.log")
            #expect(store.collapsedPaths.contains("big.log"))
            #expect(notices(of: bigIndex) == 1)
            #expect(notices(of: smallIndex) == 0)
        }
    }

    @Test func aFileTheHostCouldNotReadIsNotReportedAsEmpty() {
        let file = PickyReviewFileDiff(path: "locked.txt", status: .added, isUnreadable: true, hunks: [])
        let rows = PickyReviewDiffRowBuilder.build(files: [file], numbering: PickyReviewDiff(scope: .uncommitted, files: [file]).numbering, collapsedPaths: [], comments: [], draft: nil).rows
        #expect(rows == [.fileHeader(file: 0), .notice(file: 0), .fileGap(file: 0)])
        let message = PickyReviewNoLinesNotice.message(for: file)
        #expect(message != L10n.t("hud.review.notice.emptyFile"))
        #expect(message == L10n.t("hud.review.file.unreadable"))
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
    /// Commits of the other local branches, by name.
    var branchCommits: [String: [PickyReviewCommit]] = [:]
    var branches: [PickyReviewBranch] = []
    /// Files per revision; the working tree when a revision is missing.
    var files: [PickyReviewRevision: [String: [String]]] = [:]

    func probe(cwd: String) async -> PickyReviewRepository? { repository }

    func listCommits(repository: PickyReviewRepository, branch: String?) async throws -> [PickyReviewCommit] {
        branch.map { branchCommits[$0] ?? [] } ?? commits
    }

    func listBranches(repository: PickyReviewRepository) async -> [PickyReviewBranch] { branches }

    static let head = "head-commit"
    static let forkPoint = "fork-point-commit"

    func loadDiff(repository: PickyReviewRepository, scope: PickyReviewScope) async throws -> PickyReviewDiff {
        guard repository.isGitRepository else { throw PickyReviewLoadError.notGitRepository }
        // Each scope's removed lines count in a different commit, as with Git.
        let oldSide = switch scope {
        case .uncommitted: Self.head
        case .branch: Self.forkPoint
        case .commit(let hash): "parent-of-\(hash)"
        case .range(let from, _): "parent-of-\(from)"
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
    private var storedCommitsFail = false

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

    /// Makes the history read fail, as when Git cannot list commits for a moment.
    var commitsFail: Bool {
        get { lock.withLock { storedCommitsFail } }
        set { lock.withLock { storedCommitsFail = newValue } }
    }

    /// The commit each scope's old side counts in; Git's empty tree when missing.
    var oldSides: [PickyReviewScope: String] {
        get { lock.withLock { storedOldSides } }
        set { lock.withLock { storedOldSides = newValue } }
    }

    func probe(cwd: String) async -> PickyReviewRepository? { repository }

    func loadDiff(repository: PickyReviewRepository, scope: PickyReviewScope) async throws -> PickyReviewDiff {
        PickyReviewDiff(scope: scope, files: files, oldSideCommit: oldSides[scope] ?? PickyReviewDiff.emptyTreeHash)
    }

    func listCommits(repository: PickyReviewRepository) async throws -> [PickyReviewCommit] {
        if commitsFail { throw PickyReviewLoadError.gitFailed("history unavailable") }
        return commits
    }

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

@MainActor
private final class GatedSender {
    private(set) var messages: [String] = []
    private var continuation: CheckedContinuation<Void, Never>?

    var isWaiting: Bool { continuation != nil }

    /// Takes the message and does not return until `finish()`.
    func send(_ message: String) async {
        messages.append(message)
        await withCheckedContinuation { continuation = $0 }
    }

    func finish() {
        continuation?.resume()
        continuation = nil
    }
}

/// Loader whose reads can be parked and released by the test, to decide the
/// order in which overlapping loads finish.
private final class ControlledReviewLoader: PickyReviewLoading, @unchecked Sendable {
    enum Gate: Hashable {
        case probe
        case diff(PickyReviewScope)
    }

    let repository: PickyReviewRepository
    private let lock = NSLock()
    private var diffs: [PickyReviewScope: [PickyReviewFileDiff]] = [:]
    private var failing: Set<PickyReviewScope> = []
    private var held: Set<Gate> = []
    private var parked: [Gate: [CheckedContinuation<Void, Never>]] = [:]

    init(repository: PickyReviewRepository) {
        self.repository = repository
    }

    func setDiff(_ files: [PickyReviewFileDiff], for scope: PickyReviewScope) {
        lock.withLock { diffs[scope] = files }
    }

    func failDiff(for scope: PickyReviewScope) {
        lock.withLock { _ = failing.insert(scope) }
    }

    func hold(_ gate: Gate) {
        lock.withLock { _ = held.insert(gate) }
    }

    func parkedCount(_ gate: Gate) -> Int {
        lock.withLock { parked[gate]?.count ?? 0 }
    }

    func release(_ gate: Gate) {
        let waiting = lock.withLock { () -> [CheckedContinuation<Void, Never>] in
            held.remove(gate)
            return parked.removeValue(forKey: gate) ?? []
        }
        waiting.forEach { $0.resume() }
    }

    /// Lets only the read that parked last through; the gate stays closed for the rest.
    func releaseNewest(_ gate: Gate) {
        let newest = lock.withLock { parked[gate]?.popLast() }
        newest?.resume()
    }

    private func passGate(_ gate: Gate) async {
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            let isOpen = lock.withLock { () -> Bool in
                guard held.contains(gate) else { return true }
                parked[gate, default: []].append(continuation)
                return false
            }
            if isOpen { continuation.resume() }
        }
    }

    func probe(cwd: String) async -> PickyReviewRepository? {
        await passGate(.probe)
        return repository
    }

    func loadDiff(repository: PickyReviewRepository, scope: PickyReviewScope) async throws -> PickyReviewDiff {
        // What Git holds when the read starts, not when the test lets it finish.
        let (files, fails) = lock.withLock { (diffs[scope] ?? [], failing.contains(scope)) }
        await passGate(.diff(scope))
        if fails { throw PickyReviewLoadError.gitFailed("diff unavailable") }
        return PickyReviewDiff(scope: scope, files: files, oldSideCommit: "old-\(scope.revision)")
    }

    func listCommits(repository: PickyReviewRepository) async throws -> [PickyReviewCommit] { [] }

    func listFiles(repository: PickyReviewRepository, revision: PickyReviewRevision) async -> PickyReviewFileListing {
        PickyReviewFileListing(paths: lock.withLock { diffs[.uncommitted] ?? [] }.map(\.path), isTruncated: false)
    }

    func readFile(repository: PickyReviewRepository, path: String, revision: PickyReviewRevision) async -> PickyReviewFileContent {
        .text(lines: ["new", "same"], isTruncated: false)
    }
}

/// Loader whose probe can fail and whose change check can wait for the window to end it.
private final class UnreliableReviewLoader: PickyReviewLoading, @unchecked Sendable {
    let repository: PickyReviewRepository
    private let commits: [PickyReviewCommit]
    private let lock = NSLock()
    private var storedProbeFailure: Error?
    private var storedParks = false
    private var started = 0
    private var cancelled = 0
    private var released = 0

    init(repository: PickyReviewRepository, commits: [PickyReviewCommit]) {
        self.repository = repository
        self.commits = commits
    }

    var probeFailure: Error? {
        get { lock.withLock { storedProbeFailure } }
        set { lock.withLock { storedProbeFailure = newValue } }
    }

    var checkParksUntilCancelled: Bool {
        get { lock.withLock { storedParks } }
        set { lock.withLock { storedParks = newValue } }
    }

    var checksStarted: Int { lock.withLock { started } }
    var checksCancelled: Int { lock.withLock { cancelled } }
    var releaseCount: Int { lock.withLock { released } }

    func probe(cwd: String) async throws -> PickyReviewRepository? {
        if let failure = probeFailure { throw failure }
        return repository
    }

    func loadDiff(repository: PickyReviewRepository, scope: PickyReviewScope) async throws -> PickyReviewDiff {
        PickyReviewDiff(scope: scope, files: [], oldSideCommit: PickyReviewDiff.emptyTreeHash)
    }

    func listCommits(repository: PickyReviewRepository) async throws -> [PickyReviewCommit] { commits }

    func listFiles(repository: PickyReviewRepository, revision: PickyReviewRevision) async -> PickyReviewFileListing {
        PickyReviewFileListing(paths: ["README.md"], isTruncated: false)
    }

    func readFile(repository: PickyReviewRepository, path: String, revision: PickyReviewRevision) async -> PickyReviewFileContent {
        .text(lines: [], isTruncated: false)
    }

    nonisolated func hasChanges(since shown: PickyReviewShownContent, cwd: String) async -> Bool {
        lock.withLock { started += 1 }
        guard lock.withLock({ storedParks }) else { return false }
        try? await Task.sleep(for: .seconds(60))
        if Task.isCancelled { lock.withLock { cancelled += 1 } }
        return false
    }

    func releaseRememberedAnswers() {
        lock.withLock { released += 1 }
    }
}
