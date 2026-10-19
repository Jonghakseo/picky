//
//  PickyReviewTimeline.swift
//  Picky
//
//  The sidebar's commit timeline as values: which rows it shows for a branch,
//  which rows a scope covers, and which scope a run of rows asks for. The
//  timeline replaces the old Uncommitted / Whole Branch / By Commit switch:
//  every one of those is a run of rows here.
//

import Foundation

nonisolated struct PickyReviewTimelineNode: Identifiable, Equatable, Sendable {
    enum Kind: Equatable, Sendable {
        /// The working tree's uncommitted changes; nil summary while it loads.
        case workingTree(PickyReviewWorkingTreeSummary?)
        case commit(PickyReviewCommit)
    }

    let kind: Kind

    static let workingTreeID = "working-tree"

    var id: String {
        switch kind {
        case .workingTree: Self.workingTreeID
        case .commit(let commit): commit.hash
        }
    }

    var commit: PickyReviewCommit? {
        if case .commit(let commit) = kind { return commit }
        return nil
    }

    var isWorkingTree: Bool { commit == nil }
}

nonisolated struct PickyReviewTimeline: Equatable, Sendable {
    /// Selectable rows, newest first.
    let nodes: [PickyReviewTimelineNode]
    /// Set when `nodes` are exactly the commits new since the base, so the
    /// list ends with "branched from …".
    let baseRef: String?
    /// The commit list hit its cap before reaching the base, so older commits
    /// are not listed and the list cannot claim to be the whole branch.
    var isTruncated = false

    static let empty = PickyReviewTimeline(nodes: [], baseRef: nil)

    var showsWholeBranch: Bool { baseRef != nil }

    func index(of id: String) -> Int? { nodes.firstIndex { $0.id == id } }
}

