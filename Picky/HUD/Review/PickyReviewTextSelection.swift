//
//  PickyReviewTextSelection.swift
//  Picky
//
//  Text selection in the review viewers. Their rows are drawn, not text views,
//  so the line table keeps the selection itself: two caret positions in lines
//  that keep their identity while the content does. Each line cell draws its
//  part, and Copy joins the selected parts as plain text.
//

import AppKit

/// A line of code independent of the row that shows it, so a selection or a
/// find match survives rows being rebuilt (a comment added, a file collapsed).
nonisolated enum PickyReviewTextLineKey: Hashable, Sendable {
    /// A diff line. `side` is the half in the side-by-side layout, nil in one column.
    case diff(file: Int, hunk: Int, line: Int, side: PickyReviewLineSide?)
    /// A line of the open file, one-based.
    case file(line: Int)
}

/// A line the reviewer can select text in, as its row draws it.
struct PickyReviewSelectableLine {
    let key: PickyReviewTextLineKey
    let text: String
    /// Where the first character is drawn, in row coordinates.
    let textX: CGFloat
    /// Where this line's code area starts, in row coordinates. Left of it is
    /// the gutter: line numbers and the comment button.
    let codeMinX: CGFloat
    /// Where this line's code area ends, in row coordinates.
    let codeMaxX: CGFloat
    /// Where the line breaks when the viewer wraps long lines.
    var wrap: PickyReviewWrappedLine?

    /// The caret offset under a point; `y` is measured from the top of the line's row.
    func offset(atX x: CGFloat, y: CGFloat) -> Int {
        guard let wrap else { return PickyReviewLineGlyphs.characterIndex(in: text, atX: x - textX) }
        return PickyReviewLineWrap.characterIndex(in: text, wrap: wrap, x: x - textX, y: y)
    }
}

/// A caret position: before the UTF-16 offset `offset` of the line at `row`.
struct PickyReviewTextPosition: Equatable {
    var row: Int
    var key: PickyReviewTextLineKey
    var offset: Int

    func precedes(_ other: PickyReviewTextPosition) -> Bool {
        row != other.row ? row < other.row : offset < other.offset
    }

    func moved(to offset: Int) -> PickyReviewTextPosition {
        PickyReviewTextPosition(row: row, key: key, offset: offset)
    }
}

/// The selected characters of one line.
struct PickyReviewLineSelection: Equatable {
    let range: NSRange
    /// The selection goes on to the next line, so this line's break is part of it.
    let includesLineBreak: Bool
}

/// Selected text from `start` to `end` in one side of the viewer.
struct PickyReviewTextSelection: Equatable {
    var side: PickyReviewLineSide?
    var start: PickyReviewTextPosition
    var end: PickyReviewTextPosition

    var isEmpty: Bool { start.row == end.row && start.offset == end.offset }

    /// The part of the line at `row` that is selected, if any.
    func selection(inRow row: Int, length: Int) -> PickyReviewLineSelection? {
        guard row >= start.row, row <= end.row else { return nil }
        let lower = row == start.row ? min(start.offset, length) : 0
        let upper = row == end.row ? min(end.offset, length) : length
        let continues = row < end.row
        guard upper > lower || continues else { return nil }
        return PickyReviewLineSelection(range: NSRange(location: lower, length: max(0, upper - lower)), includesLineBreak: continues)
    }

    /// Rows whose lines the selection covers. A selection that stops at the
    /// very start of a line does not cover that line.
    var coveredRows: ClosedRange<Int> {
        let last = end.row > start.row && end.offset == 0 ? end.row - 1 : end.row
        return start.row...max(start.row, last)
    }
}

/// How far a click selects: a double-click takes a word, a triple-click the line.
enum PickyReviewTextGranularity {
    case character
    case word
    case line

    init(clickCount: Int) {
        switch clickCount {
        case ...1: self = .character
        case 2: self = .word
        default: self = .line
        }
    }

    /// The range a click at `offset` selects in `text`.
    func range(in text: String, at offset: Int) -> NSRange {
        let length = (text as NSString).length
        switch self {
        case .character:
            return NSRange(location: min(offset, length), length: 0)
        case .word:
            guard length > 0 else { return NSRange(location: 0, length: 0) }
            // The same word boundaries as a text view's double-click.
            return NSAttributedString(string: text).doubleClick(at: min(max(offset, 0), length - 1))
        case .line:
            return NSRange(location: 0, length: length)
        }
    }
}

/// What a line cell draws over its code besides syntax colors.
struct PickyReviewLineHighlights: Equatable {
    var selection: PickyReviewLineSelection?
    /// Selection in the focused viewer of the key window; dimmed otherwise.
    var selectionIsActive = true
    var findMatches: [NSRange] = []
    var currentFindMatch: NSRange?
}

/// Where to scroll sideways so a find match shows inside the code area.
/// Offsets are measured from the start of the line's text, like the viewer's
/// code offset (`PickyReviewCodeScroll`), which every layout shares.
enum PickyReviewFindReveal {
    static func horizontalOffset(current: CGFloat, matchStart: CGFloat, matchEnd: CGFloat, codeWidth: CGFloat, maximum: CGFloat) -> CGFloat {
        let margin = PickyReviewMetrics.codeCharacterWidth * 4
        if matchStart >= current, matchEnd <= current + codeWidth { return current }
        return min(max(0, matchStart - margin), maximum)
    }
}
