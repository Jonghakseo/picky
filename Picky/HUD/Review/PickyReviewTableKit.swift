//
//  PickyReviewTableKit.swift
//  Picky
//
//  AppKit building blocks shared by the diff and file viewers. Both are
//  virtualized NSTableViews with one row per line: only visible rows get
//  views, so a 50k-line diff costs the same to scroll as a small one.
//

import AppKit
import SwiftUI

// MARK: - Tokens for AppKit drawing

/// NSColor views of DS tokens. DS colors are dynamic, so drawing with these
/// follows the light/dark appearance of the hosting window.
enum PickyReviewPalette {
    static let surface = NSColor(DS.Colors.surface1)
    static let surfaceControl = NSColor(DS.Colors.surface2)
    static let surfaceHover = NSColor(DS.Colors.surface3)
    static let surfacePressed = NSColor(DS.Colors.surface4)
    static let separator = NSColor(DS.Colors.borderSubtle)
    static let separatorStrong = NSColor(DS.Colors.borderStrong)
    static let textPrimary = NSColor(DS.Colors.textPrimary)
    static let textBody = NSColor(DS.Colors.textBody)
    static let textSecondary = NSColor(DS.Colors.textSecondary)
    static let textTertiary = NSColor(DS.Colors.textTertiary)
    static let successText = NSColor(DS.Colors.successText)
    static let destructiveText = NSColor(DS.Colors.destructiveText)
    static let warningText = NSColor(DS.Colors.warningText)
    static let infoText = NSColor(DS.Colors.info)
    static let successFill = NSColor(DS.Colors.success)
    static let destructiveFill = NSColor(DS.Colors.destructive)
    static let warningFill = NSColor(DS.Colors.warning)
    static let accent = NSColor(DS.Colors.accent)
    static let accentText = NSColor(DS.Colors.accentText)
    static let accentSubtle = NSColor(DS.Colors.accentSubtle)
    static let additionBackground = NSColor(DS.Colors.diffAdditionBackground)
    static let deletionBackground = NSColor(DS.Colors.diffDeletionBackground)
    static let additionEmphasis = NSColor(DS.Colors.diffAdditionEmphasis)
    static let deletionEmphasis = NSColor(DS.Colors.diffDeletionEmphasis)
    static let textOnAccent = NSColor(DS.Colors.textOnAccent)
    /// Find matches use the warning tint, stronger on the current one, so they
    /// never read as selected text (Action Blue, or the user's highlight color).
    /// Built while drawing, so they follow the light or dark appearance.
    static var findMatch: NSColor { NSColor(DS.Colors.warning).withAlphaComponent(0.28) }
    static var findCurrentMatch: NSColor { NSColor(DS.Colors.warning).withAlphaComponent(0.62) }
    /// The system text selection colors, like any macOS text.
    static var textSelection: NSColor { .selectedTextBackgroundColor }
    static var inactiveTextSelection: NSColor { .unemphasizedSelectedTextBackgroundColor }

    static let syntaxColors: [PickyReviewSyntaxToken: NSColor] = [
        .keyword: NSColor(DS.Syntax.keyword),
        .string: NSColor(DS.Syntax.string),
        .comment: NSColor(DS.Syntax.comment),
        .constant: NSColor(DS.Syntax.constant),
        .type: NSColor(DS.Syntax.type),
        .function: NSColor(DS.Syntax.function),
        .tag: NSColor(DS.Syntax.tag),
    ]

    static func statusText(_ status: PickyReviewFileStatus) -> NSColor {
        switch status {
        case .added: successText
        case .deleted: destructiveText
        case .renamed: infoText
        case .modified: warningText
        }
    }
}

/// Fonts derived from the HUD type scale, so ⌘+/⌘- zoom reaches the tables.
enum PickyReviewFonts {
    static var code: NSFont { PickyMonospacedSystemFont.font(ofSize: PickyHUDTypography.Size.supporting, weight: .regular) }
    static var lineNumber: NSFont { PickyMonospacedSystemFont.font(ofSize: PickyHUDTypography.Size.meta, weight: .regular) }
    static var path: NSFont { PickyMonospacedSystemFont.font(ofSize: PickyHUDTypography.Size.supporting, weight: .semibold) }
    static var metaMonospaced: NSFont { PickyMonospacedSystemFont.font(ofSize: PickyHUDTypography.Size.meta, weight: .medium) }
    static var label: NSFont { .systemFont(ofSize: PickyHUDTypography.Size.supporting, weight: .medium) }
    static var labelSemibold: NSFont { .systemFont(ofSize: PickyHUDTypography.Size.supporting, weight: .semibold) }
    static var meta: NSFont { .systemFont(ofSize: PickyHUDTypography.Size.meta) }
    static var commentBody: NSFont { .systemFont(ofSize: PickyHUDTypography.Size.bodyCompact) }
}

enum PickyReviewMetrics {
    static var lineHeight: CGFloat { ceil(lineBoxHeight(PickyReviewFonts.code)) + DS.Spacing.space1 + 1 }
    static var fileHeaderHeight: CGFloat { ceil(lineBoxHeight(PickyReviewFonts.path)) + DS.Spacing.space4 + 2 }
    static var hunkHeight: CGFloat { lineHeight + DS.Spacing.space1 - 1 }
    static var noticeHeight: CGFloat { fileHeaderHeight + DS.Spacing.space1 }
    static var gapHeight: CGFloat { DS.Spacing.space3 }
    static var codeCharacterWidth: CGFloat { ("M" as NSString).size(withAttributes: [.font: PickyReviewFonts.code]).width }
    static var numberColumnWidth: CGFloat {
        ("00000" as NSString).size(withAttributes: [.font: PickyReviewFonts.lineNumber]).width + DS.Spacing.space2
    }
    /// Width of the area right of the code that keeps cards and buttons clear of the edge.
    static let trailingInset: CGFloat = DS.Spacing.space3
    static let commentCardMaxWidth: CGFloat = 640
    static let markerWidth: CGFloat = DS.Spacing.space4

    static func lineBoxHeight(_ font: NSFont) -> CGFloat {
        font.ascender - font.descender + font.leading
    }
}

func pickyReviewSymbol(_ name: String, pointSize: CGFloat, weight: NSFont.Weight = .medium, color: NSColor) -> NSImage? {
    let configuration = NSImage.SymbolConfiguration(pointSize: pointSize, weight: weight)
        .applying(NSImage.SymbolConfiguration(paletteColors: [color]))
    return NSImage(systemSymbolName: name, accessibilityDescription: nil)?.withSymbolConfiguration(configuration)
}

