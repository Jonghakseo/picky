//
//  PickyReviewPolicies.swift
//  Picky
//
//  Pure decisions behind the review window: which files start collapsed,
//  how diff and file rows are laid out around comments, where change markers
//  go in the file viewer, which view a HUD entry point lands on, and the
//  message a review sends to the Pickle.
//

import Foundation

// MARK: - Collapse

nonisolated enum PickyReviewCollapsePolicy {
    /// Files with more changed lines than this start collapsed.
    static let largeDiffLineThreshold = 800

    enum Reason: Equatable {
        case large
        case generated
        case binary
    }

    static func reason(for file: PickyReviewFileDiff) -> Reason? {
        if file.isBinary { return .binary }
        if isGenerated(path: file.path) { return .generated }
        if file.changedLineCount > largeDiffLineThreshold { return .large }
        return nil
    }

    static func startsCollapsed(_ file: PickyReviewFileDiff) -> Bool {
        switch reason(for: file) {
        case .large, .generated: true
        case .binary, nil: false
        }
    }

    private static let generatedFileNames: Set<String> = [
        "package-lock.json", "pnpm-lock.yaml", "yarn.lock", "bun.lockb", "Cargo.lock",
        "Podfile.lock", "Gemfile.lock", "composer.lock", "poetry.lock", "Package.resolved", "go.sum",
    ]

    static func isGenerated(path: String) -> Bool {
        let components = path.split(separator: "/")
        guard let name = components.last.map(String.init) else { return false }
        if generatedFileNames.contains(name) { return true }
        if name.hasSuffix(".xcstrings") || name.hasSuffix(".min.js") || name.hasSuffix(".min.css") || name.hasSuffix(".map") {
            return true
        }
        return components.dropLast().contains { $0 == "Generated" || $0 == "dist" }
    }
}

// MARK: - Viewed

nonisolated enum PickyReviewViewedPolicy {
    /// Identifies a file's diff content. A viewed mark is kept only while this
    /// stays the same, so new edits to a reviewed file bring it back.
    static func fingerprint(_ file: PickyReviewFileDiff, scope: PickyReviewScope) -> Int {
        var hasher = Hasher()
        hasher.combine(scope)
        hasher.combine(file.status)
        hasher.combine(file.isBinary)
        for hunk in file.hunks {
            hasher.combine(hunk.header)
            for line in hunk.lines {
                hasher.combine(line.kind)
                hasher.combine(line.text)
            }
        }
        return hasher.finalize()
    }
}

// MARK: - Diff rows

nonisolated struct PickyReviewLineRef: Hashable, Sendable {
    let file: Int
    let hunk: Int
    let line: Int
}

nonisolated enum PickyReviewDiffRow: Equatable, Sendable {
    case fileHeader(file: Int)
    /// Why a file shows no lines: collapsed (large/generated) or binary.
    case notice(file: Int)
    case hunkHeader(file: Int, hunk: Int)
    case line(PickyReviewLineRef)
    case comment(index: Int)
    case draft
    case fileGap(file: Int)
}

enum PickyReviewDiffRowBuilder {
    struct Output: Equatable {
        var rows: [PickyReviewDiffRow]
        var headerRowByFile: [Int: Int]
        /// Longest drawn line, in characters, for the horizontal scroll width.
        var maxLineLength: Int
    }

    static let maxDrawnCharacters = 400

