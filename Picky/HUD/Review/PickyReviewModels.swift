//
//  PickyReviewModels.swift
//  Picky
//
//  Value types for the Pickle review window: parsed diffs, the repository a
//  Pickle works in, file contents, and review comments anchored to lines.
//

import Foundation

/// Which change set the review window shows. The first two match the HUD git
/// chip so the window and the chip never disagree: `.uncommitted` is the
/// working tree against `HEAD`, `.branch` the working tree against the
/// merge-base with the default branch. Untracked files count in both, as they
/// do in the chip. `.commit` is one commit against its first parent.
nonisolated enum PickyReviewScope: Hashable, Sendable {
    case uncommitted
    case branch
    /// Full commit hash.
    case commit(String)

    var kind: PickyReviewScopeKind {
        switch self {
        case .uncommitted: .uncommitted
        case .branch: .branch
        case .commit: .commits
        }
    }

    var commitHash: String? {
        if case .commit(let hash) = self { return hash }
        return nil
    }

    /// The file versions this scope's new side numbers: the working tree, or the commit.
    var revision: PickyReviewRevision {
        commitHash.map(PickyReviewRevision.commit) ?? .workingTree
    }
}

/// The toolbar's scope choices; `.commits` then picks one commit.
nonisolated enum PickyReviewScopeKind: String, CaseIterable, Sendable {
    case uncommitted
    case branch
    case commits
}

/// Which version of the files a read targets.
nonisolated enum PickyReviewRevision: Hashable, Sendable {
    case workingTree
    /// Full commit hash.
    case commit(String)
}

/// One entry of the commit list, newest first.
nonisolated struct PickyReviewCommit: Identifiable, Equatable, Sendable {
    let hash: String
    let shortHash: String
    let subject: String
    let author: String
    let date: Date
    /// Already part of the branch base (`origin/main`), so not new on this branch.
    let isInBase: Bool

    var id: String { hash }
}

/// The two viewers that share one window, one sidebar, and one comment list.
nonisolated enum PickyReviewMode: String, CaseIterable, Sendable {
    case changes
    case files
}

/// How the Changes viewer lays out a diff: one column with removed lines above
/// added ones, or the old file on the left and the new file on the right.
nonisolated enum PickyReviewDiffLayout: String, CaseIterable, Codable, Sendable {
    case unified
    case split
}

/// What a HUD entry point asks the review window to show.
nonisolated enum PickyReviewOpenRequest: Equatable, Sendable {
    /// The `+N −M` chip opens `.uncommitted`; the branch label opens `.branch`.
    case changes(PickyReviewScope)
    /// The header button: the window picks the view that has something to show.
    case automatic
}

nonisolated enum PickyReviewLineKind: UInt8, Sendable {
    case context
    case addition
    case deletion
}

nonisolated struct PickyReviewDiffLine: Equatable, Sendable {
    let kind: PickyReviewLineKind
    /// Line number on the old side, or 0 when the line does not exist there.
    let oldNumber: Int
    /// Line number on the new side, or 0 when the line does not exist there.
    let newNumber: Int
    let text: String

    /// The side and number a comment on this line anchors to. Removed lines
    /// only exist on the old side; everything else is addressed by its new number.
    var anchorSide: PickyReviewLineSide { kind == .deletion ? .old : .new }
    var anchorNumber: Int { kind == .deletion ? oldNumber : newNumber }
}

nonisolated struct PickyReviewHunk: Equatable, Sendable {
    let header: String
    let lines: [PickyReviewDiffLine]
    /// Identifies the hunk's content, so a reload that leaves it unchanged can
    /// reuse work done for it (syntax colors).
    let contentID: Int

    init(header: String, lines: [PickyReviewDiffLine]) {
        self.header = header
        self.lines = lines
        var hasher = Hasher()
        hasher.combine(header)
        for line in lines {
            hasher.combine(line.kind)
            hasher.combine(line.text)
        }
        contentID = hasher.finalize()
    }
}

nonisolated enum PickyReviewFileStatus: String, Equatable, Sendable {
    case added
    case modified
    case deleted
    case renamed
}

