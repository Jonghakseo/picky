//
//  PickyReviewStoreSupport.swift
//  Picky
//
//  Values and policies the review store works with: what a window shows for
//  the change check, where layout choices are saved, the sidebar's size
//  limits, and the Pickle the window reviews.
//

import Foundation

/// What the review window shows, as last loaded.
nonisolated struct PickyReviewShownContent: Sendable {
    let repository: PickyReviewRepository
    let scope: PickyReviewScope
    /// The file versions the Files viewer shows.
    var filesRevision: PickyReviewRevision = .workingTree
    /// The local branch the timeline shows; nil is the checked-out one.
    var branch: String? = nil
    let diff: PickyReviewDiff?
    let commits: [PickyReviewCommit]?
    /// The file list and open file count only while the Files viewer shows them.
    let listing: PickyReviewFileListing?
    let openFile: PickyReviewShownFile?
}

nonisolated struct PickyReviewShownFile: Sendable {
    let path: String
    let content: PickyReviewFileContent
}

/// The reads of one change check. The sequence is the same for every loader; what differs is how the large answers are
/// compared: by value (read everything again) or, for the Host loader, by fingerprint when it remembers the answer behind
/// what the window shows.
nonisolated struct PickyReviewChangeReads: Sendable {
    /// Nil when the folder is gone. Throws when the read itself failed, which says nothing about the folder.
    var probe: @Sendable (String) async throws -> PickyReviewRepository?
    var commitHashes: @Sendable (PickyReviewRepository, String?) async throws -> [String]
    var diffChanged: @Sendable (PickyReviewDiff, PickyReviewRepository, PickyReviewScope) async -> Bool
    var listingChanged: @Sendable (PickyReviewFileListing, PickyReviewRepository, PickyReviewRevision) async -> Bool
    var fileChanged: @Sendable (PickyReviewShownFile, PickyReviewRepository, PickyReviewRevision) async -> Bool

    /// Reads everything again and compares values.
    static func byValue(_ loader: PickyReviewLoading) -> PickyReviewChangeReads {
        PickyReviewChangeReads(
            probe: { try await loader.probe(cwd: $0) },
            commitHashes: { try await loader.listCommitHashes(repository: $0, branch: $1) },
            diffChanged: { shown, repository, scope in
                guard let current = try? await loader.loadDiff(repository: repository, scope: scope) else { return false }
                return current != shown
            },
            listingChanged: { shown, repository, revision in await loader.listFiles(repository: repository, revision: revision) != shown },
            fileChanged: { shown, repository, revision in
                await loader.readFile(repository: repository, path: shown.path, revision: revision) != shown.content
            }
        )
    }
}

/// Whether a refresh would show something else. Runs off the main actor:
/// comparing a large diff is not free.
nonisolated enum PickyReviewChangeCheck {
    static func differs(_ shown: PickyReviewShownContent, cwd: String, loader: PickyReviewLoading) async -> Bool {
        await differs(shown, cwd: cwd, reads: .byValue(loader))
    }

    static func differs(_ shown: PickyReviewShownContent, cwd: String, reads: PickyReviewChangeReads) async -> Bool {
        let probed: PickyReviewRepository?
        do { probed = try await reads.probe(cwd) } catch { return false } // a read that failed says nothing about the folder
        guard let repository = probed else { return true }
        if repository != shown.repository { return true }
        if repository.isGitRepository {
            // Commits' changes are fixed; new or rewritten history is not. The hashes are small, so they are compared by value.
            if let commits = shown.commits, let current = try? await reads.commitHashes(repository, shown.branch),
               current != commits.map(\.hash) {
                return true
            }
            if shown.scope.revision == .workingTree, let diff = shown.diff, await reads.diffChanged(diff, repository, shown.scope) {
                return true
            }
        }
        let revision = shown.filesRevision
        if let listing = shown.listing, await reads.listingChanged(listing, repository, revision) { return true }
        if let file = shown.openFile, await reads.fileChanged(file, repository, revision) { return true }
        return false
    }
}