// MARK: - Base views

class PickyReviewFlippedView: NSView {
    override var isFlipped: Bool { true }

    /// A sideways scroll moves the viewer's code, never the table (see
    /// `PickyReviewCodeScroll`). Rows take it here rather than the table, so
    /// the scroll view, clip view, and table keep responsive scrolling. Up and
    /// down go on to the scroll view.
    override func scrollWheel(with event: NSEvent) {
        if viewerCodeScroll?.handle(event) == true { return }
        super.scrollWheel(with: event)
    }

    /// AppKit hosts the sticky file header outside the clip view, where
    /// `enclosingScrollView` is nil, so walk up to the scroll view instead.
    private var viewerCodeScroll: PickyReviewCodeScroll? {
        var ancestor = superview
        while let view = ancestor, !(view is NSScrollView) { ancestor = view.superview }
        return ((ancestor as? NSScrollView)?.documentView as? PickyReviewLineTableView)?.codeScroll
    }
}

/// A drawn cell with clickable regions. Regions are recorded while drawing and
/// get the `surface.hover` state layer under the pointer. `Region` is the
/// cell's own enum, so `handleClick` switches over every region it draws.
/// Where regions overlap (a button on a card), `PickyDrawnHitRegions` gives
/// the click to the smallest one, whatever the order they were drawn in.
class PickyReviewInteractiveCell<Region: Hashable>: PickyReviewFlippedView {
    private var hitRegions = PickyDrawnHitRegions<Region>()
    private(set) var hoveredRegionID: Region?
    private var trackingArea: NSTrackingArea?

    var regions: [PickyDrawnHitRegions<Region>.Region] { hitRegions.regions }
    /// Regions no click can reach as the cell was last drawn; empty in a correct cell.
    var unreachableRegions: [Region] { hitRegions.unreachable(in: bounds) }

    func resetRegions() { hitRegions.removeAll() }

    func addRegion(_ id: Region, _ rect: NSRect) {
        hitRegions.add(id, rect)
    }

    func drawHoverBackground(for id: Region, rect: NSRect) {
        guard hoveredRegionID == id else { return }
        PickyReviewPalette.surfaceHover.setFill()
        NSBezierPath(roundedRect: rect, xRadius: DS.CornerRadius.compact, yRadius: DS.CornerRadius.compact).fill()
    }

    func region(at point: NSPoint) -> Region? {
        hitRegions.id(at: point)
    }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let trackingArea { removeTrackingArea(trackingArea) }
        let area = NSTrackingArea(rect: .zero, options: [.mouseMoved, .mouseEnteredAndExited, .activeInKeyWindow, .inVisibleRect], owner: self)
        addTrackingArea(area)
        trackingArea = area
    }

    override func mouseMoved(with event: NSEvent) {
        setHovered(region(at: convert(event.locationInWindow, from: nil)))
    }

    override func mouseExited(with event: NSEvent) {
        setHovered(nil)
    }

    private func setHovered(_ id: Region?) {
        guard id != hoveredRegionID else { return }
        hoveredRegionID = id
        needsDisplay = true
    }

    override func mouseDown(with event: NSEvent) {
        handleClick(region: region(at: convert(event.locationInWindow, from: nil)), event: event)
    }

    /// Override to act on clicks; `region` is nil outside every region.
    func handleClick(region: Region?, event: NSEvent) {}
}

// MARK: - Row view

final class PickyReviewRowView: NSTableRowView {
    enum Style {
        case plain
        case addition
        case deletion
        case hunk
        case header
    }

    enum HalfStyle {
        case plain
        case addition
        case deletion
        /// No line on this side of a side-by-side row.
        case empty
    }

    var style: Style = .plain { didSet { if oldValue != style { needsDisplay = true } } }
    /// Lines covered by the open comment editor stay highlighted, like a code host.
    var isInDraftRange = false { didSet { if oldValue != isInDraftRange { needsDisplay = true } } }
    /// Side-by-side rows color each half on its own; nil for every other row.
    var halves: (left: HalfStyle, right: HalfStyle)? { didSet { needsDisplay = true } }
    /// The half that holds the open comment editor's range in a side-by-side row.
    var draftHalf: PickyReviewLineSide? { didSet { if oldValue != draftHalf { needsDisplay = true } } }

    /// The two halves of a side-by-side row. Rows are as wide as the viewer,
    /// so the halves never move; only the code inside them scrolls sideways.
    static func halfRects(visible: NSRect, height: CGFloat) -> (left: NSRect, right: NSRect) {
        let middle = (visible.minX + visible.width / 2).rounded(.down)
        return (
            NSRect(x: visible.minX, y: 0, width: middle - visible.minX, height: height),
            NSRect(x: middle, y: 0, width: visible.maxX - middle, height: height)
        )
    }

    override func drawBackground(in dirtyRect: NSRect) {
        PickyReviewPalette.surface.setFill()
        dirtyRect.fill()
        if let halves {
            let rects = Self.halfRects(visible: bounds, height: bounds.height)
            fill(rects.left, with: halves.left)
            fill(rects.right, with: halves.right)
            if let draftHalf { drawRangeHighlight(in: draftHalf == .old ? rects.left : rects.right) }
            PickyReviewPalette.separator.setFill()
            NSRect(x: rects.right.minX, y: 0, width: 1, height: bounds.height).fill()
            return
        }
        switch style {
        case .header, .hunk:
            PickyReviewPalette.surfaceControl.setFill()
            dirtyRect.fill()
        case .addition:
            PickyReviewPalette.additionBackground.setFill()
            dirtyRect.fill(using: .sourceOver)
        case .deletion:
            PickyReviewPalette.deletionBackground.setFill()
            dirtyRect.fill(using: .sourceOver)
        case .plain:
            break
        }
        if style == .header {
            PickyReviewPalette.separator.setFill()
            NSRect(x: dirtyRect.minX, y: 0, width: dirtyRect.width, height: 1).fill()
            NSRect(x: dirtyRect.minX, y: bounds.maxY - 1, width: dirtyRect.width, height: 1).fill()
        }
        if isInDraftRange { drawRangeHighlight(in: bounds) }
    }

