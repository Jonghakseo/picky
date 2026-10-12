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
    let hunks: [PickyReviewHunk]
    let additions: Int
    let deletions: Int

    init(
        path: String,
        previousPath: String? = nil,
        status: PickyReviewFileStatus,
        isBinary: Bool = false,
        isTruncated: Bool = false,
        hunks: [PickyReviewHunk]
    ) {
        self.path = path
        self.previousPath = previousPath
        self.status = status
        self.isBinary = isBinary
        self.isTruncated = isTruncated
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

/// Where a comment points: a line range on one side of one file. Line numbers,
/// not row positions, let one comment appear in the diff and in the file viewer.
nonisolated struct PickyReviewLineAnchor: Hashable, Sendable {
    let path: String
    let side: PickyReviewLineSide
    let startLine: Int
    let endLine: Int
    /// The scope whose file versions number this anchor. Nil for new-side
    /// anchors in the working tree, which match every working-tree view.
    /// Removed lines are numbered in the base of one scope (`HEAD` or the
    /// merge-base), and both sides of a commit are numbered by that commit,
    /// so those anchors only match rows of their own scope.
    var baseScope: PickyReviewScope?

    init(path: String, side: PickyReviewLineSide, startLine: Int, endLine: Int, baseScope: PickyReviewScope? = nil) {
        self.path = path
        self.side = side
        self.startLine = startLine
        self.endLine = endLine
        self.baseScope = baseScope
    }

    /// The anchor as a comment made in `scope` stores it.
    func numbered(in scope: PickyReviewScope) -> PickyReviewLineAnchor {
        let base: PickyReviewScope? = scope.commitHash != nil || side == .old ? scope : nil
        return PickyReviewLineAnchor(path: path, side: side, startLine: startLine, endLine: endLine, baseScope: base)
    }

    /// The commit whose file versions number this anchor, if any.
    var commitHash: String? { baseScope?.commitHash }

    /// Whether a view of `scope` shows this anchor's lines.
    func isVisible(in scope: PickyReviewScope) -> Bool {
        if scope.commitHash != nil || commitHash != nil { return baseScope == scope }
        return side == .new || baseScope == nil || baseScope == scope
    }

    func covers(path: String, side: PickyReviewLineSide, line: Int, scope: PickyReviewScope) -> Bool {
        self.path == path && self.side == side && (startLine...endLine).contains(line) && isVisible(in: scope)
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

struct PickyReviewDraft: Equatable {
    /// Set when the bubble edits a saved comment instead of adding one.
    var editingCommentID: UUID?
    let anchor: PickyReviewLineAnchor
    let excerpt: String
    /// The viewer that shows the inline editor; the other viewer never opens a
    /// second editor for the same draft.
    let origin: PickyReviewMode
}
