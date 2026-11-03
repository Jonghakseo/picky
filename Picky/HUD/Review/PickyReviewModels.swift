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
/// `.range` is a run of commits picked on the timeline: from `from` (included,
/// measured against its first parent) through `to`, or through the working
/// tree when `to` is nil.
nonisolated enum PickyReviewScope: Hashable, Sendable {
    case uncommitted
    case branch
    /// Full commit hash.
    case commit(String)
    /// Full commit hashes, oldest first.
    case range(from: String, to: String?)

    var commitHash: String? {
        if case .commit(let hash) = self { return hash }
        return nil
    }

    /// The file versions this scope's new side numbers: the working tree, or the commit.
    var revision: PickyReviewRevision {
        switch self {
        case .uncommitted, .branch: .workingTree
        case .commit(let hash): .commit(hash)
        case .range(_, let to): to.map(PickyReviewRevision.commit) ?? .workingTree
        }
    }

    /// The commits this scope names, which must still be in the history it was picked from.
    var namedCommits: [String] {
        switch self {
        case .uncommitted, .branch: []
        case .commit(let hash): [hash]
        case .range(let from, let to): [from] + (to.map { [$0] } ?? [])
        }
    }
}

/// Which version of the files a read targets.
nonisolated enum PickyReviewRevision: Hashable, Sendable, Codable {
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
    /// `git --numstat` totals; zero when they were not read.
    var filesChanged = 0
    var additions = 0
    var deletions = 0

    var id: String { hash }
}

/// A local branch the review window can show without checking it out.
nonisolated struct PickyReviewBranch: Identifiable, Equatable, Sendable {
    let name: String
    let tipCommit: String
    let committerDate: Date
    /// The worktree that has the branch checked out, if any.
    var worktreePath: String?

    var id: String { name }
}

/// What the working tree changed since `HEAD`, untracked files included, for
/// the timeline's first row.
nonisolated struct PickyReviewWorkingTreeSummary: Equatable, Sendable {
    let filesChanged: Int
    let additions: Int
    let deletions: Int

    var isEmpty: Bool { filesChanged == 0 }
}

/// Another Pickle's folder, so a branch checked out there can be named after it.
struct PickyReviewPickleFolder: Equatable {
    let title: String
    let cwd: String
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

