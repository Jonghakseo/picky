//
//  PickyReviewContextExpansion.swift
//  Picky
//
//  Unchanged lines a diff leaves out between, above, and below its hunks, and
//  the ones the reviewer revealed. Revealed lines are read from the diff's new
//  side and join the hunks around them as unchanged lines, so every viewer
//  feature that works on hunk lines (comments, selection, find, colors) works
//  on them unchanged.
//

import Foundation

/// A run of unchanged lines the diff does not show, in new-side numbers.
nonisolated struct PickyReviewHiddenLines: Equatable, Sendable {
    /// First hidden line.
    let first: Int
    /// Last hidden line; nil while the file's length is not known (below the last hunk, before the file was read).
    let last: Int?
    /// The old side numbers the same lines `oldOffset` lower: old = new - offset.
    let oldOffset: Int

    var count: Int? { last.map { $0 - first + 1 } }
}

nonisolated enum PickyReviewExpandDirection: Equatable, Sendable {
    /// Lines right above the hunk below the gap.
    case up
    /// Lines right below the hunk above the gap.
    case down
    case all
}

/// Which expand buttons a gap offers.
nonisolated enum PickyReviewExpandButtons: Equatable, Sendable {
    case up
    case down
    case upAndDown
    case all
}

/// Where hidden lines are in one shown file.
nonisolated struct PickyReviewFileGaps: Equatable, Sendable {
    /// Hidden lines right above a shown hunk, by hunk index.
    var above: [Int: PickyReviewHiddenLines] = [:]
    /// Hidden lines after the last hunk.
    var below: PickyReviewHiddenLines?

    static let none = PickyReviewFileGaps()
}