    override func drawSelection(in dirtyRect: NSRect) {
        if halves != nil, let side = (superview as? PickyReviewLineTableView)?.selectionSide {
            let rects = Self.halfRects(visible: bounds, height: bounds.height)
            drawRangeHighlight(in: side == .old ? rects.left : rects.right)
            return
        }
        drawRangeHighlight(in: bounds)
    }

    private func fill(_ rect: NSRect, with style: HalfStyle) {
        switch style {
        case .plain:
            return
        case .addition:
            PickyReviewPalette.additionBackground.setFill()
        case .deletion:
            PickyReviewPalette.deletionBackground.setFill()
        case .empty:
            PickyReviewPalette.surfaceControl.setFill()
        }
        rect.fill(using: .sourceOver)
    }

    private func drawRangeHighlight(in rect: NSRect) {
        PickyReviewPalette.accentSubtle.setFill()
        rect.fill(using: .sourceOver)
        PickyReviewPalette.accent.setFill()
        NSRect(x: rect.minX, y: 0, width: 3, height: bounds.height).fill()
    }

    override var isEmphasized: Bool {
        get { false }
        set {}
    }

    /// The review tables have one column, so a row's cell is always as wide as
    /// the row. AppKit resizes the sticky copy of a file header without its
    /// cell when the viewer changes width; keep them together.
    override func resizeSubviews(withOldSize oldSize: NSSize) {
        super.resizeSubviews(withOldSize: oldSize)
        for case let cell as PickyReviewFlippedView in subviews where cell.frame.width != bounds.width {
            cell.frame.size.width = bounds.width
        }
    }
}

// MARK: - Line table

/// One row per line. The gutter (line numbers and the `+` that appears on
/// hover) is the comment button: a click opens an editor for that line, a
/// drag selects lines for one. The code is text: a drag selects characters
/// across lines, a double-click a word, a triple-click the line, and Copy
/// puts the selection on the pasteboard. In the side-by-side layout the half
/// under the pointer is the side.
final class PickyReviewLineTableView: NSTableView {
    /// The half a point (in table coordinates) falls in, or nil in single-column layouts.
    var sideAtPoint: (NSPoint) -> PickyReviewLineSide? = { _ in nil }
    /// Whether a row has a line on a side (nil side: single-column layouts).
    var isLineRow: (Int, PickyReviewLineSide?) -> Bool = { _, _ in false }
    /// The text a row shows on a side and where it is drawn.
    var selectableLine: (Int, PickyReviewLineSide?) -> PickyReviewSelectableLine? = { _, _ in nil }
    /// Rows in different groups (files) never join one selection.
    var groupOfRow: (Int) -> String? = { _ in nil }
    var onLineRange: (([Int], PickyReviewLineSide?) -> Void)?
    var onHoverChange: ((_ previous: Int?, _ next: Int?) -> Void)?
    var onCancelDraft: (() -> Void)?
    var onCommentShortcut: (() -> Void)?
    /// The selected text, or how active it looks, changed: redraw the line cells.
    var onTextSelectionChange: (() -> Void)?
    /// Where Copy writes. Tests pass their own so they never touch the user's clipboard.
    var pasteboard: NSPasteboard = .general
    /// The sideways position of the code. The table itself never scrolls sideways.
    var codeScroll: PickyReviewCodeScroll?
    private(set) var hoveredRow: Int?
    private(set) var hoveredSide: PickyReviewLineSide?
    /// The side of the current line selection in the side-by-side layout.
    private(set) var selectionSide: PickyReviewLineSide?
    private(set) var textSelection: PickyReviewTextSelection?
    /// Where the text selection began, widened to the word or line that a
    /// double- or triple-click took. Shift-click extends from here.
    private var textAnchor: (start: PickyReviewTextPosition, end: PickyReviewTextPosition)?
    private var hoverArea: NSTrackingArea?

    /// Selected text looks active only in the focused viewer of the key window, like a text view.
    var isTextSelectionActive: Bool {
        guard let window else { return false }
        return window.isKeyWindow && window.firstResponder === self
    }

