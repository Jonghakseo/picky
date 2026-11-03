//
//  PickyReviewLineWrap.swift
//  Picky
//
//  Wrapping long lines in the review viewers. A wrapped line keeps one row:
//  the row grows a visual line per fragment, the gutter (number, marker,
//  comment button) stays on the first, and fragments after the first keep the
//  line's indentation. Selection, find, colors, and changed-word tints are
//  ranges in the line's text, drawn fragment by fragment.
//

import AppKit
import CoreText

/// Where one line of code breaks at a width: ranges of the text `drawCode`
/// draws (the line, cut after `maxDrawnCharacters` with an ellipsis).
nonisolated struct PickyReviewWrappedLine: Equatable, Sendable {
    let fragments: [NSRange]
    /// How far fragments after the first start in.
    let indent: CGFloat

    var rowCount: Int { max(1, fragments.count) }
}

enum PickyReviewLineWrap {
    /// Breaks `text` to fit `width`, preferring word boundaries like a text view.
    static func layout(_ text: String, width: CGFloat) -> PickyReviewWrappedLine {
        let string = PickyReviewLineGlyphs.codeString(text, spans: nil)
        let length = string.length
        let whole = [NSRange(location: 0, length: length)]
        let characterWidth = PickyReviewMetrics.codeCharacterWidth
        // Short lines fit without measuring: no character is wider than two cells.
        guard width > characterWidth * 4, CGFloat(length) * characterWidth * 2 > width,
              PickyReviewLineGlyphs.drawnWidth(text) > width else {
            return PickyReviewWrappedLine(fragments: whole, indent: 0)
        }
        let nsText = string.string as NSString
        var leading = 0
        while leading < length, let scalar = UnicodeScalar(nsText.character(at: leading)), scalar == " " || scalar == "\t" { leading += 1 }
        let indentWidth = leading == 0 ? 0 : PickyReviewLineGlyphs.drawnWidth(nsText.substring(to: leading))
        let indent = min(indentWidth, width / 2)

        let typesetter = CTTypesetterCreateWithAttributedString(string)
        var fragments: [NSRange] = []
        var start = 0
        while start < length {
            let available = fragments.isEmpty ? width : width - indent
            var count = CTTypesetterSuggestLineBreak(typesetter, start, Double(max(available, characterWidth)))
            if count <= 0 { count = nsText.rangeOfComposedCharacterSequence(at: start).length }
            fragments.append(NSRange(location: start, length: min(count, length - start)))
            start += count
        }
        return PickyReviewWrappedLine(fragments: fragments.isEmpty ? whole : fragments, indent: indent)
    }

    /// Draws `text` wrapped as `wrap` says, a visual line per fragment, starting at `x`.
    static func draw(
        _ text: String,
        wrap: PickyReviewWrappedLine,
        spans: [PickyReviewSyntaxSpan]?,
        emphasis: PickyReviewLineGlyphs.Emphasis?,
        highlights: PickyReviewLineHighlights,
        x: CGFloat,
        font: NSFont
    ) {
        let drawn = PickyReviewLineGlyphs.codeString(text, spans: nil).string as NSString
        let lineHeight = PickyReviewMetrics.lineHeight
        let baseline = (lineHeight - PickyReviewMetrics.lineBoxHeight(font)) / 2
        let textLength = (text as NSString).length
        for (index, fragment) in wrap.fragments.enumerated() {
            let isLast = index == wrap.fragments.count - 1
            func shifted(_ range: NSRange) -> NSRange? {
                // A caret at the fragment's end belongs to the next one, except on the last.
                let end = NSMaxRange(fragment)
                if range.length == 0 {
                    return range.location >= fragment.location && (range.location < end || isLast)
                        ? NSRange(location: range.location - fragment.location, length: 0) : nil
                }
                let hit = NSIntersectionRange(range, fragment)
                return hit.length > 0 ? NSRange(location: hit.location - fragment.location, length: hit.length) : nil
            }
            var piece = PickyReviewLineHighlights()
            piece.selectionIsActive = highlights.selectionIsActive
            if let selection = highlights.selection {
                // A selection that runs on past this fragment covers its end, like a selected line break.
                let continues = NSMaxRange(selection.range) > NSMaxRange(fragment) || (isLast && selection.includesLineBreak)
                if let range = shifted(selection.range), range.length > 0 || continues {
                    piece.selection = PickyReviewLineSelection(range: range, includesLineBreak: continues)
                }
            }
            piece.findMatches = highlights.findMatches.compactMap(shifted)
            piece.currentFindMatch = highlights.currentFindMatch.flatMap(shifted)
            let fragmentSpans = spans?.compactMap { span in
                shifted(NSIntersectionRange(span.range, NSRange(location: 0, length: textLength))).map { PickyReviewSyntaxSpan(range: $0, token: span.token) }
            }
            let fragmentEmphasis = emphasis.flatMap { value -> PickyReviewLineGlyphs.Emphasis? in
                let ranges = value.ranges.compactMap(shifted)
                return ranges.isEmpty ? nil : .init(ranges: ranges, color: value.color)
            }
            NSGraphicsContext.saveGraphicsState()
            let transform = NSAffineTransform()
            transform.translateX(by: x + (index == 0 ? 0 : wrap.indent), yBy: CGFloat(index) * lineHeight)
            transform.concat()
            PickyReviewLineGlyphs.drawCode(
                drawn.substring(with: fragment),
                spans: fragmentSpans,
                emphasis: fragmentEmphasis,
                highlights: piece,
                at: NSPoint(x: 0, y: baseline),
                rowHeight: lineHeight
            )
            NSGraphicsContext.restoreGraphicsState()
        }
    }

    /// The caret offset in `text` nearest to a point `x` from where the text
    /// starts and `y` from the top of the row.
    static func characterIndex(in text: String, wrap: PickyReviewWrappedLine, x: CGFloat, y: CGFloat) -> Int {
        let index = min(max(0, Int(y / PickyReviewMetrics.lineHeight)), wrap.fragments.count - 1)
        let fragment = wrap.fragments[index]
        let drawn = PickyReviewLineGlyphs.codeString(text, spans: nil).string as NSString
        let piece = drawn.substring(with: fragment)
        let local = PickyReviewLineGlyphs.characterIndex(in: piece, atX: x - (index == 0 ? 0 : wrap.indent))
        return min(fragment.location + local, (text as NSString).length)
    }
}
