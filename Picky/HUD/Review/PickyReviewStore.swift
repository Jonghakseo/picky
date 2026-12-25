//
//  PickyReviewStore.swift
//  Picky
//
//  State for one Pickle's review window. Git and file reads are answered by
//  the Host; this store only publishes their results, the user's
//  view state, and the review comments shared by the diff and file viewers.
//

import Combine
import Foundation

@MainActor
final class PickyReviewStore: ObservableObject {
    enum Phase<Value: Equatable>: Equatable {
        case idle
        case loading
        case loaded(Value)
        case failed(String)

        var value: Value? {
            if case .loaded(let value) = self { return value }
            return nil
        }
    }

    enum SendState: Equatable {
        case idle
        case sending
        case failed(String)
    }

    struct ScrollRequest: Equatable {
        let path: String
        /// New-side line to reveal; nil scrolls to the file's first line.
        let line: Int?
        let token: Int
    }

    let sessionID: String
    let cwd: String?
    /// Syntax colors for both viewers; results arrive through its callbacks, not
    /// published state, so coloring never re-renders the SwiftUI chrome.
    let syntax = PickyReviewSyntaxService()
    /// ⌘F. Its own object so typing a query redraws only the find bar and the lines.
    let find = PickyReviewFindModel()
    /// Counts delivered comments for the Picky badges.
    var activityLedger: PickyHubActivityLedger = .shared
    @Published private(set) var title: String
    // What Find searches follows the viewer, the layout, and the loaded content.
    @Published private(set) var mode: PickyReviewMode = .changes { didSet { if mode != oldValue { find.sourceChanged() } } }
    @Published private(set) var layout: PickyReviewDiffLayout { didSet { if layout != oldValue { find.sourceChanged() } } }
    /// Long lines wrap at the viewer's width instead of scrolling sideways, in both viewers.
    @Published private(set) var wrapsLines: Bool
    @Published private(set) var scope: PickyReviewScope = .uncommitted {
        didSet {
            let shownRevision = Self.filesRevision(scope: oldValue, point: filesPoint)
            // A new pick in Changes moves the Files viewer back to the pick's newest end.
            if scope != oldValue { filesPoint = nil }
            if filesRevision != shownRevision { dropFilesOfAnotherRevision() }
        }
    }
    /// The timeline row the Files viewer shows, picked there; nil follows the
    /// newest end of the Changes pick. Changes keeps its pick either way.
    @Published private(set) var filesPoint: String?
    /// Recent commits on the shown branch, newest first, for the timeline.
    @Published private(set) var commits: Phase<[PickyReviewCommit]> = .idle
    /// The local branch the timeline shows; nil is the one checked out in the
    /// Pickle's folder, the only one with a working tree here.
    @Published private(set) var viewedBranch: String?
    @Published private(set) var branches: Phase<[PickyReviewBranch]> = .idle
    @Published private(set) var workingTreeSummary: PickyReviewWorkingTreeSummary?
    @Published private(set) var pinnedBranches: [String] = []
    /// The sidebar width the user dragged to; nil keeps the default.
    @Published private(set) var sidebarWidth: CGFloat?
    /// The branch and commit area's height the user dragged to; nil fits the commits.
    @Published private(set) var timelineHeight: CGFloat?
    @Published private(set) var repository: Phase<PickyReviewRepository?> = .idle
    // The sidebar tree lists the diff's files, so any change to the diff, a failed or pending load included, drops the cached trees.
    @Published private(set) var diff: Phase<PickyReviewDiff> = .idle {
        didSet {
            treeCache = [:]
            // Revealed lines and the new-side text they come from belong to the diff they were read for.
            if diff != oldValue {
                revealedLines = [:]
                newSideTexts = [:]
            }
            shownDiffCache = nil
            find.sourceChanged()
        }
    }
    @Published private(set) var listing: Phase<PickyReviewFileListing> = .idle
    @Published private(set) var openFilePath: String?
    @Published private(set) var openFile: Phase<PickyReviewFileContent> = .idle { didSet { find.sourceChanged() } }
    @Published private(set) var collapsedPaths = Set<String>()
    /// Markdown files shown rendered instead of as lines, in both viewers. Not saved between windows.
    @Published private(set) var markdownPreviewPaths = Set<String>()
    @Published private(set) var viewedPaths = Set<String>()
    @Published private(set) var comments: [PickyReviewComment] = []
    @Published private(set) var draft: PickyReviewDraft?
    /// Typed in the send sheet, so it is saved on a debounce, not per keystroke.
    @Published var overallComment = "" {
        didSet { if overallComment != oldValue { scheduleDraftSave(); forgetFailureOfNothing() } }
    }
    /// Hands the send sheet's typing to `overallComment` now; set by the open sheet, run before a flush.
    var flushOverallNoteEditor: (() -> Void)?
    /// Set when the Pickle is deleted: nothing is saved for it any more, whatever a closing sheet still writes.
    private var isDraftDiscarded = false
    @Published private(set) var sendState: SendState = .idle
    /// The diff file at the top of the viewport, highlighted in the sidebar.
    @Published var currentDiffPath: String?
    @Published private(set) var diffRowsVersion = 0
    /// Git or the files changed since the window last loaded. The refresh
    /// button shows it; nothing on screen reloads until the reviewer refreshes.
    @Published private(set) var hasNewChanges = false
    @Published private(set) var fileRowsVersion = 0
    @Published private(set) var diffScrollRequest: ScrollRequest?
    /// Where the diff was scrolled, restored when the Changes view is rebuilt
    /// over the same list (coming back from Files). A pixel offset only fits
    /// the rows it was measured on, so another list drops it (`loadDiff`).
    var diffScrollOffset: CGPoint?
    /// Which window's viewers may read and write the reading position. A
    /// closed window's SwiftUI tree lives on until AppKit frees it and still
    /// observes this store; without the generation it kept writing its old
    /// offset while the next window opened, which then started mid-list.
    /// `releaseLoadedContent` starts a new generation.
    private(set) var viewerGeneration = 0
    @Published private(set) var fileScrollRequest: ScrollRequest?

    /// What each viewer draws, rebuilt as one value. The tables keep the copy
    /// they last reloaded with (see `PickyReviewDiffSnapshot`).
    private(set) var diffSnapshot = PickyReviewDiffSnapshot()
    private(set) var fileSnapshot = PickyReviewFileSnapshot()
    var diffRows: [PickyReviewDiffRow] { diffSnapshot.rows }
    var fileRows: [PickyReviewFileRow] { fileSnapshot.rows }
    private(set) var openFileMarks = PickyReviewChangeMarks.none
    /// Unsent text in the inline editor. Not published: typing must not rebuild rows.
    var draftText = ""
    var pendingDraftFocus = false
    /// How the viewer brings the editor into view when it focuses it.
    var pendingDraftReveal = PickyReviewEditorReveal.whole
    /// First line visible in the file viewer, for next/previous change
    /// navigation and for coming back from Changes to the same place.
    var fileTopLine = 1

