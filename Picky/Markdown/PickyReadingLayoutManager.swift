//
//  PickyReadingLayoutManager.swift
//  Picky
//
//  The layout manager of `PickyReadingTextView`. It makes a partial redraw draw whole tables and boxes.
//

import AppKit

/// TextKit 1 picks the glyphs to draw for a rect by searching the line fragments in glyph order, as if they ran
/// top to bottom. A table breaks that order: each cell starts again at the top of its row. So when scrolling
/// redrew a strip near a row edge, the search found no glyphs and the strip lost a cell's last line, the cell
/// fills, and the borders. A code box's padding had the same gap, as no glyph sits there.
///
/// Every block (a table, a code box, a quote bar) a rect touches is drawn whole. The view still clips the
/// drawing to the rect, so nothing outside it changes.
final class PickyReadingLayoutManager: NSLayoutManager {
    /// Each run of paragraphs that one table or one block draws, with its paragraphs and their blocks.
    private struct BlockRun {
        var characters: NSRange
        var paragraphs: [(block: NSTextBlock, characters: NSRange)]
    }

    private var cachedRuns: [BlockRun]?

    override func processEditing(
        for textStorage: NSTextStorage, edited editMask: NSTextStorageEditActions, range newCharRange: NSRange,
        changeInLength delta: Int, invalidatedRange invalidatedCharRange: NSRange
    ) {
        cachedRuns = nil
        super.processEditing(
            for: textStorage, edited: editMask, range: newCharRange, changeInLength: delta, invalidatedRange: invalidatedCharRange)
    }

    override func glyphRange(forBoundingRect bounds: NSRect, in container: NSTextContainer) -> NSRange {
        widened(super.glyphRange(forBoundingRect: bounds, in: container), toBlocksIn: bounds, container: container)
    }

    override func glyphRange(forBoundingRectWithoutAdditionalLayout bounds: NSRect, in container: NSTextContainer) -> NSRange {
        widened(super.glyphRange(forBoundingRectWithoutAdditionalLayout: bounds, in: container), toBlocksIn: bounds, container: container)
    }

    private func widened(_ found: NSRange, toBlocksIn bounds: NSRect, container: NSTextContainer) -> NSRange {
        var range = found
        for run in blockRuns() {
            let glyphs = glyphRange(forCharacterRange: run.characters, actualCharacterRange: nil)
            guard glyphs.length > 0, NSIntersectionRange(range, glyphs) != glyphs else { continue }
            let frame = run.paragraphs.reduce(NSRect.null) { frame, paragraph in
                let paragraphGlyphs = glyphRange(forCharacterRange: paragraph.characters, actualCharacterRange: nil)
                return frame.union(boundsRect(for: paragraph.block, glyphRange: paragraphGlyphs))
            }
            if frame.intersects(bounds) { range = range.length == 0 ? glyphs : NSUnionRange(range, glyphs) }
        }
        return range
    }

    private func blockRuns() -> [BlockRun] {
        if let cachedRuns { return cachedRuns }
        var runs: [BlockRun] = []
        var lastKey: ObjectIdentifier?
        guard let storage = textStorage else { return [] }
        let string = storage.string as NSString
        var location = 0
        while location < string.length {
            let paragraph = string.paragraphRange(for: NSRange(location: location, length: 0))
            location = NSMaxRange(paragraph)
            let style = storage.attribute(.paragraphStyle, at: paragraph.location, effectiveRange: nil) as? NSParagraphStyle
            guard let block = style?.textBlocks.first else {
                lastKey = nil
                continue
            }
            // The cells of one table make one run; any other block is its own.
            let key = ObjectIdentifier((block as? NSTextTableBlock)?.table ?? block)
            if key == lastKey, var run = runs.popLast() {
                run.characters = NSUnionRange(run.characters, paragraph)
                run.paragraphs.append((block, paragraph))
                runs.append(run)
            } else {
                runs.append(BlockRun(characters: paragraph, paragraphs: [(block, paragraph)]))
            }
            lastKey = key
        }
        cachedRuns = runs
        return runs
    }
}