    /// The numbers in the `@@ -a[,b] +c[,d] @@` header; an omitted count means one line. When a side has no lines, its
    /// start is the line just before the change.
    var ranges: (oldStart: Int, oldCount: Int, newStart: Int, newCount: Int) {
        let parts = header.split(separator: " ")
        func parse(_ part: Substring?) -> (Int, Int) {
            guard let part else { return (0, 0) }
            let fields = part.dropFirst().split(separator: ",", omittingEmptySubsequences: false)
            let start = Int(fields.first ?? "") ?? 0
            let count = fields.count > 1 ? Int(fields[1]) ?? 0 : 1
            return (start, count)
        }
        let old = parse(parts.first { $0.hasPrefix("-") })
        let new = parse(parts.first { $0.hasPrefix("+") })
        return (old.0, old.1, new.0, new.1)
    }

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
    /// The file could not be read at all (an untracked file without read access), so
    /// its empty hunk list means "unknown", not "empty".
    let isUnreadable: Bool
    /// Git's file modes, such as 100644 and 100755: the old side's mode for a
    /// deleted file or a mode change, the new side's for an added file or a mode change.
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
        isUnreadable: Bool = false,
        oldMode: String? = nil,
        newMode: String? = nil,
        hunks: [PickyReviewHunk]
    ) {
        self.path = path
        self.previousPath = previousPath
        self.status = status
        self.isBinary = isBinary
        self.isTruncated = isTruncated
        self.isUnreadable = isUnreadable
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

    /// One logical file out of two entries for the same path, which Git emits
    /// for a type change (regular file ↔ symlink): a deletion of the old
    /// object and an addition of the new one. Both sides' lines and modes are
    /// kept, old side first, so nothing the reviewer must judge is dropped.
    func merging(_ other: PickyReviewFileDiff) -> PickyReviewFileDiff {
        let mergedStatus: PickyReviewFileStatus = switch (status, other.status) {
        case (.deleted, .added), (.added, .deleted): .modified
        default: status
        }
        return PickyReviewFileDiff(
            path: path,
            previousPath: previousPath ?? other.previousPath,
            status: mergedStatus,
            isBinary: isBinary || other.isBinary,
            isTruncated: isTruncated || other.isTruncated,
            isUnreadable: isUnreadable || other.isUnreadable,
            oldMode: oldMode ?? other.oldMode,
            newMode: newMode ?? other.newMode,
            hunks: hunks + other.hunks
        )
    }

    /// Entries that share a path become one, in the order the path first appears.
    static func coalesced(_ files: [PickyReviewFileDiff]) -> [PickyReviewFileDiff] {
        var indexByPath: [String: Int] = [:]
        var result: [PickyReviewFileDiff] = []
        result.reserveCapacity(files.count)
        for file in files {
            if let index = indexByPath[file.path] {
                result[index] = result[index].merging(file)
            } else {
                indexByPath[file.path] = result.count
                result.append(file)
            }
        }
        return result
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

    /// Git's well-known empty tree, the old side before the first commit (`EMPTY_TREE_HASH` in the Host).
    static let emptyTreeHash = "4b825dc642cb6eb9a060e54bf8d69288fbee4904"

    init(scope: PickyReviewScope, files: [PickyReviewFileDiff], oldSideCommit: String = PickyReviewDiff.emptyTreeHash) {
        self.scope = scope
        // Every load, including automatic-entry caches and change checks, shares the sidebar order.
        // The sidebar and the stream identify a file by path, so a path appears once.
        let unique = PickyReviewFileDiff.coalesced(files)
        let nodes = PickyReviewTreeBuilder.build(paths: unique.map(\.path))
        let filesByPath = Dictionary(uniqueKeysWithValues: unique.map { ($0.path, $0) })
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

nonisolated enum PickyReviewLineSide: String, Hashable, Sendable, Codable {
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
nonisolated struct PickyReviewLineAnchor: Hashable, Sendable, Codable {
    /// The file as the viewers show it: its current path.
    let path: String
    /// Where the file lived in the old side's commit when that differs from
    /// `path` (a renamed file's removed lines). Only set on the old side;
    /// matching in the viewers keeps using `path`.
    let sourcePath: String?
    let side: PickyReviewLineSide
    let startLine: Int
    let endLine: Int
    /// The file version these line numbers count in. A removed line counts in
    /// the commit it was removed from (`HEAD` or the merge-base when it was
    /// written, or a commit's parent), so a later commit does not move it onto
    /// other lines.
    var revision: PickyReviewRevision

    init(
        path: String,
        sourcePath: String? = nil,
        side: PickyReviewLineSide,
        startLine: Int,
        endLine: Int,
        revision: PickyReviewRevision = .workingTree
    ) {
        self.path = path
        self.sourcePath = sourcePath == path ? nil : sourcePath
        self.side = side
        self.startLine = startLine
        self.endLine = endLine
        self.revision = revision
    }

    /// The anchor as a comment written in a viewer numbered by `numbering`
    /// stores it. Nil for a side that viewer does not have.
    func numbered(by numbering: PickyReviewNumbering) -> PickyReviewLineAnchor? {
        guard let revision = numbering.revision(for: side) else { return nil }
        return PickyReviewLineAnchor(path: path, sourcePath: sourcePath, side: side, startLine: startLine, endLine: endLine, revision: revision)
    }

    /// The path these line numbers are valid for in `revision`: the old
    /// side's own name for a renamed file, otherwise `path`.
    var revisionPath: String { sourcePath ?? path }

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

/// Codable so unsent comments survive a restart (`PickyReviewDraftPersistence`).
nonisolated struct PickyReviewComment: Identifiable, Equatable, Sendable, Codable {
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
    /// Unchanged lines still hidden around each file's hunks, by file index.
    var gaps: [Int: PickyReviewFileGaps] = [:]
    /// Markdown files shown rendered, by file index.
    var markdownPreviews: [Int: PickyReviewMarkdownPreview] = [:]
    var comments: [PickyReviewComment] = []
    var draft: PickyReviewDraft?
    var numbering = PickyReviewNumbering.files(.workingTree)
    var scope: PickyReviewScope?
    var layout = PickyReviewDiffLayout.unified
    var wrapsLines = false
}

/// The Files viewer's counterpart of `PickyReviewDiffSnapshot`.
struct PickyReviewFileSnapshot {
    var path: String?
    var lines: [String] = []
    var rows: [PickyReviewFileRow] = []
    var comments: [PickyReviewComment] = []
    var draft: PickyReviewDraft?
    var numbering = PickyReviewNumbering.files(.workingTree)
    var wrapsLines = false
}

/// What the Changes viewer renders for a Markdown file shown as a preview.
nonisolated enum PickyReviewMarkdownPreview: Equatable, Sendable {
    case loading
    /// The file after the change.
    case text(String)
    /// Unreadable, or changed since the diff was read.
    case unavailable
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
