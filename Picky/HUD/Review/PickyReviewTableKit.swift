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
    static let textOnAccent = NSColor.white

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
    static var code: NSFont { .monospacedSystemFont(ofSize: PickyHUDTypography.Size.supporting, weight: .regular) }
    static var lineNumber: NSFont { .monospacedSystemFont(ofSize: PickyHUDTypography.Size.meta, weight: .regular) }
    static var path: NSFont { .monospacedSystemFont(ofSize: PickyHUDTypography.Size.supporting, weight: .semibold) }
    static var metaMonospaced: NSFont { .monospacedSystemFont(ofSize: PickyHUDTypography.Size.meta, weight: .medium) }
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

    /// The part of this row the user can see, in this view's coordinates, for
    /// content pinned to the visible edges. AppKit hosts sticky (floating) rows
    /// outside the clip view, where `visibleRect` ignores horizontal scrolling
    /// and `enclosingScrollView` is nil, so measure against the clip area.
    var pinnedRect: NSRect {
        var ancestor = superview
        while let view = ancestor, !(view is NSScrollView) { ancestor = view.superview }
        guard let clip = (ancestor as? NSScrollView)?.contentView else { return visibleRect }
        let visible = convert(clip.bounds, from: clip)
        return NSRect(x: visible.minX, y: bounds.minY, width: visible.width, height: bounds.height)
    }
}

/// A drawn cell with clickable regions. Regions are recorded while drawing and
/// get the `surface.hover` state layer under the pointer.
class PickyReviewInteractiveCell: PickyReviewFlippedView {
    struct Region {
        let id: String
        let rect: NSRect
    }

    private(set) var regions: [Region] = []
    private(set) var hoveredRegionID: String?
    private var trackingArea: NSTrackingArea?

    func resetRegions() { regions = [] }

    func addRegion(_ id: String, _ rect: NSRect) {
        regions.append(Region(id: id, rect: rect))
    }

    func drawHoverBackground(for id: String, rect: NSRect) {
        guard hoveredRegionID == id else { return }
        PickyReviewPalette.surfaceHover.setFill()
        NSBezierPath(roundedRect: rect, xRadius: DS.CornerRadius.compact, yRadius: DS.CornerRadius.compact).fill()
    }

    func region(at point: NSPoint) -> String? {
        regions.last { $0.rect.contains(point) }?.id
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

    private func setHovered(_ id: String?) {
        guard id != hoveredRegionID else { return }
        hoveredRegionID = id
        needsDisplay = true
    }

    override func mouseDown(with event: NSEvent) {
        handleClick(region: region(at: convert(event.locationInWindow, from: nil)), event: event)
    }

    /// Override to act on clicks; `region` is nil outside every region.
    func handleClick(region: String?, event: NSEvent) {}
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

    /// The two halves of the visible width. Side-by-side content is pinned to
    /// the visible area, so these move with horizontal scrolling.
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
            let rects = Self.halfRects(visible: visibleRect, height: bounds.height)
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
        if isInDraftRange { drawRangeHighlight(in: NSRect(x: visibleRect.minX, y: 0, width: visibleRect.width, height: bounds.height)) }
    }

    override func drawSelection(in dirtyRect: NSRect) {
        if halves != nil, let side = (superview as? PickyReviewLineTableView)?.selectionSide {
            let rects = Self.halfRects(visible: visibleRect, height: bounds.height)
            drawRangeHighlight(in: side == .old ? rects.left : rects.right)
            return
        }
        drawRangeHighlight(in: NSRect(x: visibleRect.minX, y: 0, width: visibleRect.width, height: bounds.height))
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
}

// MARK: - Line table

/// One row per line. Clicking or dragging over lines selects a range and asks
/// for a comment editor on mouse-up; hovering a line shows the `+` affordance.
/// In the side-by-side layout the half under the pointer is the side.
final class PickyReviewLineTableView: NSTableView {
    /// The half a point (in table coordinates) falls in, or nil in single-column layouts.
    var sideAtPoint: (NSPoint) -> PickyReviewLineSide? = { _ in nil }
    /// Whether a row has a line on a side (nil side: single-column layouts).
    var isLineRow: (Int, PickyReviewLineSide?) -> Bool = { _, _ in false }
    /// Rows in different groups (files) never join one selection.
    var groupOfRow: (Int) -> String? = { _ in nil }
    var onLineRange: (([Int], PickyReviewLineSide?) -> Void)?
    var onHoverChange: ((_ previous: Int?, _ next: Int?) -> Void)?
    var onCancelDraft: (() -> Void)?
    var onCommentShortcut: (() -> Void)?
    private(set) var hoveredRow: Int?
    private(set) var hoveredSide: PickyReviewLineSide?
    /// The side of the current selection in the side-by-side layout.
    private(set) var selectionSide: PickyReviewLineSide?
    private var hoverArea: NSTrackingArea?

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let hoverArea { removeTrackingArea(hoverArea) }
        let area = NSTrackingArea(rect: .zero, options: [.mouseMoved, .mouseEnteredAndExited, .activeInKeyWindow, .inVisibleRect], owner: self)
        addTrackingArea(area)
        hoverArea = area
    }