    /// The selected text when it stays within one line, offered to Find.
    var singleLineSelectedText: String? {
        guard let selection = textSelection, !selection.isEmpty, selection.start.row == selection.end.row,
              let line = selectableLine(selection.start.row, selection.side) else { return nil }
        let text = line.text as NSString
        guard let part = selection.selection(inRow: selection.start.row, length: text.length), part.range.length > 0 else { return nil }
        return text.substring(with: part.range)
    }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let hoverArea { removeTrackingArea(hoverArea) }
        let area = NSTrackingArea(rect: .zero, options: [.mouseMoved, .mouseEnteredAndExited, .cursorUpdate, .activeInKeyWindow, .inVisibleRect], owner: self)
        addTrackingArea(area)
        hoverArea = area
    }

    override func mouseMoved(with event: NSEvent) {
        super.mouseMoved(with: event)
        let point = convert(event.locationInWindow, from: nil)
        let side = sideAtPoint(point)
        setHovered(lineRow(at: point, side: side), side: side)
        updateCursor(at: point)
    }

    override func mouseExited(with event: NSEvent) {
        super.mouseExited(with: event)
        setHovered(nil, side: nil)
    }

    override func cursorUpdate(with event: NSEvent) {
        updateCursor(at: convert(event.locationInWindow, from: nil))
    }

    /// An I-beam over code, a pointing hand over the gutter's comment button.
    private func updateCursor(at point: NSPoint) {
        let side = sideAtPoint(point)
        guard let row = lineRow(at: point, side: side), let line = selectableLine(row, side) else {
            NSCursor.arrow.set()
            return
        }
        (point.x >= line.codeMinX ? NSCursor.iBeam : NSCursor.pointingHand).set()
    }

    func setHovered(_ row: Int?, side: PickyReviewLineSide? = nil) {
        let nextSide = row == nil ? nil : side
        guard row != hoveredRow || nextSide != hoveredSide else { return }
        let previous = hoveredRow
        hoveredRow = row
        hoveredSide = nextSide
        onHoverChange?(previous, row)
    }

    private func lineRow(at point: NSPoint, side: PickyReviewLineSide?) -> Int? {
        let row = row(at: point)
        return row >= 0 && isLineRow(row, side) ? row : nil
    }

    override func mouseDown(with event: NSEvent) {
        let point = convert(event.locationInWindow, from: nil)
        let side = sideAtPoint(point)
        guard let row = lineRow(at: point, side: side) else {
            clearTextSelection()
            super.mouseDown(with: event)
            return
        }
        window?.makeFirstResponder(self)
        if let line = selectableLine(row, side), point.x >= line.codeMinX {
            trackTextSelection(from: row, line: line, side: side, point: point, event: event)
        } else {
            clearTextSelection()
            trackCommentLines(from: row, side: side)
        }
    }

    /// The gutter: a click, or a drag over lines, asks for a comment editor on mouse-up.
    private func trackCommentLines(from start: Int, side: PickyReviewLineSide?) {
        selectionSide = side
        let group = groupOfRow(start)
        var end = start
        selectLines(from: start, to: end, group: group, side: side)
        while let next = window?.nextEvent(matching: [.leftMouseDragged, .leftMouseUp]) {
            if next.type == .leftMouseUp { break }
            autoscroll(with: next)
            let location = convert(next.locationInWindow, from: nil)
            if let row = lineRow(at: location, side: side), groupOfRow(row) == group, row != end {
                end = row
                selectLines(from: start, to: end, group: group, side: side)
            }
        }
        onLineRange?(selectedRowIndexes.filter { isLineRow($0, side) }, side)
    }

    private func selectLines(from start: Int, to end: Int, group: String?, side: PickyReviewLineSide?) {
        let rows = (min(start, end)...max(start, end)).filter { isLineRow($0, side) && groupOfRow($0) == group }
        selectRowIndexes(IndexSet(rows), byExtendingSelection: false)
    }

    /// The code: a drag selects characters, across lines, on the side it started on.
    private func trackTextSelection(from row: Int, line: PickyReviewSelectableLine, side: PickyReviewLineSide?, point: NSPoint, event: NSEvent) {
        if !selectedRowIndexes.isEmpty { deselectAll(nil) }
        let granularity = PickyReviewTextGranularity(clickCount: event.clickCount)
        let hit = PickyReviewTextPosition(row: row, key: line.key, offset: line.offset(atX: point.x, y: point.y - rect(ofRow: row).minY))
        let anchor: (start: PickyReviewTextPosition, end: PickyReviewTextPosition)
        if event.modifierFlags.contains(.shift), granularity == .character, let current = textAnchor, textSelection?.side == side {
            anchor = current
        } else {
            let range = granularity.range(in: line.text, at: hit.offset)
            anchor = (hit.moved(to: range.location), hit.moved(to: NSMaxRange(range)))
            textAnchor = anchor
        }
        extendTextSelection(anchor: anchor, to: hit, text: line.text, granularity: granularity, side: side)
        while let next = window?.nextEvent(matching: [.leftMouseDragged, .leftMouseUp]) {
            if next.type == .leftMouseUp { break }
            autoscroll(with: next)
            let location = convert(next.locationInWindow, from: nil)
            autoscrollCode(toward: location.x, within: line)
            guard let (position, text) = textPosition(near: location, side: side) else { continue }
            extendTextSelection(anchor: anchor, to: position, text: text, granularity: granularity, side: side)
        }
        // Read-only code has no caret: a plain click only clears the selection.
        if textSelection?.isEmpty == true { clearTextSelection() }
    }

    /// A drag past either end of the code area brings more of the line into
    /// view, like a text view. `line` gives the code area's edges.
    private func autoscrollCode(toward x: CGFloat, within line: PickyReviewSelectableLine) {
        guard let codeScroll else { return }
        if x > line.codeMaxX {
            codeScroll.setOffset(codeScroll.offset + x - line.codeMaxX)
        } else if x < line.codeMinX {
            codeScroll.setOffset(codeScroll.offset - (line.codeMinX - x))
        }
    }

    private func extendTextSelection(
        anchor: (start: PickyReviewTextPosition, end: PickyReviewTextPosition),
        to position: PickyReviewTextPosition,
        text: String,
        granularity: PickyReviewTextGranularity,
        side: PickyReviewLineSide?
    ) {
        let range = granularity.range(in: text, at: position.offset)
        let focusStart = position.moved(to: range.location)
        let focusEnd = position.moved(to: NSMaxRange(range))
        let start = focusStart.precedes(anchor.start) ? focusStart : anchor.start
        let end = anchor.end.precedes(focusEnd) ? focusEnd : anchor.end
        setTextSelection(PickyReviewTextSelection(side: side, start: start, end: end))
    }

    /// The caret position under a dragged pointer, on the side the drag started on.
    /// Rows without a line there (headers, comments, an empty half) are passed over.
    private func textPosition(near location: NSPoint, side: PickyReviewLineSide?) -> (PickyReviewTextPosition, String)? {
        guard bounds.height > 0 else { return nil }
        let y = min(max(location.y, bounds.minY), bounds.maxY - 1)
        let row = row(at: NSPoint(x: bounds.midX, y: y))
        guard row >= 0, let line = selectableLine(row, side) else { return nil }
        let offset = line.offset(atX: max(location.x, line.codeMinX), y: y - rect(ofRow: row).minY)
        return (PickyReviewTextPosition(row: row, key: line.key, offset: offset), line.text)
    }

    private func setTextSelection(_ selection: PickyReviewTextSelection?) {
        guard selection != textSelection else { return }
        textSelection = selection
        onTextSelectionChange?()
    }

    func clearTextSelection() {
        textAnchor = nil
        setTextSelection(nil)
    }

    /// Rows were rebuilt over the same content: follow the selected lines to
    /// their new rows. A line that is gone (its file collapsed) ends the selection.
    func remapTextSelection(rowOf: (PickyReviewTextLineKey) -> Int?) {
        guard let selection = textSelection else { return }
        func moved(_ position: PickyReviewTextPosition) -> PickyReviewTextPosition? {
            rowOf(position.key).map { PickyReviewTextPosition(row: $0, key: position.key, offset: position.offset) }
        }
        guard let start = moved(selection.start), let end = moved(selection.end) else {
            clearTextSelection()
            return
        }
        textSelection = PickyReviewTextSelection(side: selection.side, start: start, end: end)
        if let anchor = textAnchor, let anchorStart = moved(anchor.start), let anchorEnd = moved(anchor.end) {
            textAnchor = (anchorStart, anchorEnd)
        } else {
            textAnchor = nil
        }
    }

    override func selectRowIndexes(_ indexes: IndexSet, byExtendingSelection extend: Bool) {
        // Lines picked for a comment, or from the keyboard, replace selected text.
        if !indexes.isEmpty { clearTextSelection() }
        super.selectRowIndexes(indexes, byExtendingSelection: extend)
    }

    // MARK: Copy and Select All

    /// The selected text, or the selected lines when rows were picked from the keyboard.
    func selectedText() -> String? {
        if let selection = textSelection, !selection.isEmpty {
            var parts: [String] = []
            for row in selection.start.row...selection.end.row {
                guard let line = selectableLine(row, selection.side) else { continue }
                let text = line.text as NSString
                if let part = selection.selection(inRow: row, length: text.length) {
                    parts.append(text.substring(with: part.range))
                } else if row == selection.end.row, row > selection.start.row {
                    // Ends at the start of this line: keep the line break before it.
                    parts.append("")
                }
            }
            return parts.joined(separator: "\n")
        }
        let rows = selectedRowIndexes.filter { isLineRow($0, selectionSide) }
        guard !rows.isEmpty else { return nil }
        return rows.compactMap { selectableLine($0, selectionSide)?.text }.joined(separator: "\n")
    }

    @objc func copy(_ sender: Any?) {
        guard let text = selectedText() else { return }
        pasteboard.clearContents()
        pasteboard.setString(text, forType: .string)
    }

    /// Like a text view: all of the code on one side, not every row.
    override func selectAll(_ sender: Any?) {
        let side = textSelection?.side ?? selectionSide ?? sideAtPoint(NSPoint(x: visibleRect.maxX - 1, y: visibleRect.midY))
        guard let first = (0..<numberOfRows).first(where: { selectableLine($0, side) != nil }),
              let last = (0..<numberOfRows).reversed().first(where: { selectableLine($0, side) != nil }),
              let firstLine = selectableLine(first, side), let lastLine = selectableLine(last, side) else { return }
        if !selectedRowIndexes.isEmpty { deselectAll(nil) }
        let start = PickyReviewTextPosition(row: first, key: firstLine.key, offset: 0)
        let end = PickyReviewTextPosition(row: last, key: lastLine.key, offset: (lastLine.text as NSString).length)
        textAnchor = (start, start)
        setTextSelection(PickyReviewTextSelection(side: side, start: start, end: end))
    }

    override func validateUserInterfaceItem(_ item: NSValidatedUserInterfaceItem) -> Bool {
        if item.action == #selector(copy(_:)) {
            if let selection = textSelection { return !selection.isEmpty }
            return selectedRowIndexes.contains { isLineRow($0, selectionSide) }
        }
        if item.action == #selector(selectAll(_:)) { return numberOfRows > 0 }
        return super.validateUserInterfaceItem(item)
    }

    // MARK: Focus

    override func becomeFirstResponder() -> Bool {
        let accepted = super.becomeFirstResponder()
        if accepted { redrawSelectionSoon() }
        return accepted
    }

    override func resignFirstResponder() -> Bool {
        let resigned = super.resignFirstResponder()
        if resigned { redrawSelectionSoon() }
        return resigned
    }

    override func viewWillMove(toWindow newWindow: NSWindow?) {
        super.viewWillMove(toWindow: newWindow)
        let center = NotificationCenter.default
        center.removeObserver(self, name: NSWindow.didBecomeKeyNotification, object: nil)
        center.removeObserver(self, name: NSWindow.didResignKeyNotification, object: nil)
        guard let newWindow else { return }
        center.addObserver(self, selector: #selector(windowKeyChanged), name: NSWindow.didBecomeKeyNotification, object: newWindow)
        center.addObserver(self, selector: #selector(windowKeyChanged), name: NSWindow.didResignKeyNotification, object: newWindow)
    }

    @objc private func windowKeyChanged(_ notification: Notification) {
        redrawSelectionSoon()
    }

    /// The first responder settles after these calls return; draw once it has.
    private func redrawSelectionSoon() {
        guard textSelection != nil else { return }
        DispatchQueue.main.async { [weak self] in
            guard let self, self.textSelection != nil else { return }
            self.onTextSelectionChange?()
        }
    }

    override func keyDown(with event: NSEvent) {
        if event.keyCode == 53 {
            if textSelection != nil {
                clearTextSelection()
            } else {
                onCancelDraft?()
            }
            return
        }
        // With Command, Control, or Option these keys belong to menus (Command-C is Copy).
        let menuModifiers = event.modifierFlags.intersection([.command, .control, .option])
        if menuModifiers.isEmpty, event.keyCode == 36 || event.charactersIgnoringModifiers == "c" {
            if let selection = textSelection, !selection.isEmpty {
                // The lines the selected text covers get the comment.
                let rows = selection.coveredRows.filter { isLineRow($0, selection.side) }
                clearTextSelection()
                onLineRange?(rows, selection.side)
                return
            }
            if !selectedRowIndexes.isEmpty {
                onCommentShortcut?()
                return
            }
        }
        super.keyDown(with: event)
    }
}

// MARK: - Comment card

/// Where a comment card or the inline editor sits in its row.
enum PickyReviewCardPlacement: Equatable {
    /// At a fixed x in the row: the single-column diff and the file viewer.
    case fixed(leading: CGFloat)
    /// Under the code of one half of a side-by-side row.
    case half(PickyReviewLineSide, inset: CGFloat)

    /// Card origin x (row coordinates) and width for a row's bounds.
    func frame(in visible: NSRect) -> (x: CGFloat, width: CGFloat) {
        switch self {
        case .fixed(let leading):
            return (leading, PickyReviewCommentLayout.cardWidth(leading: leading, visibleWidth: visible.width))
        case .half(let side, let inset):
            let halves = PickyReviewRowView.halfRects(visible: visible, height: 0)
            let half = side == .old ? halves.left : halves.right
            return (half.minX + inset, PickyReviewCommentLayout.halfCardWidth(inset: inset, halfWidth: half.width))
        }
    }

    /// Card width for a visible width, without a row (used for row heights).
    func width(visibleWidth: CGFloat) -> CGFloat {
        frame(in: NSRect(x: 0, y: 0, width: visibleWidth, height: 0)).width
    }
}

enum PickyReviewCommentLayout {
    static func cardWidth(leading: CGFloat, visibleWidth: CGFloat) -> CGFloat {
        max(280, min(PickyReviewMetrics.commentCardMaxWidth, visibleWidth - leading - PickyReviewMetrics.trailingInset))
    }

    /// A half is narrower, so the card may shrink further before it overflows.
    static func halfCardWidth(inset: CGFloat, halfWidth: CGFloat) -> CGFloat {
        max(160, min(PickyReviewMetrics.commentCardMaxWidth, halfWidth - inset - PickyReviewMetrics.trailingInset))
    }

    static func textWidth(cardWidth: CGFloat) -> CGFloat { cardWidth - DS.Spacing.space3 * 2 }

    static func height(for text: String, cardWidth: CGFloat) -> CGFloat {
        let attributes: [NSAttributedString.Key: Any] = [.font: PickyReviewFonts.commentBody]
        let rect = (text as NSString).boundingRect(
            with: NSSize(width: textWidth(cardWidth: cardWidth), height: 10_000),
            options: [.usesLineFragmentOrigin],
            attributes: attributes
        )
        return ceil(rect.height) + ceil(PickyReviewMetrics.lineBoxHeight(PickyReviewFonts.labelSemibold)) + DS.Spacing.space3 * 2 + DS.Spacing.space2
    }
}

nonisolated enum PickyReviewCommentRegion: Hashable {
    /// The whole card of an unsent comment: a double-click edits it.
    case card
    case edit
    case delete
}

final class PickyReviewCommentCell: PickyReviewInteractiveCell<PickyReviewCommentRegion> {
    private var comment: PickyReviewComment?
    private var placement = PickyReviewCardPlacement.fixed(leading: 0)
    var onEdit: (() -> Void)?
    var onDelete: (() -> Void)?

    func configure(_ comment: PickyReviewComment, placement: PickyReviewCardPlacement) {
        self.comment = comment
        self.placement = placement
        needsDisplay = true
    }

    override func draw(_ dirtyRect: NSRect) {
        resetRegions()
        guard let comment else { return }
        let frame = placement.frame(in: bounds)
        let width = frame.width
        let card = NSRect(x: frame.x, y: DS.Spacing.space1, width: width, height: bounds.height - DS.Spacing.space2)
        let path = NSBezierPath(roundedRect: card, xRadius: DS.CornerRadius.surface, yRadius: DS.CornerRadius.surface)
        PickyReviewPalette.surface.setFill()
        path.fill()
        (comment.isSent ? PickyReviewPalette.successText : PickyReviewPalette.separator).setStroke()
        path.lineWidth = 1
        path.stroke()
        if !comment.isSent { addRegion(.card, card) }

        let padding = DS.Spacing.space3
        let title = NSMutableAttributedString(
            string: L10n.t("hud.review.comment.mine"),
            attributes: [.font: PickyReviewFonts.labelSemibold, .foregroundColor: PickyReviewPalette.textPrimary]
        )
        title.append(NSAttributedString(
            string: "  " + PickyReviewCommentPresentation.lineLabel(comment.anchor),
            attributes: [.font: PickyReviewFonts.meta, .foregroundColor: PickyReviewPalette.textTertiary]
        ))
        title.draw(at: NSPoint(x: card.minX + padding, y: card.minY + padding))

        var trailing = card.maxX - padding + DS.Spacing.space1
        if comment.isSent {
            let sent = NSAttributedString(
                string: L10n.t("hud.review.comment.sent"),
                attributes: [.font: PickyReviewFonts.label, .foregroundColor: PickyReviewPalette.successText]
            )
            sent.draw(at: NSPoint(x: trailing - DS.Spacing.space1 - sent.size().width, y: card.minY + padding))
        } else {
            let buttons: [(PickyReviewCommentRegion, String)] = [(.delete, "hud.review.comment.delete"), (.edit, "hud.review.comment.edit")]
            for (id, key) in buttons {
                let label = NSAttributedString(
                    string: L10n.t(key),
                    attributes: [.font: PickyReviewFonts.label, .foregroundColor: PickyReviewPalette.textSecondary]
                )
                let size = label.size()
                let rect = NSRect(x: trailing - size.width - DS.Spacing.space2, y: card.minY + padding - 3, width: size.width + DS.Spacing.space2, height: size.height + 6)
                drawHoverBackground(for: id, rect: rect)
                label.draw(at: NSPoint(x: rect.minX + DS.Spacing.space1, y: card.minY + padding))
                addRegion(id, rect)
                trailing = rect.minX - DS.Spacing.space1
            }
        }

        let bodyTop = card.minY + padding + ceil(PickyReviewMetrics.lineBoxHeight(PickyReviewFonts.labelSemibold)) + DS.Spacing.space2
        (comment.text as NSString).draw(
            with: NSRect(x: card.minX + padding, y: bodyTop, width: PickyReviewCommentLayout.textWidth(cardWidth: width), height: card.maxY - bodyTop),
            options: [.usesLineFragmentOrigin],
            attributes: [.font: PickyReviewFonts.commentBody, .foregroundColor: comment.isSent ? PickyReviewPalette.textSecondary : PickyReviewPalette.textBody]
        )
    }

    override func handleClick(region: PickyReviewCommentRegion?, event: NSEvent) {
        switch region {
        case .delete: onDelete?()
        case .edit: onEdit?()
        case .card: if event.clickCount == 2 { onEdit?() }
        case nil: break
        }
    }
}

// MARK: - Inline comment editor

final class PickyReviewCommentTextView: NSTextView {
    var onSubmit: (() -> Void)?
    var onCancel: (() -> Void)?

    override func keyDown(with event: NSEvent) {
        // Never submit or cancel while an input method is composing text.
        if !hasMarkedText() {
            if event.keyCode == 36, event.modifierFlags.contains(.command) {
                onSubmit?()
                return
            }
            if event.keyCode == 53 {
                onCancel?()
                return
            }
        }
        super.keyDown(with: event)
    }
}

/// AppKit twin of the composer send control: radius.compact, Action Blue fill
/// with white content for the primary action; the secondary action is a quiet
/// text button with the `surface.hover` state layer.
final class PickyReviewActionButton: NSButton {
    enum Kind {
        case primary
        case secondary
    }

    let kind: Kind
    private var isHovering = false { didSet { needsDisplay = true } }
    private var hoverArea: NSTrackingArea?

    init(title: String, kind: Kind) {
        self.kind = kind
        super.init(frame: .zero)
        self.title = title
        isBordered = false
        setButtonType(.momentaryChange)
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not supported")
    }

    override var intrinsicContentSize: NSSize {
        let width = (title as NSString).size(withAttributes: [.font: PickyReviewFonts.labelSemibold]).width + DS.Spacing.space6
        return NSSize(width: ceil(width), height: PickyComposerToolbarMetrics.controlSize)
    }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let hoverArea { removeTrackingArea(hoverArea) }
        let area = NSTrackingArea(rect: .zero, options: [.mouseEnteredAndExited, .activeInKeyWindow, .inVisibleRect], owner: self)
        addTrackingArea(area)
        hoverArea = area
    }

    override func mouseEntered(with event: NSEvent) { isHovering = true }
    override func mouseExited(with event: NSEvent) { isHovering = false }

    override func draw(_ dirtyRect: NSRect) {
        let path = NSBezierPath(roundedRect: bounds, xRadius: DS.CornerRadius.compact, yRadius: DS.CornerRadius.compact)
        switch kind {
        case .primary:
            (isEnabled ? PickyReviewPalette.accent : PickyReviewPalette.surfaceHover).setFill()
            path.fill()
            if isEnabled, isHovering || isHighlighted {
                NSColor.white.withAlphaComponent(isHighlighted ? 0.12 : 0.06).setFill()
                path.fill()
            }
        case .secondary:
            if isHighlighted {
                PickyReviewPalette.surfacePressed.setFill()
                path.fill()
            } else if isHovering {
                PickyReviewPalette.surfaceHover.setFill()
                path.fill()
            }
        }
        let attributes: [NSAttributedString.Key: Any] = [
            .font: kind == .primary ? PickyReviewFonts.labelSemibold : PickyReviewFonts.label,
            .foregroundColor: kind == .primary ? PickyReviewPalette.textOnAccent : PickyReviewPalette.textSecondary,
        ]
        let size = (title as NSString).size(withAttributes: attributes)
        (title as NSString).draw(at: NSPoint(x: (bounds.width - size.width) / 2, y: (bounds.height - size.height) / 2), withAttributes: attributes)
    }

    override var isFlipped: Bool { true }
}