    static func build(
        files: [PickyReviewFileDiff],
        scope: PickyReviewScope,
        collapsedPaths: Set<String>,
        comments: [PickyReviewComment],
        draft: PickyReviewDraft?
    ) -> Output {
        let commentsByAnchor = PickyReviewCommentIndex(comments: comments, editingCommentID: draft?.editingCommentID, scope: scope)
        let changesDraft = draft?.origin == .changes ? draft : nil
        var rows: [PickyReviewDiffRow] = []
        rows.reserveCapacity(files.reduce(0) { $0 + (collapsedPaths.contains($1.path) ? 3 : $1.lineCount + $1.hunks.count + 2) })
        var headers: [Int: Int] = [:]
        var widest = 80

        for (fileIndex, file) in files.enumerated() {
            headers[fileIndex] = rows.count
            rows.append(.fileHeader(file: fileIndex))
            if file.isBinary {
                rows.append(.notice(file: fileIndex))
                rows.append(.fileGap(file: fileIndex))
                continue
            }
            if collapsedPaths.contains(file.path) {
                if PickyReviewCollapsePolicy.startsCollapsed(file) { rows.append(.notice(file: fileIndex)) }
                rows.append(.fileGap(file: fileIndex))
                continue
            }
            for (hunkIndex, hunk) in file.hunks.enumerated() {
                rows.append(.hunkHeader(file: fileIndex, hunk: hunkIndex))
                for (lineIndex, line) in hunk.lines.enumerated() {
                    widest = max(widest, min(line.text.utf16.count, maxDrawnCharacters))
                    rows.append(.line(PickyReviewLineRef(file: fileIndex, hunk: hunkIndex, line: lineIndex)))
                    let key = PickyReviewCommentIndex.Key(path: file.path, side: line.anchorSide, line: line.anchorNumber)
                    for commentIndex in commentsByAnchor.comments(endingAt: key) {
                        rows.append(.comment(index: commentIndex))
                    }
                    if let changesDraft, changesDraft.anchor.endLine == line.anchorNumber,
                       changesDraft.anchor.covers(path: file.path, side: line.anchorSide, line: line.anchorNumber, scope: scope) {
                        rows.append(.draft)
                    }
                }
            }
            rows.append(.fileGap(file: fileIndex))
        }
        return Output(rows: rows, headerRowByFile: headers, maxLineLength: widest)
    }
}

/// Comments grouped by the last line they cover, skipping the one being edited
/// (its inline editor takes its place).
nonisolated struct PickyReviewCommentIndex {
    struct Key: Hashable {
        let path: String
        let side: PickyReviewLineSide
        let line: Int
    }

    private var byKey: [Key: [Int]] = [:]

    /// `scope` drops comments on removed lines of another scope's base.
    init(comments: [PickyReviewComment], editingCommentID: UUID? = nil, scope: PickyReviewScope? = nil) {
        for (index, comment) in comments.enumerated() where comment.id != editingCommentID {
            if comment.anchor.side == .old, let scope, let base = comment.anchor.baseScope, base != scope { continue }
            let key = Key(path: comment.anchor.path, side: comment.anchor.side, line: comment.anchor.endLine)
            byKey[key, default: []].append(index)
        }
    }

    func comments(endingAt key: Key) -> [Int] {
        byKey[key] ?? []
    }
}

// MARK: - File rows

nonisolated enum PickyReviewFileRow: Equatable, Sendable {
    /// One-based line number.
    case line(Int)
    case comment(index: Int)
    case draft
}

enum PickyReviewFileRowBuilder {
    static func build(
        path: String,
        lineCount: Int,
        comments: [PickyReviewComment],
        draft: PickyReviewDraft?
    ) -> [PickyReviewFileRow] {
        let index = PickyReviewCommentIndex(comments: comments, editingCommentID: draft?.editingCommentID)
        let filesDraft = draft?.origin == .files && draft?.anchor.path == path ? draft : nil
        guard lineCount > 0 else { return [] }
        var rows: [PickyReviewFileRow] = []
        rows.reserveCapacity(lineCount + comments.count + 1)
        for number in 1...lineCount {
            rows.append(.line(number))
            for commentIndex in index.comments(endingAt: .init(path: path, side: .new, line: number)) {
                rows.append(.comment(index: commentIndex))
            }
            if let filesDraft, filesDraft.anchor.side == .new, filesDraft.anchor.endLine == number {
                rows.append(.draft)
            }
        }
        return rows
    }
}

// MARK: - Change markers for the file viewer