nonisolated struct PickyReviewFileDiff: Identifiable, Equatable, Sendable {
    let path: String
    let previousPath: String?
    let status: PickyReviewFileStatus
    let isBinary: Bool
    /// Only the first part of the file could be read (untracked files over the size cap).
    let isTruncated: Bool
    /// Git's file modes when only they changed or changed along with the content, such as 100644 and 100755.
    let oldMode: String?
    let newMode: String?
    let hunks: [PickyReviewHunk]
    let additions: Int
    let deletions: Int

    init(
        path: String,
        previousPath: String? = nil,
        status: PickyReviewFileStatus,
        isBinary: Bool = false,
        isTruncated: Bool = false,
        oldMode: String? = nil,
        newMode: String? = nil,
        hunks: [PickyReviewHunk]
    ) {
        self.path = path
        self.previousPath = previousPath
        self.status = status
        self.isBinary = isBinary
        self.isTruncated = isTruncated
        self.oldMode = oldMode
        self.newMode = newMode
        self.hunks = hunks
        var additions = 0
        var deletions = 0
        for hunk in hunks {
            for line in hunk.lines {
                switch line.kind {
                case .addition: additions += 1
                case .deletion: deletions += 1
                case .context: break
                }
            }
        }
        self.additions = additions
        self.deletions = deletions
    }

    var id: String { path }
    var name: String { (path as NSString).lastPathComponent }
    var directory: String { (path as NSString).deletingLastPathComponent }
    var changedLineCount: Int { additions + deletions }
    var lineCount: Int { hunks.reduce(0) { $0 + $1.lines.count } }
}

nonisolated struct PickyReviewDiff: Equatable, Sendable {
    let scope: PickyReviewScope
    let files: [PickyReviewFileDiff]
    /// The commit the old side's line numbers count in: `HEAD`, the
    /// merge-base, or the commit's first parent. Git's empty tree when the
    /// old side has no files (before the first commit, or a root commit).
    let oldSideCommit: String

    init(scope: PickyReviewScope, files: [PickyReviewFileDiff], oldSideCommit: String = PickyReviewGitService.emptyTreeHash) {
        self.scope = scope
        // Every load, including automatic-entry caches and change checks, shares the sidebar order.
        let nodes = PickyReviewTreeBuilder.build(paths: files.map(\.path))
        let filesByPath = Dictionary(uniqueKeysWithValues: files.map { ($0.path, $0) })
        self.files = nodes.flatMap(\.filePaths).compactMap { filesByPath[$0] }
        self.oldSideCommit = oldSideCommit
    }

    /// The file versions this diff's line numbers count in.
    var numbering: PickyReviewNumbering {
        PickyReviewNumbering(oldSide: .commit(oldSideCommit), newSide: scope.revision)
    }

    var additions: Int { files.reduce(0) { $0 + $1.additions } }
    var deletions: Int { files.reduce(0) { $0 + $1.deletions } }
    var isEmpty: Bool { files.isEmpty }

    func file(path: String) -> PickyReviewFileDiff? {
        files.first { $0.path == path }
    }
}

nonisolated struct PickyReviewRepository: Equatable, Sendable {
    /// Absolute folder every relative path resolves against: the git top level,
    /// or the Pickle folder itself outside a repository.
    let root: String
    let isGitRepository: Bool
    let branchName: String?
    /// Human-readable ref the branch scope is measured from, such as `origin/main`.
    let baseRef: String?
    let baseCommit: String?

    var supportsBranchScope: Bool { isGitRepository && baseCommit != nil }
}

nonisolated struct PickyReviewFileListing: Equatable, Sendable {
    let paths: [String]
    /// The folder had more files than the listing keeps.
    let isTruncated: Bool
}

nonisolated enum PickyReviewFileContent: Equatable, Sendable {
    case text(lines: [String], isTruncated: Bool)
    case binary
    /// Deleted or moved since the listing was read.
    case missing
    case unreadable
}

nonisolated enum PickyReviewLineSide: String, Hashable, Sendable {
    case old
    case new
}

/// The file versions a viewer's line numbers count in: the diff's old side
/// (`HEAD`, the merge-base, or a commit's parent) and its new side (the
/// working tree or a commit). A line number means nothing in another version
/// of the file, so a comment shows only where its own version is on screen.
nonisolated struct PickyReviewNumbering: Hashable, Sendable {
    /// Nil in the Files viewer, which has no old side.
    let oldSide: PickyReviewRevision?
    let newSide: PickyReviewRevision

    func revision(for side: PickyReviewLineSide) -> PickyReviewRevision? {
        side == .old ? oldSide : newSide
    }

    /// The Files viewer: one version of every file, numbered as the new side.
    static func files(_ revision: PickyReviewRevision) -> PickyReviewNumbering {
        PickyReviewNumbering(oldSide: nil, newSide: revision)
    }
}