/// The inline comment editor opened right under the clicked or dragged lines.
final class PickyReviewDraftCell: PickyReviewFlippedView, NSTextViewDelegate {
    static var height: CGFloat {
        PickyComposerToolbarMetrics.controlSize * 2 + ceil(PickyReviewMetrics.lineBoxHeight(PickyReviewFonts.meta)) + DS.Spacing.space8 + DS.Spacing.space6
    }


    private let label = NSTextField(labelWithString: "")
    private let hint = NSTextField(labelWithString: "")
    private let scrollView = NSScrollView()
    let textView = PickyReviewCommentTextView()
    private let addButton = PickyReviewActionButton(title: "", kind: .primary)
    private let cancelButton = PickyReviewActionButton(title: L10n.t("hud.review.draft.cancel"), kind: .secondary)
    private var placement = PickyReviewCardPlacement.fixed(leading: 0)
    private var wantsFocus = false
    var onSubmit: ((String) -> Void)?
    var onCancel: (() -> Void)?
    var onTextChange: ((String) -> Void)?

    override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
        label.textColor = PickyReviewPalette.textSecondary
        hint.textColor = PickyReviewPalette.textTertiary
        textView.isRichText = false
        textView.allowsUndo = true
        textView.drawsBackground = true
        textView.backgroundColor = PickyReviewPalette.surfaceControl
        textView.textColor = PickyReviewPalette.textPrimary
        textView.insertionPointColor = PickyReviewPalette.accent
        textView.textContainerInset = NSSize(width: DS.Spacing.space1, height: DS.Spacing.space1)
        textView.isVerticallyResizable = true
        textView.autoresizingMask = [.width]
        textView.textContainer?.widthTracksTextView = true
        textView.delegate = self
        textView.onSubmit = { [weak self] in self?.submit() }
        textView.onCancel = { [weak self] in self?.onCancel?() }
        textView.setAccessibilityLabel(L10n.t("hud.review.draft.accessibilityLabel"))
        scrollView.documentView = textView
        scrollView.hasVerticalScroller = true
        scrollView.autohidesScrollers = true
        scrollView.borderType = .noBorder
        scrollView.drawsBackground = false
        scrollView.wantsLayer = true
        scrollView.layer?.cornerRadius = DS.CornerRadius.control
        scrollView.layer?.masksToBounds = true
        addButton.target = self
        addButton.action = #selector(addPressed)
        cancelButton.target = self
        cancelButton.action = #selector(cancelPressed)
        [label, hint, scrollView, addButton, cancelButton].forEach(addSubview)
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not supported")
    }

    func configure(label text: String, body: String, isEditing: Bool, placement: PickyReviewCardPlacement) {
        self.placement = placement
        label.font = PickyReviewFonts.meta
        hint.font = PickyReviewFonts.meta
        textView.font = PickyReviewFonts.commentBody
        label.stringValue = isEditing ? L10n.t("hud.review.draft.editTitle", text) : L10n.t("hud.review.draft.newTitle", text)
        hint.stringValue = L10n.t(isEditing ? "hud.review.draft.hint.save" : "hud.review.draft.hint.add")
        addButton.title = L10n.t(isEditing ? "hud.review.draft.save" : "hud.review.draft.add")
        addButton.needsDisplay = true
        cancelButton.title = L10n.t("hud.review.draft.cancel")
        cancelButton.needsDisplay = true
        textView.setAccessibilityLabel(L10n.t("hud.review.draft.accessibilityLabel"))
        if textView.string != body { textView.string = body }
        needsLayout = true
        needsDisplay = true
        // No focus here: rows are rebuilt for many reasons, and taking focus
        // back would pull the reviewer out of the filter or the overall comment.
        // The viewers focus the editor through `pendingDraftFocus`.
    }

    private var cardRect: NSRect {
        let frame = placement.frame(in: bounds)
        return NSRect(x: frame.x, y: DS.Spacing.space2, width: frame.width, height: bounds.height - DS.Spacing.space3)
    }

    override func layout() {
        super.layout()
        let card = cardRect
        let padding = DS.Spacing.space3
        let labelHeight = ceil(PickyReviewMetrics.lineBoxHeight(PickyReviewFonts.meta))
        label.frame = NSRect(x: card.minX + padding, y: card.minY + padding, width: card.width - padding * 2, height: labelHeight)
        let controlHeight = PickyComposerToolbarMetrics.controlSize
        let buttonsY = card.maxY - padding - controlHeight
        scrollView.frame = NSRect(
            x: card.minX + padding,
            y: label.frame.maxY + DS.Spacing.space1,
            width: card.width - padding * 2,
            height: max(controlHeight, buttonsY - DS.Spacing.space2 - label.frame.maxY - DS.Spacing.space1)
        )
        textView.frame = NSRect(origin: .zero, size: scrollView.contentSize)
        let addWidth = addButton.intrinsicContentSize.width
        addButton.frame = NSRect(x: card.maxX - padding - addWidth, y: buttonsY, width: addWidth, height: controlHeight)
        let cancelWidth = cancelButton.intrinsicContentSize.width
        cancelButton.frame = NSRect(x: addButton.frame.minX - DS.Spacing.space2 - cancelWidth, y: buttonsY, width: cancelWidth, height: controlHeight)
        hint.frame = NSRect(x: card.minX + padding, y: buttonsY + (controlHeight - labelHeight) / 2, width: cancelButton.frame.minX - card.minX - padding, height: labelHeight)
    }

    override func draw(_ dirtyRect: NSRect) {
        let card = cardRect
        let body = NSBezierPath(roundedRect: card, xRadius: DS.CornerRadius.surface, yRadius: DS.CornerRadius.surface)
        // A small caret points the bubble at the commented lines above it.
        let caretX = card.minX + DS.Spacing.space4
        let caret = NSBezierPath()
        caret.move(to: NSPoint(x: caretX, y: card.minY + 1))
        caret.line(to: NSPoint(x: caretX + DS.Spacing.space2, y: card.minY - DS.Spacing.space2 + 1))
        caret.line(to: NSPoint(x: caretX + DS.Spacing.space4, y: card.minY + 1))
        caret.close()
        PickyReviewPalette.surface.setFill()
        body.fill()
        caret.fill()
        PickyReviewPalette.accent.setStroke()
        body.lineWidth = 1
        body.stroke()
        let caretEdge = NSBezierPath()
        caretEdge.move(to: NSPoint(x: caretX, y: card.minY))
        caretEdge.line(to: NSPoint(x: caretX + DS.Spacing.space2, y: card.minY - DS.Spacing.space2 + 1))
        caretEdge.line(to: NSPoint(x: caretX + DS.Spacing.space4, y: card.minY))
        caretEdge.lineWidth = 1
        caretEdge.stroke()
        PickyReviewPalette.surface.setFill()
        NSRect(x: caretX + 1, y: card.minY - 0.5, width: DS.Spacing.space4 - 2, height: 1.5).fill()
    }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        focusIfPossible()
    }

    func focus() {
        wantsFocus = true
        focusIfPossible()
    }

    private func focusIfPossible() {
        guard wantsFocus, window != nil else { return }
        DispatchQueue.main.async { [weak self] in
            guard let self, self.wantsFocus, let window = self.window else { return }
            if window.firstResponder !== self.textView { window.makeFirstResponder(self.textView) }
            self.wantsFocus = false
        }
    }

    func textDidChange(_ notification: Notification) {
        onTextChange?(textView.string)
        revealInput()
    }

    /// An editor that opened below the last visible line waits there; the
    /// first keystroke scrolls the viewer just far enough to show the input.
    private func revealInput() {
        var view = superview
        while let current = view, !(current is NSTableView) { view = current.superview }
        guard let viewer = view else { return }
        viewer.scrollToVisible(convert(scrollView.frame, to: viewer))
    }

    private func submit() { onSubmit?(textView.string) }
    @objc private func addPressed() { submit() }
    @objc private func cancelPressed() { onCancel?() }
}