    private var context: PickyReviewSessionContext
    private let loader: PickyReviewLoading
    private let layoutPreference: PickyReviewLayoutPreference
    private let draftPersistence: PickyReviewDraftPersistence
    private let branchPins: PickyReviewBranchPinPersistence
    private var pinnedRepositoryRoot: String?
    private var draftSaveTask: Task<Void, Never>?
    static let draftSaveDelay: Duration = .seconds(1)
    private var diffsByScope: [PickyReviewScope: PickyReviewDiff] = [:]
    private var listingsByRevision: [PickyReviewRevision: PickyReviewFileListing] = [:]
    /// Which file versions `listing` and `openFile` hold or are loading. A
    /// load whose revision is no longer the scope's is dropped, so the viewer
    /// reloads whenever these differ from `filesRevision`.
    private var listingRevision: PickyReviewRevision?
    private var openFileRevision: PickyReviewRevision?
    private var sessionToken = 0
    /// Bumped by the reviewer's own navigation (viewer, scope, open file). A
    /// load that started before it must not move the window back to where its
    /// request pointed.
    private var navigationToken = 0
    private var viewedFingerprints: [String: Int] = [:]
    private var isLoadingSession = false
    private var isCheckingForChanges = false
    private var changeCheckTask: Task<Void, Never>?
    /// The check in flight, so closing the window can end it: a cancelled check reaches the loader, which tells the Host to stop.
    private var changeCheckInFlight: Task<Void, Never>?
    private var treeCache: [String: [PickyReviewTreeNode]] = [:] {
        didSet { if treeCache.isEmpty { defaultCollapsedFoldersCache = nil } }
    }
    private var defaultCollapsedFoldersCache: Set<String>?
    /// New-side lines the reviewer revealed around the hunks, by file path.
    private var revealedLines: [String: IndexSet] = [:]
    /// The diff's new side of each file a reveal needed, read once per diff.
    private var newSideTexts: [String: NewSideText] = [:]
    private enum NewSideText: Equatable {
        case loading
        case loaded([String])
        /// Unreadable, or not the version the diff was made from (it changed since): nothing can be revealed.
        case unavailable
    }
    private var shownDiffCache: (files: [PickyReviewFileDiff], gaps: [Int: PickyReviewFileGaps])?
    private var diffToken = 0
    private var fileToken = 0
    private var listingToken = 0
    private var commitsToken = 0
    private var scrollToken = 0

    init(
        context: PickyReviewSessionContext,
        loader: PickyReviewLoading = PickyReviewUnavailableLoader(),
        layoutPreference: PickyReviewLayoutPreference = .inMemory,
        draftPersistence: PickyReviewDraftPersistence = .inMemory,
        branchPins: PickyReviewBranchPinPersistence = .inMemory
    ) {
        self.context = context
        self.sessionID = context.sessionID
        self.cwd = context.cwd
        self.title = context.title
        self.loader = loader
        self.layoutPreference = layoutPreference
        self.draftPersistence = draftPersistence
        self.branchPins = branchPins
        self.layout = layoutPreference.load()
        self.sidebarWidth = layoutPreference.loadSidebarWidth()
        self.timelineHeight = layoutPreference.loadTimelineHeight()
        self.wrapsLines = layoutPreference.loadWrapsLines()
        // Unsent work from before a restart. Sent comments are never saved.
        if let saved = draftPersistence.load(context.sessionID) {
            comments = saved.comments.filter { !$0.isSent }
            overallComment = saved.overallComment
        }
        find.setSource { [weak self] in self?.findLines() ?? [] }
    }

    /// Every line Find searches: the changes, collapsed files included, in the
    /// order the rows show them; or the open file in the Files viewer.
    private func findLines() -> [PickyReviewFindModel.Line] {
        switch mode {
        case .changes:
            var lines: [PickyReviewFindModel.Line] = []
            for (fileIndex, file) in shownDiff.files.enumerated() where !markdownPreviewPaths.contains(file.path) {
                for (hunkIndex, hunk) in file.hunks.enumerated() {
                    switch layout {
                    case .unified:
                        for (lineIndex, line) in hunk.lines.enumerated() {
                            lines.append(.init(key: .diff(file: fileIndex, hunk: hunkIndex, line: lineIndex, side: nil), text: line.text))
                        }
                    case .split:
                        for pair in PickyReviewLinePairing.splitRows(hunk) {
                            if let left = pair.left {
                                lines.append(.init(key: .diff(file: fileIndex, hunk: hunkIndex, line: left, side: .old), text: hunk.lines[left].text))
                            }
                            if let right = pair.right {
                                lines.append(.init(key: .diff(file: fileIndex, hunk: hunkIndex, line: right, side: .new), text: hunk.lines[right].text))
                            }
                        }
                    }
                }
            }
            return lines
        case .files:
            // A rendered Markdown file has no lines on screen to find in.
            guard case .loaded(.text(let text, _)) = openFile, !(openFilePath.map { markdownPreviewPaths.contains($0) } ?? false) else { return [] }
            return text.enumerated().map { .init(key: .file(line: $0.offset + 1), text: $0.element) }
        }
    }

    /// Opens a collapsed file so Find can show a match in it.
    func expand(path: String) {
        guard collapsedPaths.contains(path) else { return }
        collapsedPaths.remove(path)
        rebuildDiffRows()
    }

    func update(context: PickyReviewSessionContext) {
        self.context = context
        if title != context.title { title = context.title }
    }

    // MARK: - Derived