nonisolated enum PickyReviewTimelinePolicy {
    /// The rows for a branch. With a base, only the commits new on the branch
    /// are listed; without one, or on a branch that has nothing new, the
    /// recent history is.
    static func timeline(
        commits: [PickyReviewCommit],
        includesWorkingTree: Bool,
        workingTree: PickyReviewWorkingTreeSummary?,
        baseRef: String?
    ) -> PickyReviewTimeline {
        let newCommits = commits.filter { !$0.isInBase }
        // A list that filled up without ever reaching a commit the base has is cut off.
        let isTruncated = commits.count >= PickyReviewGitService.maxListedCommits && !commits.contains(where: \.isInBase)
        let showsBase = baseRef != nil && !newCommits.isEmpty && !isTruncated
        let listed = showsBase ? newCommits : commits
        var nodes: [PickyReviewTimelineNode] = []
        if includesWorkingTree { nodes.append(PickyReviewTimelineNode(kind: .workingTree(workingTree))) }
        nodes += listed.map { PickyReviewTimelineNode(kind: .commit($0)) }
        return PickyReviewTimeline(nodes: nodes, baseRef: showsBase ? baseRef : nil, isTruncated: isTruncated)
    }

    /// The rows `scope` covers, or nil when they are not all in `timeline`.
    static func selection(for scope: PickyReviewScope, in timeline: PickyReviewTimeline) -> ClosedRange<Int>? {
        let workingTree = timeline.index(of: PickyReviewTimelineNode.workingTreeID)
        switch scope {
        case .uncommitted:
            return workingTree.map { $0...$0 }
        case .branch:
            guard let workingTree else { return nil }
            // A cut-off list cannot show the branch's start, but the whole-branch diff still
            // covers every listed row, so the highlight spans them all.
            return timeline.showsWholeBranch || timeline.isTruncated ? workingTree...(timeline.nodes.count - 1) : workingTree...workingTree
        case .commit(let hash):
            return timeline.index(of: hash).map { $0...$0 }
        case .range(let from, let to):
            guard let bottom = timeline.index(of: from),
                  let top = to.map({ timeline.index(of: $0) }) ?? workingTree,
                  top <= bottom else { return nil }
            return top...bottom
        }
    }

    /// The scope a run of rows asks for. Whole runs map back to the chip's
    /// scopes, so the totals match the HUD.
    static func scope(for rows: ClosedRange<Int>, in timeline: PickyReviewTimeline) -> PickyReviewScope? {
        guard timeline.nodes.indices.contains(rows.lowerBound), timeline.nodes.indices.contains(rows.upperBound) else { return nil }
        let top = timeline.nodes[rows.lowerBound]
        let bottom = timeline.nodes[rows.upperBound]
        switch (top.commit, bottom.commit) {
        case (nil, nil):
            return .uncommitted
        case (nil, let oldest?):
            // Deliberately asymmetric with `selection(for:)`: a run over every visible row of a
            // truncated list is a range from its oldest listed commit, not the whole branch.
            if timeline.showsWholeBranch, rows.upperBound == timeline.nodes.count - 1 { return .branch }
            return .range(from: oldest.hash, to: nil)
        case (let newest?, let oldest?):
            return newest.hash == oldest.hash ? .commit(newest.hash) : .range(from: oldest.hash, to: newest.hash)
        case (_?, nil):
            return nil
        }
    }

    /// What a branch opens on: the whole branch when it has new commits,
    /// otherwise its newest row.
    static func defaultRows(in timeline: PickyReviewTimeline) -> ClosedRange<Int>? {
        guard !timeline.nodes.isEmpty else { return nil }
        return timeline.showsWholeBranch ? 0...(timeline.nodes.count - 1) : 0...0
    }

    /// The selection after an arrow key. Without Shift the selection becomes
    /// one row next to it; with Shift the end opposite `anchor` moves.
    static func moved(_ rows: ClosedRange<Int>, anchor: Int?, by delta: Int, extending: Bool, count: Int) -> (rows: ClosedRange<Int>, anchor: Int) {
        guard count > 0 else { return (rows, rows.lowerBound) }
        func clamp(_ value: Int) -> Int { min(max(value, 0), count - 1) }
        guard extending else {
            let next = clamp((delta < 0 ? rows.lowerBound : rows.upperBound) + delta)
            return (next...next, next)
        }
        let fixed = anchor.flatMap { $0 == rows.lowerBound || $0 == rows.upperBound ? $0 : nil }
            ?? (delta < 0 ? rows.upperBound : rows.lowerBound)
        let moving = fixed == rows.lowerBound ? rows.upperBound : rows.lowerBound
        let next = clamp(moving + delta)
        return (min(fixed, next)...max(fixed, next), fixed)
    }

    /// What the drag label and VoiceOver say about a run of rows.
    static func summary(of rows: ClosedRange<Int>, in timeline: PickyReviewTimeline) -> String {
        let nodes = rows.compactMap { timeline.nodes.indices.contains($0) ? timeline.nodes[$0] : nil }
        let commits = Int64(nodes.filter { !$0.isWorkingTree }.count)
        let includesWorkingTree = nodes.contains(where: \.isWorkingTree)
        switch (commits, includesWorkingTree) {
        case (0, _): return L10n.t("hud.review.timeline.workingTree")
        case (_, true): return L10n.t("hud.review.timeline.commitsAndWorkingTree", commits)
        case (_, false): return L10n.t("hud.review.timeline.commitCount", commits)
        }
    }
}

// MARK: - Branch picker