    override func mouseMoved(with event: NSEvent) {
        super.mouseMoved(with: event)
        let point = convert(event.locationInWindow, from: nil)
        let side = sideAtPoint(point)
        setHovered(lineRow(at: point, side: side), side: side)
    }

    override func mouseExited(with event: NSEvent) {
        super.mouseExited(with: event)
        setHovered(nil, side: nil)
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
        guard let start = lineRow(at: point, side: side) else {
            super.mouseDown(with: event)
            return
        }
        window?.makeFirstResponder(self)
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

    override func keyDown(with event: NSEvent) {
        if event.keyCode == 53 {
            onCancelDraft?()
            return
        }
        // With Command, Control, or Option these keys belong to menus (Command-C is Copy).
        let menuModifiers = event.modifierFlags.intersection([.command, .control, .option])
        if menuModifiers.isEmpty, event.keyCode == 36 || event.charactersIgnoringModifiers == "c", !selectedRowIndexes.isEmpty {
            onCommentShortcut?()
            return
        }
        super.keyDown(with: event)
    }
}

// MARK: - Comment card

/// Where a comment card or the inline editor sits in its row.
enum PickyReviewCardPlacement: Equatable {
    /// At a fixed x in the row: the single-column diff and the file viewer.
    case fixed(leading: CGFloat)
    /// Under the code of one half, pinned to the visible width like the
    /// side-by-side rows themselves.
    case half(PickyReviewLineSide, inset: CGFloat)

    /// Card origin x (row coordinates) and width for a row's visible rect.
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

final class PickyReviewCommentCell: PickyReviewInteractiveCell {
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
        let frame = placement.frame(in: visibleRect)
        let width = frame.width
        let card = NSRect(x: frame.x, y: DS.Spacing.space1, width: width, height: bounds.height - DS.Spacing.space2)
        let path = NSBezierPath(roundedRect: card, xRadius: DS.CornerRadius.surface, yRadius: DS.CornerRadius.surface)
        PickyReviewPalette.surface.setFill()
        path.fill()
        (comment.isSent ? PickyReviewPalette.successText : PickyReviewPalette.separator).setStroke()
        path.lineWidth = 1
        path.stroke()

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
            for (id, key) in [("delete", "hud.review.comment.delete"), ("edit", "hud.review.comment.edit")] {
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
        if !comment.isSent { addRegion("card", card) }
    }

    override func handleClick(region: String?, event: NSEvent) {
        switch region {
        case "delete": onDelete?()
        case "edit": onEdit?()
        case "card" where event.clickCount == 2: onEdit?()
        default: break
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
        let visible = visibleRect.width > 0 ? visibleRect : bounds
        let frame = placement.frame(in: visible)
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
    }

    private func submit() { onSubmit?(textView.string) }
    @objc private func addPressed() { submit() }
    @objc private func cancelPressed() { onCancel?() }
}

// MARK: - Reuse

extension NSTableView {
    func pickyReviewReuse<Cell: NSView>(_ identifier: String, make: () -> Cell) -> Cell {
        let id = NSUserInterfaceItemIdentifier(identifier)
        if let view = makeView(withIdentifier: id, owner: nil) as? Cell { return view }
        let view = make()
        view.identifier = id
        return view
    }
}
