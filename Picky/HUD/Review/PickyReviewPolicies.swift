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
        hasher.combine(file.previousPath)
        hasher.combine(file.isBinary)
        hasher.combine(file.isTruncated)
        hasher.combine(file.isUnreadable)
        hasher.combine(file.oldMode)
        hasher.combine(file.newMode)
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

/// One side-by-side row: line indexes in the hunk for each side. Nil leaves
/// that side empty; an unchanged line uses the same index on both sides.
nonisolated struct PickyReviewSplitRef: Hashable, Sendable {
    let file: Int
    let hunk: Int
    let left: Int?
    let right: Int?
}

nonisolated enum PickyReviewDiffRow: Equatable, Sendable {
    case fileHeader(file: Int)
    /// Why a file shows no lines: collapsed (large/generated), binary, unreadable, or empty.
    case notice(file: Int)
    /// After the last hunk of a file that was only read in part.
    case truncatedNotice(file: Int)
    case hunkHeader(file: Int, hunk: Int)
    /// Unchanged lines hidden after a file's last hunk.
    case hiddenBelow(file: Int)
    /// A Markdown file rendered instead of its lines.
    case markdownPreview(file: Int)
    case line(PickyReviewLineRef)
    case splitLine(PickyReviewSplitRef)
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
        numbering: PickyReviewNumbering,
        layout: PickyReviewDiffLayout = .unified,
        collapsedPaths: Set<String>,
        comments: [PickyReviewComment],
        draft: PickyReviewDraft?,
        hiddenBelow: Set<Int> = [],
        previewFiles: Set<Int> = []
    ) -> Output {
        let commentsByAnchor = PickyReviewCommentIndex(comments: comments, editingCommentID: draft?.editingCommentID, numbering: numbering)
        let changesDraft = draft?.origin == .changes ? draft : nil
        var rows: [PickyReviewDiffRow] = []
        rows.reserveCapacity(files.reduce(0) { $0 + (collapsedPaths.contains($1.path) ? 4 : $1.lineCount + $1.hunks.count + 2) })
        var headers: [Int: Int] = [:]
        var widest = 80

        for (fileIndex, file) in files.enumerated() {
            headers[fileIndex] = rows.count
            rows.append(.fileHeader(file: fileIndex))
            // Binary files and entries without lines (a mode change, a rename, an empty file) say why instead.
            if file.isBinary || file.hunks.isEmpty {
                rows.append(.notice(file: fileIndex))
                rows.append(.fileGap(file: fileIndex))
                continue
            }
            if collapsedPaths.contains(file.path) {
                if PickyReviewCollapsePolicy.startsCollapsed(file) { rows.append(.notice(file: fileIndex)) }
                // Collapsing hides the lines, not the fact that they are only the first part of the file.
                if file.isTruncated { rows.append(.truncatedNotice(file: fileIndex)) }
                rows.append(.fileGap(file: fileIndex))
                continue
            }
            if previewFiles.contains(fileIndex) {
                rows.append(.markdownPreview(file: fileIndex))
                rows.append(.fileGap(file: fileIndex))
                continue
            }
            // Comments and the editor follow the last line they cover, on the
            // side they belong to. An unchanged line exists on both sides.
            func attach(side: PickyReviewLineSide, number: Int) {
                for commentIndex in commentsByAnchor.comments(endingAt: .init(path: file.path, side: side, line: number)) {
                    rows.append(.comment(index: commentIndex))
                }
                if let changesDraft, changesDraft.anchor.side == side, changesDraft.anchor.endLine == number,
                   changesDraft.anchor.covers(path: file.path, side: side, line: number, numbering: numbering) {
                    rows.append(.draft)
                }
            }
            for (hunkIndex, hunk) in file.hunks.enumerated() {
                rows.append(.hunkHeader(file: fileIndex, hunk: hunkIndex))
                switch layout {
                case .unified:
                    for (lineIndex, line) in hunk.lines.enumerated() {
                        widest = max(widest, min(line.text.utf16.count, maxDrawnCharacters))
                        rows.append(.line(PickyReviewLineRef(file: fileIndex, hunk: hunkIndex, line: lineIndex)))
                        if line.kind != .addition { attach(side: .old, number: line.oldNumber) }
                        if line.kind != .deletion { attach(side: .new, number: line.newNumber) }
                    }
                case .split:
                    for pair in PickyReviewLinePairing.splitRows(hunk) {
                        rows.append(.splitLine(PickyReviewSplitRef(file: fileIndex, hunk: hunkIndex, left: pair.left, right: pair.right)))
                        if let left = pair.left {
                            widest = max(widest, min(hunk.lines[left].text.utf16.count, maxDrawnCharacters))
                            attach(side: .old, number: hunk.lines[left].oldNumber)
                        }
                        if let right = pair.right {
                            widest = max(widest, min(hunk.lines[right].text.utf16.count, maxDrawnCharacters))
                            attach(side: .new, number: hunk.lines[right].newNumber)
                        }
                    }
                }
            }
            if hiddenBelow.contains(fileIndex) { rows.append(.hiddenBelow(file: fileIndex)) }
            if file.isTruncated { rows.append(.truncatedNotice(file: fileIndex)) }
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

    /// Only comments numbered in the versions on screen are indexed.
    init(comments: [PickyReviewComment], editingCommentID: UUID? = nil, numbering: PickyReviewNumbering) {
        for (index, comment) in comments.enumerated() where comment.id != editingCommentID {
            guard comment.anchor.isVisible(in: numbering) else { continue }
            let key = Key(path: comment.anchor.path, side: comment.anchor.side, line: comment.anchor.endLine)
            byKey[key, default: []].append(index)
        }
    }

    func comments(endingAt key: Key) -> [Int] {
        byKey[key] ?? []
    }
}

// MARK: - Side by side

nonisolated enum PickyReviewLinePairing {
    struct Pair: Equatable {
        let left: Int?
        let right: Int?
    }

    /// Side-by-side rows for a hunk. Unchanged lines show on both sides; in a
    /// change block, removed and added lines pair up in order and the shorter
    /// side gets empty rows.
    static func splitRows(_ hunk: PickyReviewHunk) -> [Pair] {
        var rows: [Pair] = []
        rows.reserveCapacity(hunk.lines.count)
        var removed: [Int] = []
        var added: [Int] = []
        func flush() {
            for offset in 0..<max(removed.count, added.count) {
                rows.append(Pair(
                    left: offset < removed.count ? removed[offset] : nil,
                    right: offset < added.count ? added[offset] : nil
                ))
            }
            removed.removeAll(keepingCapacity: true)
            added.removeAll(keepingCapacity: true)
        }
        for (index, line) in hunk.lines.enumerated() {
            switch line.kind {
            case .deletion: removed.append(index)
            case .addition: added.append(index)
            case .context:
                flush()
                rows.append(Pair(left: index, right: index))
            }
        }
        flush()
        return rows
    }

    /// Removed line ↔ added line partners in both directions: the lines the
    /// side-by-side layout shows next to each other.
    static func partners(_ hunk: PickyReviewHunk) -> [Int: Int] {
        var result: [Int: Int] = [:]
        for pair in splitRows(hunk) {
            guard let left = pair.left, let right = pair.right, left != right else { continue }
            result[left] = right
            result[right] = left
        }
        return result
    }
}

/// The words that changed between a removed line and the added line paired
/// with it, so a one-word edit reads as one word instead of two whole lines.
nonisolated enum PickyReviewInlineDiff {
    struct Changes: Equatable {
        let old: [NSRange]
        let new: [NSRange]
    }

    static let maximumLength = 1_000
    /// Below this share of unchanged text the lines are rewrites, and
    /// emphasizing almost every word would only add noise.
    static let minimumSimilarity = 0.4

    static func changes(old: String, new: String) -> Changes? {
        let oldLength = (old as NSString).length
        let newLength = (new as NSString).length
        guard oldLength + newLength > 0, oldLength <= maximumLength, newLength <= maximumLength else { return nil }
        let oldTokens = tokens(old)
        let newTokens = tokens(new)
        var removed = IndexSet()
        var inserted = IndexSet()
        for change in newTokens.map(\.text).difference(from: oldTokens.map(\.text)) {
            switch change {
            case .remove(let offset, _, _): removed.insert(offset)
            case .insert(let offset, _, _): inserted.insert(offset)
            }
        }
        let removedLength = removed.reduce(0) { $0 + oldTokens[$1].range.length }
        let unchanged = oldLength - removedLength
        guard Double(2 * unchanged) / Double(oldLength + newLength) >= minimumSimilarity else { return nil }
        return Changes(old: ranges(removed, in: oldTokens), new: ranges(inserted, in: newTokens))
    }

    struct Token: Equatable {
        let text: Substring
        let range: NSRange

        var isSpace: Bool { text.allSatisfy(\.isWhitespace) }
    }

    /// Words, runs of spaces, and single symbols, with UTF-16 ranges.
    static func tokens(_ text: String) -> [Token] {
        enum Kind { case word, space, symbol }
        func kind(_ character: Character) -> Kind {
            if character.isLetter || character.isNumber || character == "_" { return .word }
            return character.isWhitespace ? .space : .symbol
        }
        var tokens: [Token] = []
        var index = text.startIndex
        var offset = 0
        while index < text.endIndex {
            let start = index
            let current = kind(text[index])
            var length = text[index].utf16.count
            index = text.index(after: index)
            if current != .symbol {
                while index < text.endIndex, kind(text[index]) == current {
                    length += text[index].utf16.count
                    index = text.index(after: index)
                }
            }
            tokens.append(Token(text: text[start..<index], range: NSRange(location: offset, length: length)))
            offset += length
        }
        return tokens
    }

    /// Changed tokens as ranges. Runs separated only by unchanged spaces join
    /// (`{ css }` reads as one change), and each run drops spaces at its ends
    /// unless it is nothing but spaces (an indentation change).
    private static func ranges(_ indexes: IndexSet, in tokens: [Token]) -> [NSRange] {
        var runs: [ClosedRange<Int>] = []
        for run in indexes.rangeView {
            let current = run.lowerBound...(run.upperBound - 1)
            if let last = runs.last, (last.upperBound + 1..<current.lowerBound).allSatisfy({ tokens[$0].isSpace }) {
                runs[runs.count - 1] = last.lowerBound...current.upperBound
            } else {
                runs.append(current)
            }
        }
        return runs.map { run in
            var lower = run.lowerBound
            var upper = run.upperBound
            while lower < upper, tokens[lower].isSpace { lower += 1 }
            while upper > lower, tokens[upper].isSpace { upper -= 1 }
            let first = tokens[lower].range
            let last = tokens[upper].range
            return NSRange(location: first.location, length: NSMaxRange(last) - first.location)
        }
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
    /// `numbering` is the version the viewer shows (the working tree or a
    /// commit), and with it which comments number these lines.
    static func build(
        path: String,
        lineCount: Int,
        numbering: PickyReviewNumbering,
        comments: [PickyReviewComment],
        draft: PickyReviewDraft?
    ) -> [PickyReviewFileRow] {
        let index = PickyReviewCommentIndex(comments: comments, editingCommentID: draft?.editingCommentID, numbering: numbering)
        let filesDraft = draft?.origin == .files && draft?.anchor.path == path && draft?.anchor.isVisible(in: numbering) == true ? draft : nil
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
            let ranges = hunk.ranges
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
    /// resolvable base falls back to uncommitted changes; commits need Git.
    static func effectiveScope(_ requested: PickyReviewScope, repository: PickyReviewRepository) -> PickyReviewScope {
        switch requested {
        case .branch where !repository.supportsBranchScope: .uncommitted
        case .commit where !repository.isGitRepository, .range where !repository.isGitRepository: .uncommitted
        default: requested
        }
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

/// What the Changes viewer says about a file whose lines are cut off.
enum PickyReviewTruncatedNotice {
    static func message() -> String {
        L10n.t("hud.review.file.truncated", ByteCountFormatter.string(fromByteCount: Int64(PickyReviewLimits.maxUntrackedFileBytes), countStyle: .file))
    }
}

/// What a text file entry without lines says instead.
enum PickyReviewNoLinesNotice {
    static func message(for file: PickyReviewFileDiff) -> String {
        // Nothing was read, so "empty" would be a claim the app cannot back.
        if file.isUnreadable { return L10n.t("hud.review.file.unreadable") }
        if let oldMode = file.oldMode, let newMode = file.newMode, oldMode != newMode {
            return L10n.t("hud.review.notice.modeChanged", oldMode, newMode)
        }
        if file.status == .renamed { return L10n.t("hud.review.notice.renamedOnly") }
        return L10n.t("hud.review.notice.emptyFile")
    }
}

enum PickyReviewCommentPresentation {
    static func lineLabel(_ anchor: PickyReviewLineAnchor) -> String {
        let range = anchor.startLine == anchor.endLine
            ? L10n.t("hud.review.comment.line", Int64(anchor.endLine))
            : L10n.t("hud.review.comment.lines", Int64(anchor.startLine), Int64(anchor.endLine))
        return anchor.side == .old ? L10n.t("hud.review.comment.removedLines", range) : range
    }

    /// The line range for lists outside the viewers, with the commit its
    /// numbers count in unless that is the working tree.
    static func versionedLineLabel(_ anchor: PickyReviewLineAnchor, shortHash: (String) -> String) -> String {
        guard let hash = anchor.commitHash else { return lineLabel(anchor) }
        return L10n.t("hud.review.comment.linesAtCommit", lineLabel(anchor), shortHash(hash))
    }
}

enum PickyReviewPromptBuilder {
    /// The follow-up message for unsent comments plus the overall note, or nil
    /// when there is nothing to send.
    /// `scope` is the view the reviewer sends from. Each file heading names
    /// the version its line numbers count in: a commit (also for removed
    /// lines, which count in the commit they were removed from) or, whenever
    /// a reader could assume another version, the current working tree.
    static func message(
        scopeDescription: String,
        scope: PickyReviewScope = .uncommitted,
        comments: [PickyReviewComment],
        overallComment: String,
        shortHash: (String) -> String = { String($0.prefix(7)) }
    ) -> String? {
        let pending = comments.filter { !$0.isSent }
        let overall = overallComment.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !pending.isEmpty || !overall.isEmpty else { return nil }

        var lines: [String] = []
        lines.append(pending.isEmpty
            ? L10n.t("hud.review.prompt.overallIntro")
            : L10n.t("hud.review.prompt.commentsIntro", Int64(pending.count)))
        lines.append(L10n.t("hud.review.prompt.scope", scopeDescription))
        struct Group: Hashable {
            let path: String
            let revision: PickyReviewRevision
        }
        var order: [Group] = []
        var byGroup: [Group: [PickyReviewComment]] = [:]
        for comment in pending {
            // A removed line of a renamed file is numbered in the file as it was named then.
            let group = Group(path: comment.anchor.revisionPath, revision: comment.anchor.revision)
            if byGroup[group] == nil { order.append(group) }
            byGroup[group, default: []].append(comment)
        }
        let namesWorkingTree = scope.revision != .workingTree || order.contains { $0.revision != .workingTree }
        for group in order {
            lines.append("")
            switch group.revision {
            case .commit(let hash):
                lines.append("## \(group.path) (\(L10n.t("hud.review.prompt.atCommit", shortHash(hash))))")
            case .workingTree where namesWorkingTree:
                lines.append("## \(group.path) (\(L10n.t("hud.review.prompt.workingTree")))")
            case .workingTree:
                lines.append("## \(group.path)")
            }
            for comment in byGroup[group] ?? [] {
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
nonisolated final class PickyReviewTreeNode {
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

nonisolated struct PickyReviewTreeRow: Identifiable {
    let id: String
    let node: PickyReviewTreeNode
    let depth: Int
}

nonisolated enum PickyReviewTreeBuilder {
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