/// Where the window's layout choices (diff layout, sidebar width) live
/// between windows and app runs.
struct PickyReviewLayoutPreference {
    let load: () -> PickyReviewDiffLayout
    let save: (PickyReviewDiffLayout) -> Void
    var loadSidebarWidth: () -> CGFloat? = { nil }
    var saveSidebarWidth: (CGFloat?) -> Void = { _ in }
    var loadTimelineHeight: () -> CGFloat? = { nil }
    var saveTimelineHeight: (CGFloat?) -> Void = { _ in }
    var loadWrapsLines: () -> Bool = { false }
    var saveWrapsLines: (Bool) -> Void = { _ in }

    /// Not persisted: tests and previews.
    static var inMemory: PickyReviewLayoutPreference {
        PickyReviewLayoutPreference(load: { .unified }, save: { _ in })
    }

    @MainActor
    static func backed(by settingsStore: PickySettingsStore) -> PickyReviewLayoutPreference {
        let persistence = PickySettingsPersistenceCoordinator.shared(for: settingsStore)
        return PickyReviewLayoutPreference(
            load: { settingsStore.load().reviewDiffLayout },
            save: { layout in persistence.enqueue { $0.reviewDiffLayout = layout } },
            loadSidebarWidth: { settingsStore.load().reviewSidebarWidth.map { CGFloat($0) } },
            saveSidebarWidth: { width in persistence.enqueue { $0.reviewSidebarWidth = width.map(Double.init) } },
            loadTimelineHeight: { settingsStore.load().reviewTimelineHeight.map { CGFloat($0) } },
            saveTimelineHeight: { height in persistence.enqueue { $0.reviewTimelineHeight = height.map(Double.init) } },
            loadWrapsLines: { settingsStore.load().reviewWrapsLines },
            saveWrapsLines: { wraps in persistence.enqueue { $0.reviewWrapsLines = wraps } }
        )
    }
}

/// How wide the review window's sidebar may be.
nonisolated enum PickyReviewSidebarWidthPolicy {
    static let defaultWidth: CGFloat = 300
    static let minimumWidth: CGFloat = 200
    static let maximumWidth: CGFloat = 640
    /// The changes or files viewer keeps at least this much room.
    static let minimumContentWidth: CGFloat = 420

    /// The width to lay out: the saved choice (or the default), kept between
    /// the minimum and what the window leaves after the viewer's minimum.
    static func width(saved: CGFloat?, windowWidth: CGFloat) -> CGFloat {
        let upper = max(minimumWidth, min(maximumWidth, windowWidth - minimumContentWidth))
        return min(max(saved ?? defaultWidth, minimumWidth), upper)
    }
}

/// How tall the sidebar's branch and commit area may be. Without a dragged
/// height it fits the commits, up to `fitFraction` of the sidebar.
nonisolated enum PickyReviewTimelineHeightPolicy {
    static let fitFraction: CGFloat = 0.45
    /// Room for the branch button and about one commit.
    static let minimumHeight: CGFloat = 120
    /// The file tree below keeps at least this much.
    static let minimumFileTreeHeight: CGFloat = 160

    static func height(_ height: CGFloat, sidebarHeight: CGFloat) -> CGFloat {
        let upper = max(minimumHeight, sidebarHeight - minimumFileTreeHeight)
        return min(max(height, minimumHeight), upper)
    }
}

/// How the window reaches the Pickle that owns it.
struct PickyReviewSessionContext {
    let sessionID: String
    let title: String
    let cwd: String?
    /// Read at send time to tell the user when the message will be delivered.
    let isRunning: () -> Bool
    /// Delivers the review as a follow-up: queued behind a running response,
    /// or started right away when the Pickle is idle.
    let send: (String) async throws -> Void
    /// Other Pickles' folders, so the branch picker can name the branches they have checked out.
    var otherPickles: () -> [PickyReviewPickleFolder] = { [] }
}

/// One file of the diff as it is after the change, read when a reveal or a Markdown preview needs it.
enum PickyReviewNewSideText: Equatable {
    /// Being read since the load with this session token; a later load drops the answer.
    case loading(session: Int)
    case loaded([String])
    /// Unreadable, or not the version the diff was made from (it changed since): nothing can be revealed.
    case unavailable

    /// Whether a refresh, now the load `session`, has to ask for the text again: there is none, and no answer is coming.
    func needsAnotherRead(session current: Int) -> Bool {
        switch self {
        case .loaded: false
        case .loading(let session): session != current
        case .unavailable: true
        }
    }
}

extension PickyReviewStore {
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
}