    var loadedRepository: PickyReviewRepository? { repository.value ?? nil }
    var diffFiles: [PickyReviewFileDiff] { diff.value?.files ?? [] }
    var pendingCommentCount: Int { comments.filter { !$0.isSent }.count }
    /// Unsent comments in the order they were written, wherever they are.
    var pendingComments: [PickyReviewComment] { comments.filter { !$0.isSent } }
    var hasOverallComment: Bool { !overallComment.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    var canSend: Bool { canSend(overallComment: overallComment) }
    var isPickleRunning: Bool { context.isRunning() }
    var hasUnsavedDraftText: Bool {
        draft != nil && !draftText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    var changedPaths: Set<String> { Set(diffFiles.map(\.path)) }
    /// Files of the diff on screen the reviewer has marked viewed.
    var viewedFileCount: Int { diffFiles.reduce(0) { viewedPaths.contains($1.path) ? $0 + 1 : $0 } }

    func diffFile(path: String) -> PickyReviewFileDiff? { diff.value?.file(path: path) }

    /// Comments this scope can show on the file.
    func commentCount(path: String) -> Int {
        let numbering = diffNumbering
        return comments.reduce(0) { $0 + ($1.anchor.path == path && $1.anchor.isVisible(in: numbering) ? 1 : 0) }
    }

    /// What the diff's line numbers count in; before a diff loads, the new
    /// side of the scope alone.
    var diffNumbering: PickyReviewNumbering {
        diff.value?.numbering ?? .files(scope.revision)
    }

    /// What the Files viewer's line numbers count in.
    var filesNumbering: PickyReviewNumbering { .files(filesRevision) }

    /// The file versions the Files viewer shows: the row picked there, or the
    /// newest end of the Changes pick.
    var filesRevision: PickyReviewRevision { Self.filesRevision(scope: scope, point: filesPoint) }

    static func filesRevision(scope: PickyReviewScope, point: String?) -> PickyReviewRevision {
        guard let point else { return scope.revision }
        return point == PickyReviewTimelineNode.workingTreeID ? .workingTree : .commit(point)
    }

    /// The timeline row the Files viewer shows.
    var filesPointIndex: Int? {
        if let filesPoint { return timeline.index(of: filesPoint) }
        return timelineSelection?.lowerBound
    }

    func scopeDescription(_ scope: PickyReviewScope) -> String {
        let description: String
        switch scope {
        case .uncommitted:
            description = L10n.t("hud.review.scope.uncommitted.detail")
        case .branch:
            let base = loadedRepository?.baseRef ?? "origin"
            description = L10n.t("hud.review.scope.branch.detail", base)
        case .commit(let hash):
            description = L10n.t("hud.review.scope.commit.detail", shortHash(hash))
        case .range(let from, let to?):
            description = L10n.t("hud.review.scope.range.detail", shortHash(from), shortHash(to))
        case .range(let from, nil):
            description = L10n.t("hud.review.scope.rangeToWorkingTree.detail", shortHash(from))
        }
        // Another branch's commits are named with it, in the toolbar and in the message.
        guard let viewedBranch else { return description }
        return L10n.t("hud.review.scope.onBranch", viewedBranch, description)
    }

    /// Git's abbreviation when the commit is listed, otherwise the first seven characters.
    func shortHash(_ hash: String) -> String {
        commits.value?.first { $0.hash == hash }?.shortHash ?? String(hash.prefix(7))
    }

    /// Which version of the files the Files viewer shows: the one the
    /// Changes pick ends on.
    var filesDescription: String {
        let description = switch filesRevision {
        case .workingTree: L10n.t("hud.review.files.workingTree.detail")
        case .commit(let hash): L10n.t("hud.review.files.atCommit.detail", shortHash(hash))
        }
        guard let viewedBranch else { return description }
        return L10n.t("hud.review.scope.onBranch", viewedBranch, description)
    }

    // MARK: - Timeline and branches

    /// The rows of the shown branch: its uncommitted changes when it is the
    /// checked-out one, then its commits.
    var timeline: PickyReviewTimeline {
        PickyReviewTimelinePolicy.timeline(
            commits: commits.value ?? [],
            includesWorkingTree: viewedBranch == nil,
            workingTree: workingTreeSummary,
            baseRef: loadedRepository?.baseRef
        )
    }

    /// The timeline rows the current scope covers.
    var timelineSelection: ClosedRange<Int>? {
        PickyReviewTimelinePolicy.selection(for: scope, in: timeline)
    }

    /// The branch the timeline shows.
    var shownBranchName: String? { viewedBranch ?? loadedRepository?.branchName }

    func branchPickerContent(query: String) -> PickyReviewBranchPickerPolicy.Content {
        PickyReviewBranchPickerPolicy.content(
            branches: branches.value ?? [],
            currentBranch: loadedRepository?.branchName,
            baseRef: loadedRepository?.baseRef,
            pinned: pinnedBranches,
            otherPickles: otherPickleFolders(),
            query: query
        )
    }

    private func otherPickleFolders() -> [PickyReviewPickleFolder] {
        let own = cwd.map { URL(fileURLWithPath: $0).standardizedFileURL.path }
        return context.otherPickles().filter { URL(fileURLWithPath: $0.cwd).standardizedFileURL.path != own }
    }

    // MARK: - Loading

    /// First load for a new window, or a new request for an open one. Every
    /// request reads Git again: the files may have changed since the window
    /// last loaded, and the chip that was clicked shows current numbers.
    @discardableResult
    func open(_ request: PickyReviewOpenRequest) -> Task<Void, Never> {
        sessionToken += 1
        let token = sessionToken
        hasNewChanges = false
        // Every entry point is about this Pickle's own branch.
        if viewedBranch != nil {
            viewedBranch = nil
            commits = .idle
        }
        diffsByScope = [:]
        listingsByRevision = [:]
        let navigation = navigationToken
        return Task { await load(request: request, token: token, navigation: navigation, keepingMode: nil) }
    }

    /// Reads Git and the open file again. Content that did not change keeps
    /// its rows, so a refresh with nothing new moves nothing on screen.
    @discardableResult
    func refresh() -> Task<Void, Never> {
        sessionToken += 1
        let token = sessionToken
        hasNewChanges = false
        diffsByScope = [:]
        listingsByRevision = [:]
        let navigation = navigationToken
        return Task { await load(request: .changes(scope), token: token, navigation: navigation, keepingMode: mode) }
    }

    private func load(request: PickyReviewOpenRequest, token: Int, navigation: Int, keepingMode: PickyReviewMode?) async {
        isLoadingSession = true
        defer {
            if token == sessionToken { isLoadingSession = false }
            loader.loadSequenceFinished()
        }
        guard let cwd, !cwd.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            repository = .loaded(nil)
            mode = .files
            listing = .loaded(PickyReviewFileListing(paths: [], isTruncated: false))
            return
        }
        if repository.value == nil { repository = .loading }
        let probed: PickyReviewRepository?
        do {
            probed = try await loader.probe(cwd: cwd)
        } catch {
            // A cancelled load was replaced by a newer one or the window went away: nothing to say.
            guard !(error is CancellationError), token == sessionToken else { return }
            // The read failed, which is not the same as a folder that is not a repository: say so and offer a refresh.
            // The mode stays where the reviewer had it, and nothing of the previous repository stays on the timeline.
            let message = Self.message(for: error)
            repository = .failed(message)
            diff = .failed(message)
            diffDidChange()
            listing = .failed(message)
            commits = .failed(message)
            branches = .idle
            workingTreeSummary = nil
            return
        }
        guard token == sessionToken else { return }
        if repository != .loaded(probed) { repository = .loaded(probed) }
        guard let probed else {
            mode = .files
            listing = .loaded(PickyReviewFileListing(paths: [], isTruncated: false))
            return
        }

        // Where the reviewer went while Git was working wins over where the request pointed.
        switch request {
        case .changes(let requested):
            if navigation == navigationToken {
                scope = PickyReviewEntryPolicy.effectiveScope(requested, repository: probed)
                mode = keepingMode ?? .changes
            }
        case .automatic:
            let resolution = await resolveAutomaticDestination(repository: probed)
            // A newer request owns the window and its caches; this answer is stale.
            guard token == sessionToken else { return }
            if navigation == navigationToken {
                // Once the reviewer has moved on, what this request read is older than whatever they read themselves.
                diffsByScope.merge(resolution.diffs) { existing, _ in existing }
                switch resolution.destination {
                case .changes(let resolved):
                    scope = resolved
                    mode = .changes
                case .files:
                    mode = .files
                    // This entry opens the current files, not a commit left open earlier.
                    if scope.revision != .workingTree { scope = .uncommitted }
                }
            }
        }
        if probed.isGitRepository {
            if pinnedRepositoryRoot != probed.root {
                pinnedRepositoryRoot = probed.root
                pinnedBranches = branchPins.load(probed.root)
            }
            await loadBranches(repository: probed)
            guard token == sessionToken else { return }
            // A branch that was deleted, or is now the one checked out here, gives way to this Pickle's own.
            if let viewed = viewedBranch, viewed == probed.branchName || branches.value?.contains(where: { $0.name == viewed }) == false {
                viewedBranch = nil
                commits = .idle
                scope = PickyReviewEntryPolicy.effectiveScope(.branch, repository: probed)
            }
            await loadCommits(repository: probed)
            guard token == sessionToken else { return }
            if viewedBranch == nil {
                let summary = await loader.workingTreeSummary(repository: probed)
                guard token == sessionToken else { return }
                if workingTreeSummary != summary { workingTreeSummary = summary }
            }
            // Commits that left the history (amended, rebased) or the timeline (absorbed into the
            // base) give way: one commit to the newest, a run to the branch's default. Only a
            // history that was read decides this: a failed read says nothing about the commits.
            if let history = commits.value,
               !scope.namedCommits.allSatisfy({ hash in history.contains { $0.hash == hash } }) || timelineSelection == nil {
                if scope.commitHash != nil, viewedBranch == nil {
                    scope = history.first.map { .commit($0.hash) } ?? .uncommitted
                } else if let fallback = defaultScope(repository: probed) {
                    scope = fallback
                }
            }
            // A Files point that left the timeline gives way to the pick's newest end.
            if let point = filesPoint, timeline.index(of: point) == nil { filesPoint = nil }
            await loadDiff(scope: scope, repository: probed)
        }
        guard token == sessionToken else { return }
        await loadListing(repository: probed)
        guard token == sessionToken else { return }
        if let path = openFilePath {
            await loadOpenFile(path: path, repository: probed)
        } else if mode == .files, let first = currentDiffPath {
            openFile(path: first, line: nil)
        }
    }

    private func loadCommits(repository: PickyReviewRepository) async {
        commitsToken += 1
        let token = commitsToken
        let session = sessionToken
        let branch = viewedBranch
        if commits.value == nil { commits = .loading }
        do {
            let loaded = try await loader.listCommits(repository: repository, branch: branch)
            guard token == commitsToken, session == sessionToken, branch == viewedBranch else { return }
            if commits != .loaded(loaded) { commits = .loaded(loaded) }
        } catch {
            guard !(error is CancellationError), token == commitsToken, session == sessionToken, branch == viewedBranch else { return }
            commits = .failed(Self.message(for: error))
        }
    }

    private func loadBranches(repository: PickyReviewRepository) async {
        let session = sessionToken
        if branches.value == nil { branches = .loading }
        let loaded = await loader.listBranches(repository: repository)
        guard session == sessionToken else { return }
        if branches != .loaded(loaded) { branches = .loaded(loaded) }
    }

    /// Where a branch opens: this Pickle's whole branch, or another branch's
    /// new commits (its newest one when it has none). Nil before its commits load.
    private func defaultScope(repository: PickyReviewRepository) -> PickyReviewScope? {
        if viewedBranch == nil { return PickyReviewEntryPolicy.effectiveScope(.branch, repository: repository) }
        let timeline = self.timeline
        return PickyReviewTimelinePolicy.defaultRows(in: timeline).flatMap { PickyReviewTimelinePolicy.scope(for: $0, in: timeline) }
    }

    /// Picks where an automatic entry lands. Hands back the diffs it read
    /// instead of caching them: the caller caches them only while its request
    /// is still the current one.
    private func resolveAutomaticDestination(
        repository: PickyReviewRepository
    ) async -> (destination: PickyReviewEntryPolicy.Destination, diffs: [PickyReviewScope: PickyReviewDiff]) {
        guard repository.isGitRepository else { return (.files, [:]) }
        var diffs: [PickyReviewScope: PickyReviewDiff] = [:]
        let uncommitted = try? await loader.loadDiff(repository: repository, scope: .uncommitted)
        if let uncommitted { diffs[.uncommitted] = uncommitted }
        var branch: PickyReviewDiff?
        if uncommitted?.isEmpty != false, repository.supportsBranchScope {
            branch = try? await loader.loadDiff(repository: repository, scope: .branch)
            if let branch { diffs[.branch] = branch }
        }
        let destination = PickyReviewEntryPolicy.automaticDestination(
            isGitRepository: true,
            uncommittedIsEmpty: uncommitted?.isEmpty,
            supportsBranchScope: repository.supportsBranchScope,
            branchIsEmpty: branch?.isEmpty
        )
        return (destination, diffs)
    }

    private func loadDiff(scope: PickyReviewScope, repository: PickyReviewRepository) async {
        diffToken += 1
        let token = diffToken
        let session = sessionToken
        // Another scope's list, or the first list a window shows, starts at the
        // top: an offset saved over other rows would land in the middle of it.
        if diff.value?.scope != scope { diffScrollOffset = nil }
        if let cached = diffsByScope[scope] {
            apply(diff: cached)
            return
        }
        if diff.value?.scope != scope {
            diff = .loading
            diffDidChange()
        }
        do {
            let loaded = try await loader.loadDiff(repository: repository, scope: scope)
            guard token == diffToken, session == sessionToken, self.scope == scope else { return }
            diffsByScope[scope] = loaded
            apply(diff: loaded)
        } catch {
            guard !(error is CancellationError), token == diffToken, session == sessionToken, self.scope == scope else { return }
            diff = .failed(Self.message(for: error))
            diffDidChange()
        }
    }

    /// Rows, change marks, and the open file's rows all follow the diff,
    /// whether it just loaded, is loading, or failed. Left alone, they would
    /// keep describing the previous diff.
    private func diffDidChange() {
        rebuildDiffRows()
        recomputeOpenFileMarks()
        rebuildFileRows()
    }

    private func apply(diff loaded: PickyReviewDiff) {
        // The same changes read again keep their rows, scroll, and selection.
        guard diff != .loaded(loaded) else { return }
        let previousPaths = Set(diffFiles.map(\.path))
        // A viewed file whose diff changed since it was marked needs another look.
        // Marks of files that are not in this diff stay for when they come back
        // (`viewedFileCount` counts only the files on screen).
        for file in loaded.files where viewedPaths.contains(file.path) {
            if viewedFingerprints[file.path] != PickyReviewViewedPolicy.fingerprint(file, scope: loaded.scope) {
                viewedPaths.remove(file.path)
                viewedFingerprints[file.path] = nil
                collapsedPaths.remove(file.path)
            }
        }
        for file in loaded.files where !previousPaths.contains(file.path) {
            if PickyReviewCollapsePolicy.startsCollapsed(file) || viewedPaths.contains(file.path) {
                collapsedPaths.insert(file.path)
            }
        }
        diff = .loaded(loaded)
        if currentDiffPath.flatMap(loaded.file(path:)) == nil {
            currentDiffPath = loaded.files.first?.path
        }
        diffDidChange()
        // The text an open preview was drawn from went with the diff before; without a read it would say "Loading" for good.
        for file in loaded.files where markdownPreviewPaths.contains(file.path) && Self.canPreviewMarkdown(file) {
            withNewSide(of: file) { [weak self] _ in self?.rebuildDiffRows() }
        }
    }

    /// The file list for the current scope's files: the working tree, or the commit.
    private func loadListing(repository: PickyReviewRepository) async {
        listingToken += 1
        let token = listingToken
        let session = sessionToken
        let revision = filesRevision
        if let cached = listingsByRevision[revision] {
            listingRevision = revision
            setListing(cached)
            return
        }
        // Keep the old list on screen while the same files reload; another revision's list would mislead.
        if listing.value == nil || listingRevision != revision { listing = .loading }
        listingRevision = revision
        let loaded = await loader.listFiles(repository: repository, revision: revision)
        guard token == listingToken, session == sessionToken else { return }
        guard filesRevision == revision else {
            listingRevision = nil
            return
        }
        listingsByRevision[revision] = loaded
        setListing(loaded)
    }

    /// The scope moved to other file versions. The open file's text and the file
    /// list belong to the old ones: drop them now, so no entry into the Files
    /// viewer can show, number, or quote them under the new scope while the
    /// right ones load.
    private func dropFilesOfAnotherRevision() {
        let revision = filesRevision
        if listingRevision != revision {
            listingRevision = nil
            listingToken += 1
            if listing != .idle { listing = .loading }
            treeCache = [:]
        }
        if openFilePath != nil, openFileRevision != revision {
            openFileRevision = nil
            fileToken += 1
            openFile = .loading
            recomputeOpenFileMarks()
            rebuildFileRows()
        }
    }

    private func setListing(_ loaded: PickyReviewFileListing) {
        if listing != .loaded(loaded) {
            listing = .loaded(loaded)
            treeCache = [:]
        }
    }

    private func loadOpenFile(path: String, repository: PickyReviewRepository) async {
        fileToken += 1
        let token = fileToken
        let session = sessionToken
        let revision = filesRevision
        if openFile.value == nil || openFileRevision != revision { openFile = .loading }
        openFileRevision = revision
        let content = await loader.readFile(repository: repository, path: path, revision: revision)
        guard token == fileToken, session == sessionToken, openFilePath == path else { return }
        guard filesRevision == revision else {
            openFileRevision = nil
            return
        }
        guard openFile != .loaded(content) else { return }
        openFile = .loaded(content)
        recomputeOpenFileMarks()
        rebuildFileRows()
    }

    /// The Files viewer follows the scope's files. Its list and open file reload
    /// only when it is showing, or when it comes back after the scope changed.
    private func reloadFilesForScopeIfNeeded(repository: PickyReviewRepository) async {
        guard mode == .files else { return }
        if listingRevision != filesRevision { await loadListing(repository: repository) }
        if let path = openFilePath, openFileRevision != filesRevision {
            await loadOpenFile(path: path, repository: repository)
        }
    }

    // MARK: - Changes since the last load

    /// While the window is in front, looks for changes now and every few
    /// seconds after. The window never reloads on its own: rows rebuilt under
    /// the reviewer would move what they are reading.
    func startCheckingForChanges(every interval: Duration = .seconds(10)) {
        changeCheckTask?.cancel()
        checkForChanges()
        changeCheckTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: interval)
                guard !Task.isCancelled else { return }
                self?.checkForChanges()
            }
        }
    }

    func stopCheckingForChanges() {
        changeCheckTask?.cancel()
        changeCheckTask = nil
        if let inFlight = changeCheckInFlight {
            inFlight.cancel()
            changeCheckInFlight = nil
            isCheckingForChanges = false
        }
    }

    /// Reads what a refresh would show and compares it with what the window
    /// shows, without changing the window. Marks `hasNewChanges` on the first
    /// difference and stops looking until the reviewer refreshes.
    @discardableResult
    func checkForChanges() -> Task<Void, Never>? {
        guard !hasNewChanges, !isLoadingSession, !isCheckingForChanges,
              let cwd, let repository = loadedRepository else { return nil }
        let shown = PickyReviewShownContent(
            repository: repository,
            scope: scope,
            filesRevision: filesRevision,
            branch: viewedBranch,
            // While a keyboard selection settles, `scope` is new but `diff` is still the old one.
            diff: diff.value?.scope == scope ? diff.value : nil,
            commits: commits.value,
            listing: mode == .files ? listing.value : nil,
            openFile: mode == .files ? openFilePath.flatMap { path in openFile.value.map { PickyReviewShownFile(path: path, content: $0) } } : nil
        )
        let session = sessionToken
        let shownMode = mode
        let loader = loader
        isCheckingForChanges = true
        let task = Task {
            let changed = await loader.hasChanges(since: shown, cwd: cwd)
            // Stopped while it ran: `stopCheckingForChanges` already reset the flag, and a newer check may own it now.
            guard !Task.isCancelled else { return }
            changeCheckInFlight = nil
            isCheckingForChanges = false
            // A refresh, another scope, or the other viewer since the check started answers it.
            guard changed, session == sessionToken, scope == shown.scope, mode == shownMode else { return }
            hasNewChanges = true
        }
        changeCheckInFlight = task
        return task
    }

    static func message(for error: Error) -> String {
        switch error as? PickyReviewLoadError {
        case .notGitRepository: return L10n.t("hud.changes.notGitRepository")
        case .noBranchBase: return L10n.t("hud.review.scope.branch.unavailable")
        case .gitFailed(let message): return L10n.t("hud.changes.error", message)
        case .resultTooLarge: return L10n.t("hud.review.error.tooLarge")
        case .hostUnavailable: return L10n.t("hud.review.error.hostUnavailable")
        // Only a loader's own `PickyReviewLoadError` reaches here. Anything else is an internal type whose text means nothing to the reader.
        case nil: return L10n.t("hud.review.error.hostUnavailable")
        }
    }

    /// Sidebar tree for a mode, memoized per filter so scrolling (which
    /// republishes the current file) never rebuilds a large tree.
    func treeNodes(mode: PickyReviewMode, query: String, changedOnly: Bool) -> [PickyReviewTreeNode] {
        let key = "\(mode.rawValue)|\(changedOnly)|\(query)"
        if let cached = treeCache[key] { return cached }
        var paths: [String]
        if mode == .changes || changedOnly {
            paths = diffFiles.map(\.path)
        } else {
            paths = listing.value?.paths ?? []
            // Deleted files are not on disk but still belong in the tree.
            let listed = Set(paths)
            paths += diffFiles.map(\.path).filter { !listed.contains($0) }
        }
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty { paths = paths.filter { $0.localizedCaseInsensitiveContains(trimmed) } }
        let nodes = PickyReviewTreeBuilder.build(paths: paths)
        if treeCache.count > 24 { treeCache = [:] }
        treeCache[key] = nodes
        return nodes
    }

    /// Folders the full repository tree starts with collapsed: every folder
    /// that holds no changed file. Memoized with the tree.
    func defaultCollapsedFileFolders() -> Set<String> {
        if let cached = defaultCollapsedFoldersCache { return cached }
        let result = PickyReviewTreeBuilder.foldersWithout(changedPaths, in: treeNodes(mode: .files, query: "", changedOnly: false))
        defaultCollapsedFoldersCache = result
        return result
    }

    // MARK: - Navigation

    func select(mode next: PickyReviewMode) {
        guard mode != next else { return }
        navigationToken += 1
        mode = next
        guard next == .files else { return }
        if openFilePath == nil, let first = currentDiffPath ?? diffFiles.first?.path {
            openFile(path: first, line: nil)
        }
        if let repository = loadedRepository {
            let session = sessionToken
            Task {
                guard session == sessionToken else { return }
                await reloadFilesForScopeIfNeeded(repository: repository)
            }
        }
    }

    @discardableResult
    func select(scope next: PickyReviewScope) -> Task<Void, Never>? {
        guard scope != next, let repository = loadedRepository,
              PickyReviewEntryPolicy.effectiveScope(next, repository: repository) == next,
              // Only this Pickle's own branch has a working tree in this folder.
              viewedBranch == nil || next.revision != .workingTree else { return nil }
        return switchScope(to: next, repository: repository)
    }

    @discardableResult
    func select(commit hash: String) -> Task<Void, Never>? {
        guard scope != .commit(hash), let repository = loadedRepository, repository.isGitRepository else { return nil }
        return switchScope(to: .commit(hash), repository: repository)
    }

    /// Shows a run of timeline rows, newest first. With `settle`, the scope
    /// changes at once but the diff loads only if the scope is still the same
    /// after that wait: holding an arrow key must not start a Git diff per repeat.
    @discardableResult
    func selectTimeline(rows: ClosedRange<Int>, settle: Duration? = nil) -> Task<Void, Never>? {
        guard let next = PickyReviewTimelinePolicy.scope(for: rows, in: timeline), scope != next,
              let repository = loadedRepository, repository.isGitRepository else { return nil }
        return switchScope(to: next, repository: repository, settle: settle)
    }

    /// One row: its commit, or the uncommitted changes.
    @discardableResult
    func selectTimelineRow(id: String) -> Task<Void, Never>? {
        guard let index = timeline.index(of: id) else { return nil }
        return selectTimeline(rows: index...index)
    }

    /// From this row up to the newest one, uncommitted changes included.
    @discardableResult
    func selectTimelineFromHere(id: String) -> Task<Void, Never>? {
        guard let index = timeline.index(of: id) else { return nil }
        return selectTimeline(rows: 0...index)
    }

    /// Shows another local branch without checking it out, or this Pickle's own again.
    @discardableResult
    func select(branch name: String) -> Task<Void, Never>? {
        guard let repository = loadedRepository, repository.isGitRepository else { return nil }
        let next = name == repository.branchName ? nil : name
        guard next != viewedBranch else { return nil }
        return show(branch: next, repository: repository)
    }

    private func show(branch next: String?, repository: PickyReviewRepository) -> Task<Void, Never> {
        navigationToken += 1
        viewedBranch = next
        filesPoint = nil
        commitsToken += 1
        commits = .loading
        if draft != nil, draftText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            draft = nil
        }
        let session = sessionToken
        return Task {
            guard session == sessionToken, viewedBranch == next else { return }
            await loadCommits(repository: repository)
            guard session == sessionToken, viewedBranch == next else { return }
            if next == nil {
                let summary = await loader.workingTreeSummary(repository: repository)
                guard session == sessionToken, viewedBranch == next else { return }
                workingTreeSummary = summary
            }
            guard let target = defaultScope(repository: repository) else {
                if case .failed(let message) = commits {
                    diff = .failed(message)
                    diffDidChange()
                } else if next != nil, commits.value?.isEmpty == true {
                    // The branch vanished while it loaded; keep no other branch's diff under its name.
                    await show(branch: nil, repository: repository).value
                }
                return
            }
            scope = target
            await loadDiff(scope: target, repository: repository)
            guard session == sessionToken, scope == target else { return }
            await reloadFilesForScopeIfNeeded(repository: repository)
        }
    }

    /// Shows the files as they were at one timeline row, from the Files viewer.
    /// The Changes pick stays as it is.
    @discardableResult
    func selectFilesPoint(id: String) -> Task<Void, Never>? {
        guard let repository = loadedRepository, repository.isGitRepository, timeline.index(of: id) != nil else { return nil }
        let followsPick = Self.filesRevision(scope: scope, point: nil) == Self.filesRevision(scope: scope, point: id)
        let next = followsPick ? nil : id
        guard next != filesPoint else { return nil }
        navigationToken += 1
        let shownRevision = filesRevision
        filesPoint = next
        guard filesRevision != shownRevision else { return nil }
        dropFilesOfAnotherRevision()
        recomputeOpenFileMarks()
        let session = sessionToken
        return Task {
            guard session == sessionToken else { return }
            await reloadFilesForScopeIfNeeded(repository: repository)
        }
    }

    func togglePin(branch name: String) {
        if let index = pinnedBranches.firstIndex(of: name) {
            pinnedBranches.remove(at: index)
        } else {
            pinnedBranches.append(name)
        }
        if let root = pinnedRepositoryRoot ?? loadedRepository?.root {
            branchPins.save(root, pinnedBranches)
        }
    }

    private func switchScope(to next: PickyReviewScope, repository: PickyReviewRepository, settle: Duration? = nil) -> Task<Void, Never> {
        navigationToken += 1
        scope = next
        // An editor with nothing typed closes; one with text stays for when the reviewer comes back.
        if draft != nil, draftText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            draft = nil
        }
        let session = sessionToken
        return Task {
            if let settle {
                try? await Task.sleep(for: settle)
                guard !Task.isCancelled else { return }
            }
            // Closing the window released this content; do not load it back.
            // A load already waiting on Git is dropped by its own token.
            guard session == sessionToken, scope == next else { return }
            await loadDiff(scope: next, repository: repository)
            guard session == sessionToken, scope == next else { return }
            await reloadFilesForScopeIfNeeded(repository: repository)
        }
    }

    /// Saves the dragged sidebar width; nil returns to the default.
    func setSidebarWidth(_ width: CGFloat?) {
        let next = width.map { min(max($0, PickyReviewSidebarWidthPolicy.minimumWidth), PickyReviewSidebarWidthPolicy.maximumWidth) }
        guard next != sidebarWidth else { return }
        sidebarWidth = next
        layoutPreference.saveSidebarWidth(next)
    }

    /// Saves the dragged branch and commit area height; nil fits the commits again.
    func setTimelineHeight(_ height: CGFloat?) {
        let next = height.map { max($0, PickyReviewTimelineHeightPolicy.minimumHeight) }
        guard next != timelineHeight else { return }
        timelineHeight = next
        layoutPreference.saveTimelineHeight(next)
    }

    /// Switches between one column and side by side, keeping the current file in view.
    /// Wraps long lines at the viewer's width, or lets them scroll sideways again. New windows keep the choice.
    func setWrapsLines(_ wraps: Bool) {
        guard wrapsLines != wraps else { return }
        wrapsLines = wraps
        layoutPreference.saveWrapsLines(wraps)
        rebuildRows()
    }

    func select(layout next: PickyReviewDiffLayout) {
        guard layout != next else { return }
        layout = next
        layoutPreference.save(next)
        rebuildDiffRows()
        if let path = currentDiffPath {
            scrollToken += 1
            diffScrollRequest = ScrollRequest(path: path, line: nil, token: scrollToken)
        }
    }

    /// Scrolls the diff to `path`, expanding it when it is collapsed.
    func revealInChanges(path: String, line: Int? = nil) {
        navigationToken += 1
        mode = .changes
        if collapsedPaths.contains(path) {
            collapsedPaths.remove(path)
            rebuildDiffRows()
        }
        scrollToken += 1
        diffScrollRequest = ScrollRequest(path: path, line: line, token: scrollToken)
    }

    func openFile(path: String, line: Int?) {
        navigationToken += 1
        mode = .files
        let session = sessionToken
        let revision = filesRevision
        // Another file, or the same path held in another scope's version.
        if openFilePath != path || openFileRevision != revision {
            openFilePath = path
            openFile = .loading
            recomputeOpenFileMarks()
            rebuildFileRows()
            if let repository = loadedRepository {
                Task {
                    guard session == sessionToken, revision == filesRevision, openFilePath == path else { return }
                    await loadOpenFile(path: path, repository: repository)
                }
            }
        }
        if let repository = loadedRepository, listingRevision != revision {
            Task {
                guard session == sessionToken, revision == filesRevision else { return }
                await loadListing(repository: repository)
            }
        }
        scrollToken += 1
        fileScrollRequest = ScrollRequest(path: path, line: line ?? openFileMarks.blockStarts.first, token: scrollToken)
    }

    /// The viewers call this once they have scrolled, so a viewer rebuilt later
    /// restores the reviewer's own position instead of replaying the request.
    func consumeScrollRequest(token: Int) {
        if diffScrollRequest?.token == token { diffScrollRequest = nil }
        if fileScrollRequest?.token == token { fileScrollRequest = nil }
    }

    func scrollOpenFile(toLine line: Int) {
        guard let path = openFilePath else { return }
        scrollToken += 1
        fileScrollRequest = ScrollRequest(path: path, line: line, token: scrollToken)
    }

    // MARK: - Unchanged lines around the hunks

    /// The diff as the Changes viewer shows it: each file's revealed lines
    /// joined to its hunks, and the gaps that are still hidden.
    var shownDiff: (files: [PickyReviewFileDiff], gaps: [Int: PickyReviewFileGaps]) {
        if let shownDiffCache { return shownDiffCache }
        var files: [PickyReviewFileDiff] = []
        var gaps: [Int: PickyReviewFileGaps] = [:]
        for (index, file) in diffFiles.enumerated() {
            let text = newSideTexts[file.path]
            guard text != .unavailable else {
                files.append(file)
                continue
            }
            let lines: [String]? = if case .loaded(let lines) = text { lines } else { nil }
            let shown = PickyReviewContextExpansion.apply(file, newLines: lines, revealed: revealedLines[file.path] ?? IndexSet())
            files.append(shown.file)
            if shown.gaps != .none { gaps[index] = shown.gaps }
        }
        let value = (files, gaps)
        shownDiffCache = value
        return value
    }

    /// Reveals the hidden lines that start at new-side line `first`. The first
    /// reveal in a file reads its new side; a version that no longer matches the
    /// diff reveals nothing and marks the window as having new changes.
    @discardableResult
    func revealHiddenLines(path: String, first: Int, direction: PickyReviewExpandDirection) -> Task<Void, Never>? {
        guard let file = diffFile(path: path), PickyReviewContextExpansion.canExpand(file) else { return nil }
        return withNewSide(of: file) { [weak self] lines in
            self?.reveal(file: file, lines: lines, first: first, direction: direction)
        }
    }

    /// Runs `body` with the diff's new side of `file`, reading it first if needed.
    /// Nothing runs while it loads, or when it cannot be read or no longer matches the diff.
    @discardableResult
    private func withNewSide(of file: PickyReviewFileDiff, _ body: @escaping ([String]) -> Void) -> Task<Void, Never>? {
        let path = file.path
        switch newSideTexts[path] {
        case .loading, .unavailable:
            return nil
        case .loaded(let lines):
            body(lines)
            return nil
        case nil:
            guard let loaded = diff.value, let repository = loadedRepository, file.status != .deleted, !file.isBinary else { return nil }
            newSideTexts[path] = .loading
            let session = sessionToken
            return Task { [weak self] in
                guard let self else { return }
                let content = await self.loader.readFile(repository: repository, path: path, revision: loaded.numbering.newSide)
                guard session == self.sessionToken, self.diff.value == loaded, self.newSideTexts[path] == .loading else { return }
                // A file read only in part has no reliable end to reveal or render up to.
                if case .text(let lines, false) = content,
                   PickyReviewContextExpansion.matches(file, newLines: lines) {
                    self.newSideTexts[path] = .loaded(lines)
                    body(lines)
                } else {
                    self.newSideTexts[path] = .unavailable
                    // The file changed since the diff was read; a refresh shows the new diff.
                    if case .text = content, loaded.scope.revision == .workingTree { self.hasNewChanges = true }
                    self.shownDiffCache = nil
                    self.rebuildDiffRows()
                }
            }
        }
    }

    // MARK: - Markdown preview

    static func isMarkdown(path: String) -> Bool {
        PickyReviewSyntaxLanguage.language(forPath: path) == .markdown
    }

    /// Whether a changed file can be shown rendered: a Markdown file with a new side to read.
    static func canPreviewMarkdown(_ file: PickyReviewFileDiff) -> Bool {
        isMarkdown(path: file.path) && !file.isBinary && !file.isUnreadable && file.status != .deleted
    }

    /// Shows a Markdown file rendered, or as lines again. The Changes viewer
    /// renders the diff's new side, read once like revealed lines.
    func setMarkdownPreview(_ isOn: Bool, path: String) {
        guard Self.isMarkdown(path: path), markdownPreviewPaths.contains(path) != isOn else { return }
        if isOn { markdownPreviewPaths.insert(path) } else { markdownPreviewPaths.remove(path) }
        if isOn, let file = diffFile(path: path), Self.canPreviewMarkdown(file) {
            withNewSide(of: file) { [weak self] _ in self?.rebuildDiffRows() }
        }
        rebuildRows()
        find.sourceChanged()
    }

    /// What the Changes viewer renders for a previewed file.
    private func markdownPreview(for file: PickyReviewFileDiff) -> PickyReviewMarkdownPreview? {
        guard markdownPreviewPaths.contains(file.path), Self.canPreviewMarkdown(file) else { return nil }
        switch newSideTexts[file.path] {
        case .loaded(let lines): return .text(lines.joined(separator: "\n"))
        case .unavailable: return .unavailable
        case .loading, nil: return .loading
        }
    }

    private func reveal(file: PickyReviewFileDiff, lines: [String], first: Int, direction: PickyReviewExpandDirection) {
        let revealed = revealedLines[file.path] ?? IndexSet()
        let gaps = PickyReviewContextExpansion.apply(file, newLines: lines, revealed: revealed).gaps
        let hidden = gaps.above.values.first { $0.first == first } ?? gaps.below.flatMap { $0.first == first ? $0 : nil }
        if let hidden, let range = PickyReviewContextExpansion.linesToReveal(hidden, direction: direction, lineCount: lines.count) {
            revealedLines[file.path, default: IndexSet()].insert(integersIn: range)
        }
        // Even without new lines the gaps may have changed: the file's end is known now.
        shownDiffCache = nil
        rebuildDiffRows()
        find.sourceChanged()
    }

    // MARK: - Collapse and viewed

    func toggleCollapsed(path: String) {
        if collapsedPaths.contains(path) { collapsedPaths.remove(path) } else { collapsedPaths.insert(path) }
        rebuildDiffRows()
    }

    /// Marking a file as viewed collapses it; unmarking expands it again.
    /// The mark lasts only while the file's diff stays the same.
    func toggleViewed(path: String) {
        if viewedPaths.contains(path) {
            viewedPaths.remove(path)
            viewedFingerprints[path] = nil
            collapsedPaths.remove(path)
        } else if let file = diffFile(path: path) {
            viewedPaths.insert(path)
            viewedFingerprints[path] = PickyReviewViewedPolicy.fingerprint(file, scope: scope)
            collapsedPaths.insert(path)
        }
        rebuildDiffRows()
    }

    // MARK: - Comments

    /// Opens the inline editor under the last selected line. Returns false when
    /// the editor on screen still holds unsent text, which must never be
    /// discarded; text left in an editor that is out of view is saved as a
    /// comment first.
    @discardableResult
    func beginDraft(anchor: PickyReviewLineAnchor, excerpt: String, origin: PickyReviewMode) -> Bool {
        guard keepUnsavedDraftText() else {
            pendingDraftFocus = true
            pendingDraftReveal = .whole
            return false
        }
        guard let anchor = anchor.numbered(by: origin == .files ? filesNumbering : diffNumbering) else { return false }
        draft = PickyReviewDraft(editingCommentID: nil, anchor: anchor, excerpt: excerpt, origin: origin)
        draftText = ""
        pendingDraftFocus = true
        pendingDraftReveal = .inPlace
        rebuildRows()
        return true
    }

    @discardableResult
    func beginEditing(commentID: UUID, origin: PickyReviewMode) -> Bool {
        guard let comment = comments.first(where: { $0.id == commentID }), !comment.isSent else { return false }
        if draft?.editingCommentID != commentID, !keepUnsavedDraftText() {
            pendingDraftFocus = true
            pendingDraftReveal = .whole
            return false
        }
        draft = PickyReviewDraft(editingCommentID: commentID, anchor: comment.anchor, excerpt: comment.excerpt, origin: origin)
        draftText = comment.text
        pendingDraftFocus = true
        pendingDraftReveal = .inPlace
        rebuildRows()
        return true
    }

    /// Makes room for a new editor. False when the open editor is on screen
    /// with text, so the reviewer finishes it there. An editor with text that
    /// is out of view (another scope, a collapsed file, the other viewer, or
    /// lines that changed) cannot be reached, so its text becomes a comment.
    private func keepUnsavedDraftText() -> Bool {
        guard hasUnsavedDraftText, let draft else { return true }
        let isOnScreen = draft.origin == mode
            && (draft.origin == .changes ? diffRows.contains(.draft) : fileRows.contains(.draft))
        guard !isOnScreen else { return false }
        submitDraft(text: draftText)
        return true
    }

    func submitDraft(text: String) {
        guard let draft else { return }
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if let editingID = draft.editingCommentID, let index = comments.firstIndex(where: { $0.id == editingID }) {
            // An emptied edit keeps the original; deleting is an explicit action.
            if !trimmed.isEmpty { comments[index].text = trimmed }
        } else if !trimmed.isEmpty {
            comments.append(PickyReviewComment(anchor: draft.anchor, excerpt: draft.excerpt, text: trimmed))
        }
        self.draft = nil
        draftText = ""
        saveDraft()
        rebuildRows()
    }

    func cancelDraft() {
        guard draft != nil else { return }
        draft = nil
        draftText = ""
        rebuildRows()
    }

    func deleteComment(id: UUID) {
        guard let index = comments.firstIndex(where: { $0.id == id }), !comments[index].isSent else { return }
        comments.remove(at: index)
        if draft?.editingCommentID == id {
            draft = nil
            draftText = ""
        }
        forgetFailureOfNothing()
        saveDraft()
        rebuildRows()
    }

    /// The failure stays while anything is pending, so a retry is in view; with nothing pending it says nothing any more.
    private func forgetFailureOfNothing() {
        if case .failed = sendState, pendingCommentCount == 0, !hasOverallComment { sendState = .idle }
    }

    // MARK: - Unsent work

    /// Writes the unsent comments and the overall note now. Window close and
    /// app quit call it so a pending debounced save is not lost.
    func flushDraft() {
        flushOverallNoteEditor?()
        guard draftSaveTask != nil else { return }
        saveDraft()
    }

    /// Drops the saved review of this session and cancels a pending debounced save,
    /// so a later `flushDraft()` writes nothing. Called when the Pickle is deleted.
    func discardDraft() {
        isDraftDiscarded = true
        flushOverallNoteEditor = nil
        draftSaveTask?.cancel()
        draftSaveTask = nil
        draftPersistence.save(sessionID, nil)
    }

    private func scheduleDraftSave() {
        guard !isDraftDiscarded else { return }
        draftSaveTask?.cancel()
        draftSaveTask = Task { [weak self] in
            try? await Task.sleep(for: Self.draftSaveDelay)
            guard !Task.isCancelled else { return }
            self?.saveDraft()
        }
    }

    private func saveDraft() {
        draftSaveTask?.cancel()
        draftSaveTask = nil
        guard !isDraftDiscarded else { return }
        let saved = PickyReviewSavedDraft(comments: comments.filter { !$0.isSent }, overallComment: overallComment)
        draftPersistence.save(sessionID, saved.isEmpty ? nil : saved)
    }

    // MARK: - Sending

    /// Sends what is pending now. The reviewer may keep writing while the
    /// message is on its way (the sheet can be dismissed), so only the comments
    /// and note that were in the message are marked sent afterwards; anything
    /// added or reworded since stays pending.
    func send() async {
        guard canSend else { return }
        let outgoing = pendingComments
        let outgoingOverall = overallComment
        guard let message = PickyReviewPromptBuilder.message(
            scopeDescription: scopeDescription(scope),
            scope: scope,
            comments: outgoing,
            overallComment: outgoingOverall,
            shortHash: shortHash
        ) else { return }
        sendState = .sending
        do {
            try await context.send(message)
            activityLedger.record(.reviewComment, count: outgoing.count)
            let delivered = Dictionary(outgoing.map { ($0.id, $0.text) }, uniquingKeysWith: { first, _ in first })
            for index in comments.indices where delivered[comments[index].id] == comments[index].text {
                comments[index].isSent = true
                // A comment under edit was delivered as it stood. The editor now writes a new comment.
                if draft?.editingCommentID == comments[index].id { draft?.editingCommentID = nil }
            }
            if overallComment == outgoingOverall { overallComment = "" }
            saveDraft()
            sendState = .idle
            rebuildRows()
        } catch {
            sendState = .failed(error.localizedDescription)
            forgetFailureOfNothing() // everything was deleted while it was on its way
        }
    }

    // MARK: - Rows

    private func rebuildRows() {
        rebuildDiffRows()
        rebuildFileRows()
    }

    private func rebuildDiffRows() {
        let shown = shownDiff
        let files = shown.files
        let numbering = diffNumbering
        var previews: [Int: PickyReviewMarkdownPreview] = [:]
        if !markdownPreviewPaths.isEmpty {
            for (index, file) in files.enumerated() {
                if let preview = markdownPreview(for: file) { previews[index] = preview }
            }
        }
        let output = PickyReviewDiffRowBuilder.build(
            files: files,
            numbering: numbering,
            layout: layout,
            collapsedPaths: collapsedPaths,
            comments: comments,
            draft: draft,
            hiddenBelow: Set(shown.gaps.compactMap { $0.value.below == nil ? nil : $0.key }),
            previewFiles: Set(previews.keys)
        )
        diffSnapshot = PickyReviewDiffSnapshot(
            rows: output.rows,
            headerRowByFile: output.headerRowByFile,
            maxLineLength: output.maxLineLength,
            files: files,
            gaps: shown.gaps,
            markdownPreviews: previews,
            comments: comments,
            draft: draft,
            numbering: numbering,
            scope: diff.value?.scope,
            layout: layout,
            wrapsLines: wrapsLines
        )
        diffRowsVersion += 1
    }

    private func rebuildFileRows() {
        guard let path = openFilePath, case .loaded(.text(let lines, _)) = openFile else {
            if !fileRows.isEmpty {
                fileSnapshot = PickyReviewFileSnapshot()
                fileRowsVersion += 1
            }
            return
        }
        let numbering = filesNumbering
        fileSnapshot = PickyReviewFileSnapshot(
            path: path,
            lines: lines,
            rows: PickyReviewFileRowBuilder.build(path: path, lineCount: lines.count, numbering: numbering, comments: comments, draft: draft),
            comments: comments,
            draft: draft,
            numbering: numbering,
            wrapsLines: wrapsLines
        )
        fileRowsVersion += 1
    }

    /// Change marks only fit the open file when the diff's new side is the
    /// version the Files viewer shows.
    private func recomputeOpenFileMarks() {
        let fits = diff.value?.numbering.newSide == filesRevision
        openFileMarks = PickyReviewChangeMarks.compute(fits ? openFilePath.flatMap(diffFile(path:)) : nil)
    }

    /// Drops loaded diffs and file text when the window closes; comments,
    /// viewed files, and the overall note stay for the next time it opens.
    /// Where the reviewer was reading does not: the next window starts both
    /// viewers at the top.
    func releaseLoadedContent() {
        viewerGeneration += 1
        stopCheckingForChanges()
        loader.releaseRememberedAnswers()
        hasNewChanges = false
        find.dismiss()
        sessionToken += 1
        diffToken += 1
        fileToken += 1
        diffsByScope = [:]
        listingsByRevision = [:]
        listingRevision = nil
        openFileRevision = nil
        commitsToken += 1
        listingToken += 1
        diff = .idle
        commits = .idle
        branches = .idle
        workingTreeSummary = nil
        listing = .idle
        openFile = .idle
        diffSnapshot = PickyReviewDiffSnapshot()
        fileSnapshot = PickyReviewFileSnapshot()
        markdownPreviewPaths = []
        diffRowsVersion += 1
        fileRowsVersion += 1
        currentDiffPath = nil
        fileTopLine = 1
        diffScrollOffset = nil
        diffScrollRequest = nil
        fileScrollRequest = nil
        treeCache = [:]
        syntax.removeAll()
    }
}