// MARK: - Keeping the view still

/// How a viewer brings the inline editor into view when it focuses it.
enum PickyReviewEditorReveal {
    /// A new editor opened on lines the reviewer is looking at: nothing moves,
    /// even when it opens below the last visible line. Typing then brings the
    /// input into view (`PickyReviewDraftCell`).
    case inPlace
    /// The reviewer is sent back to an editor that may be out of view.
    case whole

    /// The new top of the visible area, or nil to leave the view where it is.
    /// `topInset` is the part of the view a sticky header covers.
    func scrollY(editor: NSRect, visible: NSRect, topInset: CGFloat) -> CGFloat? {
        let top = visible.minY + topInset
        if self == .inPlace, editor.minY >= top { return nil }
        if editor.minY < top { return editor.minY - topInset }
        if editor.maxY > visible.maxY { return min(editor.minY - topInset, visible.minY + (editor.maxY - visible.maxY)) }
        return nil
    }
}

extension NSScrollView {
    /// Scrolls the document to `y`, clamped to its height, without animation.
    func pickyReviewScroll(toY y: CGFloat) {
        let clip = contentView
        let maximum = max(0, (documentView?.bounds.height ?? 0) - clip.bounds.height)
        let target = min(max(0, y), maximum)
        guard abs(target - clip.bounds.minY) > 0.5 else { return }
        clip.scroll(to: NSPoint(x: clip.bounds.minX, y: target))
        reflectScrolledClipView(clip)
    }
}