/// Gutter markers that place a file's changes in the full file, like an
/// editor: added and modified lines, and where lines were removed.
nonisolated struct PickyReviewChangeMarks: Equatable, Sendable {
    enum Mark: Equatable, Sendable {
        case added
        case modified
    }

    /// New-side line number → marker.
    var marks: [Int: Mark] = [:]
    /// New-side line number that directly follows removed lines → removed count.
    var removalsBefore: [Int: Int] = [:]
    /// First new-side line of each change block, ascending, for next/previous navigation.
    var blockStarts: [Int] = []

    static let none = PickyReviewChangeMarks()

    static func compute(_ file: PickyReviewFileDiff?) -> PickyReviewChangeMarks {
        guard let file, !file.isBinary else { return .none }
        var result = PickyReviewChangeMarks()
        for hunk in file.hunks {
            var pendingRemovals = 0
            var addedRun: [Int] = []
            // A removal-only hunk names the line before the change as its start.
            let ranges = PickyUnifiedDiffParser.hunkRanges(in: hunk.header)
            var nextNewLine = ranges.newCount == 0 ? ranges.newStart + 1 : ranges.newStart

            func flush(at position: Int) {
                if let first = addedRun.first {
                    let mark: Mark = pendingRemovals > 0 ? .modified : .added
                    for number in addedRun { result.marks[number] = mark }
                    result.blockStarts.append(first)
                } else if pendingRemovals > 0 {
                    let line = max(position, 1)
                    result.removalsBefore[line, default: 0] += pendingRemovals
                    result.blockStarts.append(line)
                }
                pendingRemovals = 0
                addedRun = []
            }

            for line in hunk.lines {
                switch line.kind {
                case .context:
                    flush(at: line.newNumber)
                    nextNewLine = line.newNumber + 1
                case .addition:
                    addedRun.append(line.newNumber)
                    nextNewLine = line.newNumber + 1
                case .deletion:
                    pendingRemovals += 1
                }
            }
            flush(at: nextNewLine)
        }
        result.blockStarts = Array(Set(result.blockStarts)).sorted()
        return result
    }

    func nextBlock(after line: Int) -> Int? { blockStarts.first { $0 > line } }
    func previousBlock(before line: Int) -> Int? { blockStarts.last { $0 < line } }
}

// MARK: - Entry

/// Where the header button lands. Chip and branch-label clicks name their scope
/// explicitly and skip this.
nonisolated enum PickyReviewEntryPolicy {
    enum Destination: Equatable {
        case changes(PickyReviewScope)
        case files
    }

    /// Nil `uncommittedIsEmpty`/`branchIsEmpty` means that diff was not loaded.
    static func automaticDestination(
        isGitRepository: Bool,
        uncommittedIsEmpty: Bool?,
        supportsBranchScope: Bool,
        branchIsEmpty: Bool?
    ) -> Destination {
        guard isGitRepository else { return .files }
        if uncommittedIsEmpty == false { return .changes(.uncommitted) }
        if supportsBranchScope, branchIsEmpty == false { return .changes(.branch) }
        return .files
    }

    /// The scope a request may actually use. A branch request without a
    /// resolvable base falls back to uncommitted changes.
    static func effectiveScope(_ requested: PickyReviewScope, repository: PickyReviewRepository) -> PickyReviewScope {
        requested == .branch && !repository.supportsBranchScope ? .uncommitted : requested
    }
}

// MARK: - Delivery

nonisolated enum PickyReviewDeliveryPolicy {
    /// A review is sent as a follow-up, so a queued or running Pickle finishes
    /// its current response first; any other status starts on it right away.
    static func isRunning(_ status: PickySessionStatus?) -> Bool {
        status == .running || status == .queued
    }
}

// MARK: - Comments and the message sent to the Pickle

enum PickyReviewCommentPresentation {
    static func lineLabel(_ anchor: PickyReviewLineAnchor) -> String {
        let range = anchor.startLine == anchor.endLine
            ? L10n.t("hud.review.comment.line", Int64(anchor.endLine))
            : L10n.t("hud.review.comment.lines", Int64(anchor.startLine), Int64(anchor.endLine))
        return anchor.side == .old ? L10n.t("hud.review.comment.removedLines", range) : range
    }
}

enum PickyReviewPromptBuilder {
    /// The follow-up message for unsent comments plus the overall note, or nil
    /// when there is nothing to send.
    static func message(
        scopeDescription: String,
        comments: [PickyReviewComment],
        overallComment: String
    ) -> String? {
        let pending = comments.filter { !$0.isSent }
        let overall = overallComment.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !pending.isEmpty || !overall.isEmpty else { return nil }

        var lines: [String] = []
        lines.append(pending.isEmpty
            ? L10n.t("hud.review.prompt.overallIntro")
            : L10n.t("hud.review.prompt.commentsIntro", Int64(pending.count)))
        lines.append(L10n.t("hud.review.prompt.scope", scopeDescription))
        var order: [String] = []
        var byPath: [String: [PickyReviewComment]] = [:]
        for comment in pending {
            if byPath[comment.anchor.path] == nil { order.append(comment.anchor.path) }
            byPath[comment.anchor.path, default: []].append(comment)
        }
        for path in order {
            lines.append("")
            lines.append("## \(path)")
            for comment in byPath[path] ?? [] {
                lines.append("- \(PickyReviewCommentPresentation.lineLabel(comment.anchor)): \(comment.text)")
                for quoted in comment.excerpt.split(separator: "\n", omittingEmptySubsequences: false) {
                    lines.append("  > \(quoted)")
                }
            }
        }
        if !overall.isEmpty {
            lines.append("")
            lines.append(L10n.t("hud.review.prompt.overall", overall))
        }
        return lines.joined(separator: "\n")
    }