/// What the branch picker lists. Dozens of local branches stay out of the
/// way: without a query it shows this Pickle's branch, branches other
/// Pickles have checked out, pinned ones and the base, and a few recent ones.
nonisolated enum PickyReviewBranchPickerPolicy {
    static let recentLimit = 5
    static let searchLimit = 50

    enum Section: Equatable {
        case thisPickle
        case otherPickles
        case pinned
        case recent
        case results(total: Int)
    }

    enum Detail: Equatable {
        case none
        case thisPickle
        case pickle(String)
        case base
        case date(Date)
    }

    struct Row: Identifiable, Equatable {
        let branch: PickyReviewBranch
        let detail: Detail
        let isPinned: Bool

        var id: String { branch.name }
    }

    struct Content: Equatable {
        var sections: [(Section, [Row])]
        /// Branches left out of the sections; reached by searching.
        var hiddenCount: Int

        var rows: [Row] { sections.flatMap(\.1) }

        static func == (lhs: Content, rhs: Content) -> Bool {
            lhs.hiddenCount == rhs.hiddenCount && lhs.sections.map(\.0) == rhs.sections.map(\.0) && lhs.sections.map(\.1) == rhs.sections.map(\.1)
        }
    }

    /// `origin/main` names the local `main`.
    static func localBaseName(baseRef: String?) -> String? {
        guard let baseRef, let slash = baseRef.firstIndex(of: "/") else { return baseRef }
        let name = String(baseRef[baseRef.index(after: slash)...])
        return name.isEmpty ? nil : name
    }

    private static func standardizedFolders(_ pickles: [PickyReviewPickleFolder]) -> [PickyReviewPickleFolder] {
        pickles.map { PickyReviewPickleFolder(title: $0.title, cwd: standardized($0.cwd)) }
    }

    /// `pickles` already have standardized folders, so a list of branches normalizes them once.
    private static func worktreeTitle(for branch: PickyReviewBranch, inStandardized pickles: [PickyReviewPickleFolder]) -> String? {
        guard let worktree = branch.worktreePath.map(standardized) else { return nil }
        return pickles.first { $0.cwd == worktree || $0.cwd.hasPrefix(worktree + "/") }?.title
    }

    private static func standardized(_ path: String) -> String {
        let standardized = URL(fileURLWithPath: path).standardizedFileURL.path
        return standardized.count > 1 && standardized.hasSuffix("/") ? String(standardized.dropLast()) : standardized
    }

    static func content(
        branches: [PickyReviewBranch],
        currentBranch: String?,
        baseRef: String?,
        pinned: [String],
        otherPickles: [PickyReviewPickleFolder],
        query: String
    ) -> Content {
        let baseName = localBaseName(baseRef: baseRef)
        let pinnedSet = Set(pinned)
        let folders = standardizedFolders(otherPickles)
        func row(_ branch: PickyReviewBranch, detail: Detail? = nil) -> Row {
            Row(branch: branch, detail: detail ?? Self.detail(branch, currentBranch: currentBranch, baseName: baseName, pickles: folders), isPinned: pinnedSet.contains(branch.name))
        }

        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty {
            let matches = branches.filter { $0.name.localizedCaseInsensitiveContains(trimmed) }
            let shown = matches.prefix(searchLimit).map { branch -> Row in
                // In results a Pickle's branch says only whose it is; the title is in the full list.
                switch Self.detail(branch, currentBranch: currentBranch, baseName: baseName, pickles: folders) {
                case .pickle: row(branch, detail: .pickle(""))
                default: row(branch)
                }
            }
            return Content(sections: [(.results(total: matches.count), Array(shown))], hiddenCount: 0)
        }

        var used = Set<String>()
        var sections: [(Section, [Row])] = []
        func take(_ section: Section, _ candidates: [PickyReviewBranch], detail: ((PickyReviewBranch) -> Detail)? = nil) {
            let rows = candidates.filter { used.insert($0.name).inserted }.map { row($0, detail: detail?($0)) }
            if !rows.isEmpty { sections.append((section, rows)) }
        }
        // A detached HEAD is named by a short hash that is no local branch; it is still where this Pickle is.
        var thisPickle = branches.filter { $0.name == currentBranch }
        if thisPickle.isEmpty, let currentBranch {
            thisPickle = [PickyReviewBranch(name: currentBranch, tipCommit: "", committerDate: .distantPast)]
        }
        take(.thisPickle, thisPickle, detail: { _ in .none })
        take(.otherPickles, branches.filter { worktreeTitle(for: $0, inStandardized: folders) != nil })
        let pinnedBranches = pinned.compactMap { name in branches.first { $0.name == name } }
        let base = branches.filter { $0.name == baseName && !pinnedSet.contains($0.name) }
        take(.pinned, pinnedBranches + base)
        take(.recent, Array(branches.filter { !used.contains($0.name) }.prefix(recentLimit)))
        return Content(sections: sections, hiddenCount: branches.filter { !used.contains($0.name) }.count)
    }

    private static func detail(_ branch: PickyReviewBranch, currentBranch: String?, baseName: String?, pickles: [PickyReviewPickleFolder]) -> Detail {
        if branch.name == currentBranch { return .thisPickle }
        if let title = worktreeTitle(for: branch, inStandardized: pickles) { return .pickle(title) }
        if branch.name == baseName { return .base }
        return .date(branch.committerDate)
    }
}