// MARK: - Reuse

extension NSTableView {
    /// Moves the code of every row on screen to `offset`. Only layers move:
    /// nothing is redrawn and no row lays out again.
    func pickyReviewApplyCodeOffset(_ offset: CGFloat) {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        enumerateAvailableRowViews { rowView, _ in
            (rowView.view(atColumn: 0) as? PickyReviewCodeHosting)?.setCodeOffset(offset)
        }
        CATransaction.commit()
    }

    /// Gives `rows` their new heights at once. A view-based table animates
    /// `noteHeightOfRows` by default, and a cell reloaded mid-animation already
    /// has its new height, so the row view's shrink is applied to it a second
    /// time and it ends up with none: its code disappears until a scroll
    /// rebuilds the row. Apple's documented way to turn the animation off is a
    /// zero-duration animation context.
    func pickyReviewNoteHeightsChanged(_ rows: IndexSet) {
        guard !rows.isEmpty else { return }
        NSAnimationContext.beginGrouping()
        NSAnimationContext.current.duration = 0
        NSAnimationContext.current.allowsImplicitAnimation = false
        noteHeightOfRows(withIndexesChanged: rows)
        NSAnimationContext.endGrouping()
    }

    func pickyReviewReuse<Cell: NSView>(_ identifier: String, make: () -> Cell) -> Cell {
        let id = NSUserInterfaceItemIdentifier(identifier)
        if let view = makeView(withIdentifier: id, owner: nil) as? Cell { return view }
        let view = make()
        view.identifier = id
        return view
    }
}