    /// What the bottom bar says will be sent.
    static func summary(pendingCount: Int, hasOverallComment: Bool) -> String {
        switch (pendingCount, hasOverallComment) {
        case (0, false): L10n.t("hud.review.send.summary.none")
        case (0, true): L10n.t("hud.review.send.summary.overallOnly")
        case (let count, false): L10n.t("hud.review.send.summary.comments", Int64(count))
        case (let count, true): L10n.t("hud.review.send.summary.commentsAndOverall", Int64(count))
        }
    }
}

// MARK: - Folder tree

/// A folder tree that compacts single-child folder chains (`agentd/src/domain`)
/// and aggregates per-folder counts, like a code host's file tree.
final class PickyReviewTreeNode {
    var id: String
    var name: String
    var children: [PickyReviewTreeNode] = []
    let path: String?
    var filePaths: [String] = []

    init(id: String, name: String, path: String? = nil) {
        self.id = id
        self.name = name
        self.path = path
    }

    var isFolder: Bool { path == nil }
}

struct PickyReviewTreeRow: Identifiable {
    let id: String
    let node: PickyReviewTreeNode
    let depth: Int
}

enum PickyReviewTreeBuilder {
    static func build(paths: [String]) -> [PickyReviewTreeNode] {
        let root = PickyReviewTreeNode(id: "dir:", name: "")
        var folders: [String: PickyReviewTreeNode] = [:]
        for path in paths {
            var node = root
            var prefix = ""
            let components = path.split(separator: "/").map(String.init)
            for component in components.dropLast() {
                prefix += (prefix.isEmpty ? "" : "/") + component
                if let existing = folders[prefix] {
                    node = existing
                } else {
                    let folder = PickyReviewTreeNode(id: "dir:" + prefix, name: component)
                    node.children.append(folder)
                    folders[prefix] = folder
                    node = folder
                }
            }
            node.children.append(PickyReviewTreeNode(id: "file:" + path, name: components.last ?? path, path: path))
        }
        finish(root, isRoot: true)
        return root.children
    }

    private static func finish(_ node: PickyReviewTreeNode, isRoot: Bool) {
        for child in node.children { finish(child, isRoot: false) }
        if !isRoot, node.isFolder {
            while node.children.count == 1, let only = node.children.first, only.isFolder {
                node.name += "/" + only.name
                node.id = only.id
                node.children = only.children
            }
        }
        node.children.sort { lhs, rhs in
            if lhs.isFolder != rhs.isFolder { return lhs.isFolder }
            return lhs.name.localizedStandardCompare(rhs.name) == .orderedAscending
        }
        node.filePaths = node.path.map { [$0] } ?? node.children.flatMap(\.filePaths)
    }

    static func flatten(_ nodes: [PickyReviewTreeNode], collapsed: Set<String>, depth: Int = 0) -> [PickyReviewTreeRow] {
        var rows: [PickyReviewTreeRow] = []
        for node in nodes {
            rows.append(PickyReviewTreeRow(id: node.id, node: node, depth: depth))
            if node.isFolder, !collapsed.contains(node.id) {
                rows += flatten(node.children, collapsed: collapsed, depth: depth + 1)
            }
        }
        return rows
    }

    /// Every folder id on the way to `path`, compacted or not.
    static func ancestorFolderIDs(of path: String) -> Set<String> {
        var ids = Set<String>()
        var prefix = ""
        for component in path.split(separator: "/").dropLast() {
            prefix += (prefix.isEmpty ? "" : "/") + component
            ids.insert("dir:" + prefix)
        }
        return ids
    }

    /// Folder ids whose subtree holds none of `paths`; used to start a large
    /// repository tree collapsed except where the changes are.
    static func foldersWithout(_ paths: Set<String>, in nodes: [PickyReviewTreeNode]) -> Set<String> {
        var result = Set<String>()
        func visit(_ node: PickyReviewTreeNode) {
            guard node.isFolder else { return }
            if !node.filePaths.contains(where: paths.contains) { result.insert(node.id) }
            node.children.forEach(visit)
        }
        nodes.forEach(visit)
        return result
    }
}