/// Where a comment points: a line range on one side of one file, in one
/// version of it. Line numbers, not row positions, let one comment appear in
/// the diff and in the file viewer, and in any later diff of the same version.
nonisolated struct PickyReviewLineAnchor: Hashable, Sendable {
    let path: String
    let side: PickyReviewLineSide
    let startLine: Int
    let endLine: Int
    /// The file version these line numbers count in. A removed line counts in
    /// the commit it was removed from (`HEAD` or the merge-base when it was
    /// written, or a commit's parent), so a later commit does not move it onto
    /// other lines.
    var revision: PickyReviewRevision

    init(path: String, side: PickyReviewLineSide, startLine: Int, endLine: Int, revision: PickyReviewRevision = .workingTree) {
        self.path = path
        self.side = side
        self.startLine = startLine
        self.endLine = endLine
        self.revision = revision
    }

    /// The anchor as a comment written in a viewer numbered by `numbering`
    /// stores it. Nil for a side that viewer does not have.
    func numbered(by numbering: PickyReviewNumbering) -> PickyReviewLineAnchor? {
        guard let revision = numbering.revision(for: side) else { return nil }
        return PickyReviewLineAnchor(path: path, side: side, startLine: startLine, endLine: endLine, revision: revision)
    }

    /// The commit whose files number this anchor; nil in the working tree.
    var commitHash: String? {
        if case .commit(let hash) = revision { return hash }
        return nil
    }

    /// Whether a viewer numbered by `numbering` shows this anchor's lines.
    func isVisible(in numbering: PickyReviewNumbering) -> Bool {
        numbering.revision(for: side) == revision
    }

    func covers(path: String, side: PickyReviewLineSide, line: Int, numbering: PickyReviewNumbering) -> Bool {
        self.path == path && self.side == side && (startLine...endLine).contains(line) && isVisible(in: numbering)
    }
}

struct PickyReviewComment: Identifiable, Equatable {
    let id: UUID
    let anchor: PickyReviewLineAnchor
    /// The first commented lines, quoted in the message so the Pickle sees
    /// exactly what the reviewer saw even if the file changes again.
    let excerpt: String
    var text: String
    var isSent: Bool

    init(id: UUID = UUID(), anchor: PickyReviewLineAnchor, excerpt: String, text: String, isSent: Bool = false) {
        self.id = id
        self.anchor = anchor
        self.excerpt = excerpt
        self.text = text
        self.isSent = isSent
    }
}

/// What the Changes viewer draws: its rows and everything they index into,
/// replaced together. A table reads only the snapshot it last reloaded with,
/// so AppKit asking for a row before the next reload (a scroll right after a
/// refresh, before SwiftUI's update) gets a consistent answer instead of an
/// index past the end of newer arrays.
struct PickyReviewDiffSnapshot {
    var rows: [PickyReviewDiffRow] = []
    var headerRowByFile: [Int: Int] = [:]
    var maxLineLength = 80
    var files: [PickyReviewFileDiff] = []
    var comments: [PickyReviewComment] = []
    var draft: PickyReviewDraft?
    var numbering = PickyReviewNumbering.files(.workingTree)
    var scope: PickyReviewScope?
    var layout = PickyReviewDiffLayout.unified
}

/// The Files viewer's counterpart of `PickyReviewDiffSnapshot`.
struct PickyReviewFileSnapshot {
    var path: String?
    var lines: [String] = []
    var rows: [PickyReviewFileRow] = []
    var comments: [PickyReviewComment] = []
    var draft: PickyReviewDraft?
    var numbering = PickyReviewNumbering.files(.workingTree)
}

struct PickyReviewDraft: Equatable {
    /// Set when the bubble edits a saved comment instead of adding one.
    var editingCommentID: UUID?
    let anchor: PickyReviewLineAnchor
    let excerpt: String
    /// The viewer that shows the inline editor; the other viewer never opens a
    /// second editor for the same draft.
    let origin: PickyReviewMode
}