nonisolated enum PickyReviewContextExpansion {
    /// Lines one click on ↑ or ↓ reveals; a gap this short is revealed whole.
    static let step = 20
    /// The context lines Git puts around a change. A last hunk that ends with
    /// fewer than this many unchanged lines ends at the end of the file.
    static let gitContextLines = 3

    /// Files whose new side has unchanged lines to show. An added file is all
    /// in the diff, a deleted one has no new side, and a file read only in part
    /// or not at all has no reliable line numbers past its hunks.
    static func canExpand(_ file: PickyReviewFileDiff) -> Bool {
        !file.isBinary && !file.isTruncated && !file.isUnreadable && !file.hunks.isEmpty
            && file.status != .added && file.status != .deleted
    }

    /// Whether `newLines` is the version the diff's new side was read from:
    /// every line the hunks show on the new side is there, at its number.
    static func matches(_ file: PickyReviewFileDiff, newLines: [String]) -> Bool {
        for hunk in file.hunks {
            for line in hunk.lines where line.kind != .deletion {
                guard line.newNumber >= 1, line.newNumber <= newLines.count, newLines[line.newNumber - 1] == line.text else { return false }
            }
        }
        return true
    }

    /// The buttons for a gap: one for a short gap, only ↑ at the top of the
    /// file and only ↓ at its end, both between two hunks.
    static func buttons(for hidden: PickyReviewHiddenLines, isBelowLastHunk: Bool) -> PickyReviewExpandButtons {
        if let count = hidden.count, count <= step { return .all }
        if isBelowLastHunk { return .down }
        if hidden.first == 1 { return .up }
        return .upAndDown
    }

    /// The new-side lines a click reveals. `lineCount` bounds a gap whose end was not known.
    static func linesToReveal(_ hidden: PickyReviewHiddenLines, direction: PickyReviewExpandDirection, lineCount: Int) -> ClosedRange<Int>? {
        let last = min(hidden.last ?? lineCount, lineCount)
        guard hidden.first <= last else { return nil }
        switch direction {
        case .all: return hidden.first...last
        case .down: return hidden.first...min(last, hidden.first + step - 1)
        case .up: return max(hidden.first, last - step + 1)...last
        }
    }

    /// The file as the viewer shows it, with `revealed` new-side lines joined
    /// to their hunks, and the gaps still hidden. Without `newLines` nothing
    /// can be revealed; the gaps come from the hunk headers alone.
    static func apply(_ file: PickyReviewFileDiff, newLines: [String]?, revealed: IndexSet) -> (file: PickyReviewFileDiff, gaps: PickyReviewFileGaps) {
        guard canExpand(file) else { return (file, .none) }
        let source = newLines.flatMap { matches(file, newLines: $0) ? $0 : nil }
        let shown = source == nil ? IndexSet() : revealed

        struct Bounds {
            let newFirst: Int
            let newLast: Int
            let oldFirst: Int
            let oldLast: Int
        }
        // A side without lines names the line before the change as its start.
        let bounds = file.hunks.map { hunk -> Bounds in
            let r = hunk.ranges
            return Bounds(
                newFirst: r.newCount == 0 ? r.newStart + 1 : r.newStart,
                newLast: r.newCount == 0 ? r.newStart : r.newStart + r.newCount - 1,
                oldFirst: r.oldCount == 0 ? r.oldStart + 1 : r.oldStart,
                oldLast: r.oldCount == 0 ? r.oldStart : r.oldStart + r.oldCount - 1
            )
        }

        var hunks: [PickyReviewHunk] = []
        var gaps = PickyReviewFileGaps()
        var current: [PickyReviewDiffLine] = []
        var currentSection: String?
        var currentIsOriginal: PickyReviewHunk?
        var pendingHidden: PickyReviewHiddenLines?
        var rebuilt = false

        func close() {
            guard !current.isEmpty else { return }
            if let original = currentIsOriginal {
                hunks.append(original)
            } else {
                rebuilt = true
                hunks.append(PickyReviewHunk(header: header(for: current, section: currentSection), lines: current))
            }
            current = []
            currentSection = nil
            currentIsOriginal = nil
        }
        func startIfNeeded() {
            guard current.isEmpty else { return }
            if let pendingHidden { gaps.above[hunks.count] = pendingHidden }
            pendingHidden = nil
        }
        /// Walks a gap: revealed lines join the open hunk, each hidden run closes it.
        func walkGap(first: Int, last: Int?, oldOffset: Int) {
            guard last.map({ first <= $0 }) ?? true else { return }
            var number = first
            let end = last ?? source.map(\.count) ?? first - 1
            var runStart: Int?
            while number <= end {
                if shown.contains(number), let source, number <= source.count {
                    if let start = runStart {
                        close()
                        pendingHidden = PickyReviewHiddenLines(first: start, last: number - 1, oldOffset: oldOffset)
                        runStart = nil
                    }
                    startIfNeeded()
                    currentIsOriginal = nil
                    current.append(PickyReviewDiffLine(kind: .context, oldNumber: number - oldOffset, newNumber: number, text: source[number - 1]))
                } else if runStart == nil {
                    runStart = number
                }
                number += 1
            }
            if let start = runStart {
                close()
                pendingHidden = PickyReviewHiddenLines(first: start, last: end, oldOffset: oldOffset)
            } else if last == nil, source == nil {
                // The end of the file is not known yet.
                close()
                pendingHidden = PickyReviewHiddenLines(first: first, last: nil, oldOffset: oldOffset)
            }
        }

        for (index, hunk) in file.hunks.enumerated() {
            let bound = bounds[index]
            let gapFirst = index == 0 ? 1 : bounds[index - 1].newLast + 1
            walkGap(first: gapFirst, last: bound.newFirst - 1, oldOffset: bound.newFirst - bound.oldFirst)
            let continues = !current.isEmpty
            startIfNeeded()
            if currentSection == nil { currentSection = section(of: hunk.header) }
            // A hunk shown as Git sent it keeps its header and identity (syntax colors are cached by it).
            currentIsOriginal = continues ? nil : hunk
            current.append(contentsOf: hunk.lines)
            if continues { currentIsOriginal = nil }
            // The next gap decides whether this hunk ends here; a revealed line keeps it open.
            if index < file.hunks.count - 1, bounds[index + 1].newFirst - bound.newLast - 1 > 0,
               !shown.contains(bound.newLast + 1) {
                close()
            }
        }

        // Below the last hunk.
        let lastBound = bounds[bounds.count - 1]
        let trailingContext = file.hunks[file.hunks.count - 1].lines.reversed().prefix { $0.kind == .context }.count
        let offset = lastBound.newLast - lastBound.oldLast
        if let source {
            if source.count > lastBound.newLast {
                walkGap(first: lastBound.newLast + 1, last: source.count, oldOffset: offset)
            }
        } else if trailingContext >= gitContextLines {
            walkGap(first: lastBound.newLast + 1, last: nil, oldOffset: offset)
        }
        close()
        if let pendingHidden { gaps.below = pendingHidden }
        // Nothing revealed: the file as Git sent it.
        // Read through a function: the per-file Debug compile otherwise claims `rebuilt` is always false here
        // and reports the rest as never executed, although `close()` sets it.
        func anyHunkWasRebuilt() -> Bool { rebuilt }
        guard anyHunkWasRebuilt() else { return (file, gaps) }

        let shownFile = PickyReviewFileDiff(
            path: file.path,
            previousPath: file.previousPath,
            status: file.status,
            isBinary: file.isBinary,
            isTruncated: file.isTruncated,
            isUnreadable: file.isUnreadable,
            oldMode: file.oldMode,
            newMode: file.newMode,
            hunks: hunks
        )
        return (shownFile, gaps)
    }

    /// The text after a hunk header's ranges, such as the enclosing function.
    static func section(of header: String) -> String {
        guard header.hasPrefix("@@"), let close = header.range(of: "@@", range: header.index(header.startIndex, offsetBy: 2)..<header.endIndex) else { return "" }
        return header[close.upperBound...].trimmingCharacters(in: .whitespaces)
    }

    private static func header(for lines: [PickyReviewDiffLine], section: String?) -> String {
        let old = lines.filter { $0.kind != .addition }.map(\.oldNumber)
        let new = lines.filter { $0.kind != .deletion }.map(\.newNumber)
        let oldStart = old.min() ?? 0
        let newStart = new.min() ?? 0
        let ranges = "@@ -\(oldStart),\(old.count) +\(newStart),\(new.count) @@"
        guard let section, !section.isEmpty else { return ranges }
        return "\(ranges) \(section)"
    }
}
