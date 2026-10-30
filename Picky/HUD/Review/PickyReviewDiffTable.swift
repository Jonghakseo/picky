//
//  PickyReviewDiffTable.swift
//  Picky
//
//  The changes viewer: every changed file in one continuous, virtualized
//  stream with sticky file headers. Large and generated files start
//  collapsed; clicking or dragging over lines opens an inline comment editor.
//

import AppKit
import SwiftUI

enum PickyReviewDiffGutter {
    static var numberWidth: CGFloat { PickyReviewMetrics.numberColumnWidth }
    static var markerX: CGFloat { numberWidth * 2 + DS.Spacing.space1 }
    static var textX: CGFloat { markerX + PickyReviewMetrics.markerWidth }
}

/// One half of a side-by-side row: a single line-number column, then code.
enum PickyReviewSplitGutter {
    static var numberWidth: CGFloat { PickyReviewMetrics.numberColumnWidth }
    static var markerX: CGFloat { numberWidth + DS.Spacing.space1 }
    static var textX: CGFloat { markerX + PickyReviewMetrics.markerWidth }
}

// MARK: - Cells

/// A single-column row: the gutter stays put, the code scrolls sideways.
final class PickyReviewDiffLineCell: PickyReviewFlippedView, PickyReviewCodeHosting {
    private var line: PickyReviewDiffLine?
    private let code = PickyReviewCodeView()
    var isHovered = false { didSet { if oldValue != isHovered { needsDisplay = true } } }
    var highlights: PickyReviewLineHighlights {
        get { code.content.highlights }
        set { code.content.highlights = newValue }
    }

    override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
        addSubview(code)
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not supported")
    }

    func configure(_ line: PickyReviewDiffLine, hovered: Bool, spans: [PickyReviewSyntaxSpan]?, emphasis: [NSRange], highlights: PickyReviewLineHighlights) {
        self.line = line
        code.content = PickyReviewCodeView.Content(
            text: line.text,
            spans: spans,
            emphasis: PickyReviewLineGlyphs.emphasis(emphasis, kind: line.kind),
            highlights: highlights
        )
        isHovered = hovered
        setAccessibilityElement(true)
        setAccessibilityRole(.staticText)
        setAccessibilityLabel(PickyReviewLineAccessibility.label(for: line))
        needsLayout = true
        needsDisplay = true
    }

    func setCodeOffset(_ offset: CGFloat) { code.setOffset(offset) }

    override func layout() {
        super.layout()
        let textX = PickyReviewDiffGutter.textX
        code.frame = NSRect(x: textX, y: 0, width: max(0, bounds.width - textX), height: bounds.height)
    }

    override func draw(_ dirtyRect: NSRect) {
        guard let line else { return }
        let numberAttributes: [NSAttributedString.Key: Any] = [.font: PickyReviewFonts.lineNumber, .foregroundColor: PickyReviewPalette.textTertiary]
        let codeFont = PickyReviewFonts.code
        let baseline = (bounds.height - PickyReviewMetrics.lineBoxHeight(codeFont)) / 2
        if line.oldNumber > 0 { drawNumber(line.oldNumber, maxX: PickyReviewDiffGutter.numberWidth, attributes: numberAttributes) }
        if line.newNumber > 0 { drawNumber(line.newNumber, maxX: PickyReviewDiffGutter.numberWidth * 2, attributes: numberAttributes) }
        if isHovered {
            PickyReviewLineGlyphs.drawCommentAffordance(at: NSPoint(x: PickyReviewDiffGutter.markerX, y: bounds.midY))
        } else if line.kind != .context {
            let marker = line.kind == .addition ? "+" : "\u{2212}"
            let color = line.kind == .addition ? PickyReviewPalette.successText : PickyReviewPalette.destructiveText
            (marker as NSString).draw(at: NSPoint(x: PickyReviewDiffGutter.markerX, y: baseline), withAttributes: [.font: codeFont, .foregroundColor: color])
        }
    }

    func setSpans(_ spans: [PickyReviewSyntaxSpan]?) {
        code.content.spans = spans
    }

    private func drawNumber(_ value: Int, maxX: CGFloat, attributes: [NSAttributedString.Key: Any]) {
        let text = String(value) as NSString
        let size = text.size(withAttributes: attributes)
        text.draw(at: NSPoint(x: maxX - size.width - DS.Spacing.space1, y: (bounds.height - size.height) / 2), withAttributes: attributes)
    }
}

/// Drawing shared by the diff and file line cells.
enum PickyReviewLineGlyphs {
    /// Action Blue `+` that marks a line as commentable under the pointer.
    static func drawCommentAffordance(at center: NSPoint) {
        let side = DS.Spacing.space4
        let circle = NSRect(x: center.x - DS.Spacing.space1, y: center.y - side / 2, width: side, height: side)
        PickyReviewPalette.accent.setFill()
        NSBezierPath(ovalIn: circle).fill()
        pickyReviewSymbol("plus", pointSize: side * 0.55, weight: .bold, color: PickyReviewPalette.textOnAccent)?
            .draw(in: circle.insetBy(dx: side * 0.22, dy: side * 0.22))
    }

    struct Emphasis: Equatable {
        let ranges: [NSRange]
        let color: NSColor
    }

    /// Changed words get the stronger tint of their line's kind.
    static func emphasis(_ ranges: [NSRange], kind: PickyReviewLineKind) -> Emphasis? {
        guard !ranges.isEmpty else { return nil }
        switch kind {
        case .addition: return Emphasis(ranges: ranges, color: PickyReviewPalette.additionEmphasis)
        case .deletion: return Emphasis(ranges: ranges, color: PickyReviewPalette.deletionEmphasis)
        case .context: return nil
        }
    }

    /// Draws one line of code with its syntax colors, changed-word tint, find
    /// matches, and selected text. Very long lines (minified bundles) are cut
    /// so a single row never lays out thousands of glyphs.
    static func drawCode(
        _ text: String,
        spans: [PickyReviewSyntaxSpan]?,
        emphasis: Emphasis? = nil,
        highlights: PickyReviewLineHighlights = PickyReviewLineHighlights(),
        at origin: NSPoint,
        rowHeight: CGFloat = 0
    ) {
        let string = codeString(text, spans: spans)
        let hasHighlights = emphasis != nil || highlights.selection != nil || !highlights.findMatches.isEmpty
        if hasHighlights, rowHeight > 0 {
            let line = CTLineCreateWithAttributedString(string)
            let drawn = drawnLength(text)
            // Ranges are in the line's text; past the cut they reach the end of the drawn ellipsis.
            func fill(_ range: NSRange, _ color: NSColor, minimumWidth: CGFloat = 0, extraWidth: CGFloat = 0) {
                let start = CTLineGetOffsetForStringIndex(line, min(range.location, drawn), nil)
                var end = NSMaxRange(range) > drawn
                    ? CGFloat(CTLineGetTypographicBounds(line, nil, nil, nil))
                    : CTLineGetOffsetForStringIndex(line, NSMaxRange(range), nil)
                end += extraWidth
                let width = max(minimumWidth, end - start)
                guard width > 0 else { return }
                color.setFill()
                NSRect(x: origin.x + start, y: 0, width: width, height: rowHeight).fill(using: .sourceOver)
            }
            if let emphasis {
                for range in emphasis.ranges where range.location < drawn && range.length > 0 {
                    fill(range, emphasis.color, minimumWidth: 1)
                }
            }
            for range in highlights.findMatches where range != highlights.currentFindMatch {
                fill(range, PickyReviewPalette.findMatch, minimumWidth: 1)
            }
            if let current = highlights.currentFindMatch {
                fill(current, PickyReviewPalette.findCurrentMatch, minimumWidth: 1)
            }
            if let selection = highlights.selection {
                // A selected line break shows as a sliver past the last character, like a text view.
                fill(
                    selection.range,
                    highlights.selectionIsActive ? PickyReviewPalette.textSelection : PickyReviewPalette.inactiveTextSelection,
                    extraWidth: selection.includesLineBreak ? PickyReviewMetrics.codeCharacterWidth / 2 : 0
                )
            }
        }
        string.draw(at: origin)
    }

    /// How wide `drawCode` draws `text`, the ellipsis of a cut line included.
    static func drawnWidth(_ text: String) -> CGFloat {
        let line = CTLineCreateWithAttributedString(codeString(text, spans: nil))
        return CGFloat(CTLineGetTypographicBounds(line, nil, nil, nil))
    }

    /// How many characters of `text` are drawn before a very long line is cut.
    static func drawnLength(_ text: String) -> Int {
        let nsText = text as NSString
        let limit = PickyReviewDiffRowBuilder.maxDrawnCharacters
        return nsText.length > limit ? nsText.rangeOfComposedCharacterSequence(at: limit).location : nsText.length
    }

    /// The caret offset (UTF-16) nearest to `x`, measured from where the text
    /// starts. A point on the cut of a very long line means its end.
    static func characterIndex(in text: String, atX x: CGFloat) -> Int {
        let length = (text as NSString).length
        guard length > 0, x > 0 else { return 0 }
        let line = CTLineCreateWithAttributedString(codeString(text, spans: nil))
        let index = CTLineGetStringIndexForPosition(line, CGPoint(x: x, y: 0))
        guard index != kCFNotFound, index <= drawnLength(text) else { return length }
        return min(index, length)
    }

    /// The x of the caret before `offset`, measured from where the text starts.
    static func caretX(in text: String, at offset: Int) -> CGFloat {
        let line = CTLineCreateWithAttributedString(codeString(text, spans: nil))
        guard offset <= drawnLength(text) else { return CGFloat(CTLineGetTypographicBounds(line, nil, nil, nil)) }
        return CTLineGetOffsetForStringIndex(line, offset, nil)
    }

    static func codeString(_ text: String, spans: [PickyReviewSyntaxSpan]?) -> NSAttributedString {
        let limit = PickyReviewDiffRowBuilder.maxDrawnCharacters
        let nsText = text as NSString
        var visible = text
        var colored = nsText.length
        if nsText.length > limit {
            colored = nsText.rangeOfComposedCharacterSequence(at: limit).location
            visible = nsText.substring(to: colored) + " \u{2026}"
        }
        let string = NSMutableAttributedString(
            string: visible,
            attributes: [.font: PickyReviewFonts.code, .foregroundColor: PickyReviewPalette.textBody]
        )
        for span in spans ?? [] {
            let range = NSIntersectionRange(span.range, NSRange(location: 0, length: colored))
            guard range.length > 0, let color = PickyReviewPalette.syntaxColors[span.token] else { continue }
            string.addAttribute(.foregroundColor, value: color, range: range)
        }
        return string
    }
}

enum PickyReviewLineAccessibility {
    /// An unchanged line on the left side is described by its old number.
    static func label(for line: PickyReviewDiffLine, side: PickyReviewLineSide) -> String {
        if line.kind == .context, side == .old {
            return L10n.t("hud.review.line.unchanged", Int64(line.oldNumber), line.text)
        }
        return label(for: line)
    }

    static func label(for line: PickyReviewDiffLine) -> String {
        switch line.kind {
        case .addition: L10n.t("hud.review.line.added", Int64(line.newNumber), line.text)
        case .deletion: L10n.t("hud.review.line.removed", Int64(line.oldNumber), line.text)
        case .context: L10n.t("hud.review.line.unchanged", Int64(line.newNumber), line.text)
        }
    }
}

/// A side-by-side row: the old line on the left, the new line on the right.
/// Gutters stay put; the code of both halves scrolls sideways together.
final class PickyReviewSplitLineCell: PickyReviewFlippedView, PickyReviewCodeHosting {
    struct Side {
        let line: PickyReviewDiffLine
        let spans: [PickyReviewSyntaxSpan]?
        let emphasis: [NSRange]
    }

    private var left: Side?
    private var right: Side?
    private let leftCode = PickyReviewCodeView()
    private let rightCode = PickyReviewCodeView()
    var hoveredSide: PickyReviewLineSide? { didSet { if oldValue != hoveredSide { needsDisplay = true } } }
    var leftHighlights: PickyReviewLineHighlights {
        get { leftCode.content.highlights }
        set { leftCode.content.highlights = newValue }
    }
    var rightHighlights: PickyReviewLineHighlights {
        get { rightCode.content.highlights }
        set { rightCode.content.highlights = newValue }
    }

    override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
        addSubview(leftCode)
        addSubview(rightCode)
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not supported")
    }

    func configure(left: Side?, right: Side?, hoveredSide: PickyReviewLineSide?, highlights: (left: PickyReviewLineHighlights, right: PickyReviewLineHighlights)) {
        self.left = left
        self.right = right
        self.hoveredSide = hoveredSide
        leftCode.content = Self.content(left, highlights: highlights.left)
        rightCode.content = Self.content(right, highlights: highlights.right)
        leftCode.isHidden = left == nil
        rightCode.isHidden = right == nil
        setAccessibilityElement(true)
        setAccessibilityRole(.staticText)
        let labels = [left.map { PickyReviewLineAccessibility.label(for: $0.line, side: .old) },
                      right.map { PickyReviewLineAccessibility.label(for: $0.line, side: .new) }]
        setAccessibilityLabel(labels.compactMap { $0 }.joined(separator: "; "))
        needsLayout = true
        needsDisplay = true
    }

    private static func content(_ side: Side?, highlights: PickyReviewLineHighlights) -> PickyReviewCodeView.Content {
        guard let side else { return PickyReviewCodeView.Content() }
        return PickyReviewCodeView.Content(
            text: side.line.text,
            spans: side.spans,
            emphasis: PickyReviewLineGlyphs.emphasis(side.emphasis, kind: side.line.kind),
            highlights: highlights
        )
    }

    func setSpans(left leftSpans: [PickyReviewSyntaxSpan]?, right rightSpans: [PickyReviewSyntaxSpan]?) {
        if let current = left { left = Side(line: current.line, spans: leftSpans, emphasis: current.emphasis) }
        if let current = right { right = Side(line: current.line, spans: rightSpans, emphasis: current.emphasis) }
        if left != nil { leftCode.content.spans = leftSpans }
        if right != nil { rightCode.content.spans = rightSpans }
    }

    func setCodeOffset(_ offset: CGFloat) {
        leftCode.setOffset(offset)
        rightCode.setOffset(offset)
    }

    override func layout() {
        super.layout()
        let halves = PickyReviewRowView.halfRects(visible: bounds, height: bounds.height)
        let textX = PickyReviewSplitGutter.textX
        leftCode.frame = NSRect(x: halves.left.minX + textX, y: 0, width: max(0, halves.left.width - textX), height: bounds.height)
        rightCode.frame = NSRect(x: halves.right.minX + textX, y: 0, width: max(0, halves.right.width - textX), height: bounds.height)
    }

    override func draw(_ dirtyRect: NSRect) {
        let halves = PickyReviewRowView.halfRects(visible: bounds, height: bounds.height)
        if let left { drawGutter(left, side: .old, in: halves.left) }
        if let right { drawGutter(right, side: .new, in: halves.right) }
    }

    private func drawGutter(_ content: Side, side: PickyReviewLineSide, in half: NSRect) {
        let line = content.line
        let codeFont = PickyReviewFonts.code
        let baseline = (bounds.height - PickyReviewMetrics.lineBoxHeight(codeFont)) / 2
        let numberAttributes: [NSAttributedString.Key: Any] = [.font: PickyReviewFonts.lineNumber, .foregroundColor: PickyReviewPalette.textTertiary]
        let number = String(side == .old ? line.oldNumber : line.newNumber) as NSString
        let size = number.size(withAttributes: numberAttributes)
        number.draw(at: NSPoint(x: half.minX + PickyReviewSplitGutter.numberWidth - size.width - DS.Spacing.space1, y: (bounds.height - size.height) / 2), withAttributes: numberAttributes)
        if hoveredSide == side {
            PickyReviewLineGlyphs.drawCommentAffordance(at: NSPoint(x: half.minX + PickyReviewSplitGutter.markerX, y: bounds.midY))
        } else if line.kind != .context {
            let marker = line.kind == .addition ? "+" : "\u{2212}"
            let color = line.kind == .addition ? PickyReviewPalette.successText : PickyReviewPalette.destructiveText
            (marker as NSString).draw(at: NSPoint(x: half.minX + PickyReviewSplitGutter.markerX, y: baseline), withAttributes: [.font: codeFont, .foregroundColor: color])
        }
    }
}

final class PickyReviewHunkCell: PickyReviewFlippedView {
    private var header = ""

    func configure(_ header: String) {
        self.header = header
        needsDisplay = true
    }

    override func draw(_ dirtyRect: NSRect) {
        let font = PickyReviewFonts.code
        let y = (bounds.height - PickyReviewMetrics.lineBoxHeight(font)) / 2
        pickyReviewSymbol("ellipsis", pointSize: PickyHUDTypography.Size.meta, color: PickyReviewPalette.textTertiary)?
            .draw(in: NSRect(x: PickyReviewDiffGutter.numberWidth - DS.Spacing.space2, y: bounds.midY - 3, width: DS.Spacing.space4, height: 6))
        (header as NSString).draw(at: NSPoint(x: PickyReviewDiffGutter.textX, y: y), withAttributes: [.font: font, .foregroundColor: PickyReviewPalette.textTertiary])
    }
}

final class PickyReviewFileHeaderCell: PickyReviewInteractiveCell {
    private var file: PickyReviewFileDiff?
    private var isCollapsed = false
    private var isViewed = false
    private var commentCount = 0
    var onToggleCollapsed: (() -> Void)?
    var onToggleViewed: (() -> Void)?
    var onOpenFile: (() -> Void)?
    /// Builds the right-click menu (open in the default app, Finder, copy path).
    var makeContextMenu: (() -> NSMenu?)?

    override func menu(for event: NSEvent) -> NSMenu? {
        makeContextMenu?() ?? super.menu(for: event)
    }

    func configure(file: PickyReviewFileDiff, collapsed: Bool, viewed: Bool, comments: Int) {
        self.file = file
        isCollapsed = collapsed
        isViewed = viewed
        commentCount = comments
        setAccessibilityElement(true)
        setAccessibilityRole(.button)
        setAccessibilityLabel(file.path)
        setAccessibilityValue(L10n.t(collapsed ? "hud.review.file.collapsed" : "hud.review.file.expanded"))
        // The header shortens long paths from the front; the tooltip has the whole path.
        toolTip = file.previousPath.map { "\($0) \u{2192} \(file.path)" } ?? file.path
        needsDisplay = true
    }

    override func draw(_ dirtyRect: NSRect) {
        resetRegions()
        guard let file else { return }
        let midY = bounds.midY
        let left = bounds.minX + DS.Spacing.space3
        var right = bounds.maxX - DS.Spacing.space3

        pickyReviewSymbol(isCollapsed ? "chevron.right" : "chevron.down", pointSize: PickyHUDTypography.Size.meta, weight: .semibold, color: PickyReviewPalette.textSecondary)?
            .draw(in: NSRect(x: left, y: midY - 5, width: 10, height: 10))
        pickyReviewSymbol(PickyReviewStatusSymbol.name(file.status), pointSize: PickyHUDTypography.Size.supporting, color: PickyReviewPalette.statusText(file.status))?
            .draw(in: NSRect(x: left + DS.Spacing.space4, y: midY - 7, width: 14, height: 14))

        // Viewed checkbox, pinned to the trailing edge like a code host.
        let viewedLabel = NSAttributedString(
            string: L10n.t("hud.review.viewed"),
            attributes: [.font: PickyReviewFonts.label, .foregroundColor: PickyReviewPalette.textSecondary]
        )
        let viewedRect = NSRect(x: right - viewedLabel.size().width - DS.Spacing.space6 - DS.Spacing.space1, y: midY - 11, width: viewedLabel.size().width + DS.Spacing.space6 + DS.Spacing.space1, height: 22)
        drawHoverBackground(for: "viewed", rect: viewedRect)
        let box = NSRect(x: viewedRect.minX + DS.Spacing.space1, y: midY - 7, width: 14, height: 14)
        let boxPath = NSBezierPath(roundedRect: box, xRadius: 3.5, yRadius: 3.5)
        if isViewed {
            PickyReviewPalette.successFill.setFill()
            boxPath.fill()
            pickyReviewSymbol("checkmark", pointSize: 9, weight: .bold, color: PickyReviewPalette.textOnAccent)?.draw(in: box.insetBy(dx: 2.5, dy: 3))
        } else {
            PickyReviewPalette.separatorStrong.setStroke()
            boxPath.lineWidth = 1
            boxPath.stroke()
        }
        viewedLabel.draw(at: NSPoint(x: box.maxX + DS.Spacing.space1 + 2, y: midY - viewedLabel.size().height / 2))
        addRegion("viewed", viewedRect)
        right = viewedRect.minX - DS.Spacing.space2

        // Open the whole file in the file viewer.
        if !file.isBinary, file.status != .deleted {
            let openRect = NSRect(x: right - 24, y: midY - 12, width: 24, height: 24)
            drawHoverBackground(for: "open", rect: openRect)
            pickyReviewSymbol("doc.text", pointSize: PickyHUDTypography.Size.supporting, color: PickyReviewPalette.textSecondary)?
                .draw(in: openRect.insetBy(dx: 5, dy: 5))
            addRegion("open", openRect)
            right = openRect.minX - DS.Spacing.space2
        }

        let counts = NSMutableAttributedString(
            string: "+\(file.additions.formatted())",
            attributes: [.font: PickyReviewFonts.metaMonospaced, .foregroundColor: PickyReviewPalette.successText]
        )
        counts.append(NSAttributedString(
            string: " \u{2212}\(file.deletions.formatted())",
            attributes: [.font: PickyReviewFonts.metaMonospaced, .foregroundColor: PickyReviewPalette.destructiveText]
        ))
        right -= counts.size().width
        counts.draw(at: NSPoint(x: right, y: midY - counts.size().height / 2))

        if commentCount > 0 {
            let badge = NSAttributedString(
                string: "\(commentCount)",
                attributes: [.font: PickyReviewFonts.metaMonospaced, .foregroundColor: PickyReviewPalette.textSecondary]
            )
            right -= DS.Spacing.space3 + badge.size().width
            badge.draw(at: NSPoint(x: right, y: midY - badge.size().height / 2))
            right -= 14
            pickyReviewSymbol("text.bubble", pointSize: PickyHUDTypography.Size.meta, color: PickyReviewPalette.textSecondary)?
                .draw(in: NSRect(x: right, y: midY - 6, width: 12, height: 12))
        }
        if PickyReviewCollapsePolicy.isGenerated(path: file.path) {
            let tag = NSAttributedString(
                string: L10n.t("hud.review.generatedTag"),
                attributes: [.font: PickyReviewFonts.meta, .foregroundColor: PickyReviewPalette.textTertiary]
            )
            right -= DS.Spacing.space3 + tag.size().width
            tag.draw(at: NSPoint(x: right, y: midY - tag.size().height / 2))
        }

        let pathX = left + DS.Spacing.space4 + 14 + DS.Spacing.space2
        let style = NSMutableParagraphStyle()
        style.lineBreakMode = .byTruncatingHead
        var title = file.path
        if let previous = file.previousPath { title = "\(previous) \u{2192} \(file.path)" }
        let pathFont = PickyReviewFonts.path
        let pathHeight = ceil(PickyReviewMetrics.lineBoxHeight(pathFont))
        (title as NSString).draw(
            with: NSRect(x: pathX, y: midY - pathHeight / 2, width: max(40, right - pathX - DS.Spacing.space3), height: pathHeight),
            options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine],
            attributes: [
                .font: pathFont,
                .foregroundColor: isViewed ? PickyReviewPalette.textTertiary : PickyReviewPalette.textPrimary,
                .paragraphStyle: style,
            ]
        )
    }

    override func handleClick(region: String?, event: NSEvent) {
        switch region {
        case "viewed": onToggleViewed?()
        case "open": onOpenFile?()
        default: onToggleCollapsed?()
        }
    }
}

enum PickyReviewStatusSymbol {
    static func name(_ status: PickyReviewFileStatus) -> String {
        switch status {
        case .added: "plus.circle"
        case .deleted: "minus.circle"
        case .renamed: "arrow.right.circle"
        case .modified: "plusminus.circle"
        }
    }
}

/// Body row of a file that shows no lines. Uses the hunk-row grammar: icon in
/// the gutter, text on the code column, action on the header's trailing edge.
final class PickyReviewNoticeCell: PickyReviewInteractiveCell {
    private var message = ""
    private var detail = ""
    private var isExpandable = false
    var onExpand: (() -> Void)?

    func configure(message: String, detail: String, expandable: Bool) {
        self.message = message
        self.detail = detail
        isExpandable = expandable
        setAccessibilityElement(true)
        setAccessibilityRole(expandable ? .button : .staticText)
        setAccessibilityLabel("\(message), \(detail)")
        needsDisplay = true
    }

    override func draw(_ dirtyRect: NSRect) {
        resetRegions()
        let midY = bounds.midY
        pickyReviewSymbol(isExpandable ? "arrow.up.and.down.text.horizontal" : "doc.badge.ellipsis", pointSize: PickyHUDTypography.Size.supporting, color: PickyReviewPalette.textTertiary)?
            .draw(in: NSRect(x: PickyReviewDiffGutter.numberWidth - DS.Spacing.space2, y: midY - 7, width: 16, height: 14))
        let text = NSMutableAttributedString(string: message, attributes: [.font: PickyReviewFonts.label, .foregroundColor: PickyReviewPalette.textSecondary])
        if !detail.isEmpty {
            text.append(NSAttributedString(string: "  \u{00B7}  \(detail)", attributes: [.font: PickyReviewFonts.meta, .foregroundColor: PickyReviewPalette.textTertiary]))
        }
        text.draw(at: NSPoint(x: PickyReviewDiffGutter.textX, y: midY - text.size().height / 2))

        if isExpandable {
            let title = NSAttributedString(string: L10n.t("hud.review.expand"), attributes: [.font: PickyReviewFonts.label, .foregroundColor: PickyReviewPalette.textPrimary])
            let width = title.size().width + DS.Spacing.space8
            let button = NSRect(x: bounds.maxX - DS.Spacing.space3 - width, y: midY - 11, width: width, height: 22)
            let path = NSBezierPath(roundedRect: button, xRadius: DS.CornerRadius.compact, yRadius: DS.CornerRadius.compact)
            (hoveredRegionID == "expand" ? PickyReviewPalette.surfaceHover : PickyReviewPalette.surface).setFill()
            path.fill()
            PickyReviewPalette.separatorStrong.setStroke()
            path.lineWidth = 1
            path.stroke()
            pickyReviewSymbol("chevron.down", pointSize: 9, weight: .semibold, color: PickyReviewPalette.textSecondary)?
                .draw(in: NSRect(x: button.minX + DS.Spacing.space3, y: midY - 4, width: 10, height: 8))
            title.draw(at: NSPoint(x: button.minX + DS.Spacing.space3 + 14, y: midY - title.size().height / 2))
            addRegion("expand", button)
        }
        PickyReviewPalette.separator.setFill()
        NSRect(x: dirtyRect.minX, y: bounds.maxY - 1, width: dirtyRect.width, height: 1).fill()
    }

    override func handleClick(region: String?, event: NSEvent) {
        if isExpandable { onExpand?() }
    }
}

// MARK: - Controller

@MainActor
final class PickyReviewDiffTableController: NSObject, NSTableViewDataSource, NSTableViewDelegate {
    let store: PickyReviewStore
    let scrollView = NSScrollView()
    let tableView = PickyReviewLineTableView()
    let codeScroll = PickyReviewCodeScroll()
    private(set) lazy var viewport = PickyReviewCodeViewport(scrollView: scrollView, codeScroll: codeScroll)
    private let column = NSTableColumn(identifier: NSUserInterfaceItemIdentifier("diff"))
    private var renderedVersion = -1
    private var renderedFontScale: CGFloat = 0
    private var renderedLocale = ""
    private var handledScrollToken = 0
    private var languageByFile: [Int: PickyReviewSyntaxLanguage?] = [:]
    private var partnersByHunk: [PickyReviewHunkRef: [Int: Int]] = [:]
    private var emphasisByLine: [PickyReviewLineRef: [NSRange]] = [:]
    private var hasRestoredScroll = false
    private var renderedScope: PickyReviewScope?
    private var renderedLayout: PickyReviewDiffLayout?
    private var renderedFindVersion = -1
    private var handledRevealToken: Int
    /// A find match to bring into view once its rows exist (its file was collapsed).
    private var pendingReveal: PickyReviewFindModel.Match?

    /// A row the reviewer is reading and how far below the top of the view it sits.
    private struct ScrollAnchor {
        let row: PickyReviewDiffRow
        let file: Int?
        let offset: CGFloat
    }
    private var rowByKeyCache: [PickyReviewTextLineKey: Int]?
    /// True while SwiftUI applies an update. Scrolling in it must not publish
    /// store state; the update's async pass sets the current file instead.
    private var isApplyingUpdate = false

    /// The rows and everything they index into, as of the last `reloadData()`.
    private var snapshot = PickyReviewDiffSnapshot()

    private var isSplit: Bool { snapshot.layout == .split }

    /// The store generation of the window showing this table (nil outside a
    /// review window). Once the window closes, a newer one owns the store and
    /// this table neither redraws from it nor writes the reading position.
    var viewerGeneration: Int?
    private var isCurrentViewer: Bool { viewerGeneration.map { $0 == store.viewerGeneration } ?? true }

    init(store: PickyReviewStore) {
        self.store = store
        handledRevealToken = store.find.revealToken
        super.init()
        column.width = 1_200
        tableView.addTableColumn(column)
        tableView.headerView = nil
        tableView.style = .plain
        tableView.intercellSpacing = .zero
        tableView.gridStyleMask = []
        tableView.backgroundColor = PickyReviewPalette.surface
        tableView.floatsGroupRows = true
        tableView.allowsMultipleSelection = true
        tableView.allowsEmptySelection = true
        tableView.columnAutoresizingStyle = .noColumnAutoresizing
        tableView.selectionHighlightStyle = .regular
        tableView.dataSource = self
        tableView.delegate = self
        tableView.codeScroll = codeScroll
        tableView.sideAtPoint = { [weak self] point in
            guard let self, self.isSplit else { return nil }
            let halves = PickyReviewRowView.halfRects(visible: self.tableView.bounds, height: 0)
            return point.x < halves.right.minX ? .old : .new
        }
        tableView.isLineRow = { [weak self] row, side in
            guard let self, row >= 0, row < self.snapshot.rows.count else { return false }
            switch self.snapshot.rows[row] {
            case .line: return side == nil
            case .splitLine(let ref):
                switch side {
                case .old: return ref.left != nil
                case .new: return ref.right != nil
                case nil: return false
                }
            default: return false
            }
        }
        tableView.groupOfRow = { [weak self] row in
            guard let self, row >= 0, row < self.snapshot.rows.count else { return nil }
            switch self.snapshot.rows[row] {
            case .line(let ref): return self.snapshot.files[ref.file].path
            case .splitLine(let ref): return self.snapshot.files[ref.file].path
            default: return nil
            }
        }
        tableView.selectableLine = { [weak self] row, side in self?.selectableLine(row: row, side: side) }
        tableView.onTextSelectionChange = { [weak self] in
            guard let self else { return }
            self.refreshLineHighlights()
            self.store.find.selectionSeed = self.tableView.singleLineSelectedText
        }
        tableView.onLineRange = { [weak self] rows, side in self?.openDraft(rows: rows, side: side) }
        tableView.onCommentShortcut = { [weak self] in
            guard let self else { return }
            self.openDraft(rows: Array(self.tableView.selectedRowIndexes), side: self.isSplit ? self.tableView.selectionSide ?? .new : nil)
        }
        tableView.onCancelDraft = { [weak self] in self?.store.cancelDraft() }
        tableView.onHoverChange = { [weak self] previous, next in
            guard let self else { return }
            for row in [previous, next].compactMap({ $0 }) where row < self.snapshot.rows.count {
                let cell = self.tableView.view(atColumn: 0, row: row, makeIfNecessary: false)
                (cell as? PickyReviewDiffLineCell)?.isHovered = row == next
                (cell as? PickyReviewSplitLineCell)?.hoveredSide = row == next ? self.tableView.hoveredSide : nil
            }
        }
        scrollView.documentView = tableView
        scrollView.hasVerticalScroller = true
        scrollView.autohidesScrollers = true
        scrollView.drawsBackground = true
        scrollView.backgroundColor = PickyReviewPalette.surface
        scrollView.contentView.postsBoundsChangedNotifications = true
        scrollView.contentView.postsFrameChangedNotifications = true
        NotificationCenter.default.addObserver(self, selector: #selector(clipBoundsChanged), name: NSView.boundsDidChangeNotification, object: scrollView.contentView)
        NotificationCenter.default.addObserver(self, selector: #selector(clipFrameChanged), name: NSView.frameDidChangeNotification, object: scrollView.contentView)
        codeScroll.observe { [weak self] _ in self?.codeOffsetChanged() }
    }

    func sync(fontScale: CGFloat, locale: String) {
        guard isCurrentViewer else { return }
        // Set here, not in init: a closed window still building tables must
        // not take the colors meant for the open one.
        store.syntax.onHunkReady = { [weak self] key in self?.applySyntax(hunkKey: key) }
        isApplyingUpdate = true
        defer { isApplyingUpdate = false }
        if store.diffRowsVersion != renderedVersion || fontScale != renderedFontScale || locale != renderedLocale {
            // What the reviewer is reading stays where it is while rows around it
            // change: an editor opening, a comment added, a file above collapsing.
            let next = store.diffSnapshot
            let anchor = next.files == snapshot.files && next.layout == snapshot.layout && next.scope == snapshot.scope
                && store.diffScrollRequest == nil ? captureAnchor() : nil
            renderedVersion = store.diffRowsVersion
            renderedFontScale = fontScale
            renderedLocale = locale
            let previous = snapshot
            snapshot = store.diffSnapshot
            rowByKeyCache = nil
            // Selected text follows its lines to their new rows; other content ends it.
            if snapshot.files != previous.files || snapshot.layout != previous.layout {
                tableView.clearTextSelection()
            } else {
                tableView.remapTextSelection { self.row(for: $0) }
            }
            renderedFindVersion = store.find.version
            languageByFile = [:]
            partnersByHunk = [:]
            emphasisByLine = [:]
            tableView.setAccessibilityLabel(L10n.t("hud.review.changes.accessibilityLabel"))
            let scope = snapshot.scope
            let scopeChanged = renderedScope != nil && scope != renderedScope
            renderedScope = scope
            let layoutChanged = renderedLayout != nil && snapshot.layout != renderedLayout
            renderedLayout = snapshot.layout
            tableView.deselectAll(nil)
            updateColumnWidth()
            tableView.reloadData()
            if let anchor { restore(anchor) }
            DispatchQueue.main.async { [weak self] in
                guard let self, self.isCurrentViewer else { return }
                // AppKit may settle the new rows after this pass; hold the anchor again.
                if let anchor { self.restore(anchor) }
                if scopeChanged || layoutChanged, self.store.diffScrollRequest == nil {
                    // Another scope or layout is another list; an old offset lands mid-list.
                    self.hasRestoredScroll = true
                    self.scrollView.contentView.scroll(to: .zero)
                    self.scrollView.reflectScrolledClipView(self.scrollView.contentView)
                    self.codeScroll.setOffset(0)
                } else if self.store.diffScrollRequest == nil {
                    self.restoreScrollOnce()
                }
                self.hasRestoredScroll = true
                self.focusDraftIfNeeded()
                self.updateCurrentPath()
                self.revealPendingMatch()
            }
        }
        if store.find.version != renderedFindVersion {
            renderedFindVersion = store.find.version
            refreshLineHighlights()
        }
        if store.find.revealToken != handledRevealToken {
            handledRevealToken = store.find.revealToken
            if let match = store.find.currentMatch {
                pendingReveal = match
                DispatchQueue.main.async { [weak self] in self?.revealPendingMatch() }
            }
        }
        if let request = store.diffScrollRequest, request.token != handledScrollToken {
            handledScrollToken = request.token
            DispatchQueue.main.async { [weak self] in
                guard let self, self.isCurrentViewer else { return }
                self.hasRestoredScroll = true
                self.scroll(to: request)
                self.store.consumeScrollRequest(token: request.token)
            }
        }
    }

    /// The Changes view is rebuilt when the user comes back from Files; put the
    /// diff back where it was instead of jumping to the top. `x` is the code's
    /// sideways offset, `y` the scroll view's.
    private func restoreScrollOnce() {
        guard !hasRestoredScroll else { return }
        hasRestoredScroll = true
        guard let offset = store.diffScrollOffset else { return }
        scrollView.contentView.scroll(to: NSPoint(x: 0, y: offset.y))
        scrollView.reflectScrolledClipView(scrollView.contentView)
        codeScroll.setOffset(offset.x)
    }

    /// The table is exactly as wide as the viewer; only the code scrolls sideways.
    private func updateColumnWidth() {
        let visible = scrollView.contentSize.width
        column.width = visible
        let codeWidth = CGFloat(snapshot.maxLineLength + 4) * PickyReviewMetrics.codeCharacterWidth
        // Side by side, the left half is the narrower one: its code sets how far to scroll.
        let codeArea = isSplit
            ? PickyReviewRowView.halfRects(visible: NSRect(x: 0, y: 0, width: visible, height: 0), height: 0).left.width - PickyReviewSplitGutter.textX
            : visible - PickyReviewDiffGutter.textX
        codeScroll.setExtent(contentWidth: codeWidth + PickyReviewMetrics.trailingInset, visibleWidth: max(0, codeArea))
    }

    private func codeOffsetChanged() {
        tableView.pickyReviewApplyCodeOffset(codeScroll.offset)
        if hasRestoredScroll, isCurrentViewer { store.diffScrollOffset = CGPoint(x: codeScroll.offset, y: scrollView.contentView.bounds.minY) }
    }

    private func scroll(to request: PickyReviewStore.ScrollRequest) {
        guard let fileIndex = snapshot.files.firstIndex(where: { $0.path == request.path }),
              let headerRow = snapshot.headerRowByFile[fileIndex] else { return }
        var target = headerRow
        if let line = request.line {
            rows: for row in headerRow..<snapshot.rows.count {
                let candidate: PickyReviewDiffLine?
                switch snapshot.rows[row] {
                case .line(let ref):
                    candidate = snapshot.files[ref.file].hunks[ref.hunk].lines[ref.line]
                case .splitLine(let ref):
                    candidate = ref.right.map { snapshot.files[ref.file].hunks[ref.hunk].lines[$0] }
                case .fileHeader(let file) where file != fileIndex:
                    break rows
                default:
                    candidate = nil
                }
                if let candidate, candidate.kind != .deletion, candidate.newNumber >= line {
                    target = row
                    break
                }
            }
        }
        let offset = target == headerRow ? 0 : PickyReviewMetrics.fileHeaderHeight + PickyReviewMetrics.lineHeight * 2
        let y = max(0, tableView.rect(ofRow: target).minY - offset)
        scrollView.contentView.scroll(to: NSPoint(x: 0, y: y))
        scrollView.reflectScrolledClipView(scrollView.contentView)
        codeScroll.setOffset(0)
        store.currentDiffPath = request.path
    }

    private func focusDraftIfNeeded() {
        guard store.pendingDraftFocus, snapshot.draft?.origin == .changes else { return }
        store.pendingDraftFocus = false
        guard let row = snapshot.rows.firstIndex(of: .draft) else { return }
        let reveal = store.pendingDraftReveal
        if let y = reveal.scrollY(editor: tableView.rect(ofRow: row), visible: scrollView.contentView.bounds, topInset: PickyReviewMetrics.fileHeaderHeight) {
            scrollView.pickyReviewScroll(toY: y)
        }
        (tableView.view(atColumn: 0, row: row, makeIfNecessary: true) as? PickyReviewDraftCell)?.focus()
    }

    /// The first row under the sticky header that keeps its identity across a
    /// rebuild over the same files (comments and the editor are passed over).
    private func captureAnchor() -> ScrollAnchor? {
        guard hasRestoredScroll, !snapshot.rows.isEmpty else { return nil }
        let visible = scrollView.contentView.bounds
        var row = max(0, tableView.row(at: NSPoint(x: visible.minX + 1, y: visible.minY + PickyReviewMetrics.fileHeaderHeight + 1)))
        while row < snapshot.rows.count {
            switch snapshot.rows[row] {
            case .comment, .draft:
                row += 1
            default:
                return ScrollAnchor(row: snapshot.rows[row], file: fileIndex(ofRow: row), offset: tableView.rect(ofRow: row).minY - visible.minY)
            }
        }
        return nil
    }

    private func restore(_ anchor: ScrollAnchor) {
        if let row = snapshot.rows.firstIndex(of: anchor.row) {
            scrollView.pickyReviewScroll(toY: tableView.rect(ofRow: row).minY - anchor.offset)
        } else if let file = anchor.file, let header = snapshot.headerRowByFile[file] {
            // The line went away with its file (collapsed, marked viewed): the file's header takes the top.
            scrollView.pickyReviewScroll(toY: tableView.rect(ofRow: header).minY)
        }
    }

    @objc private func clipFrameChanged() {
        updateColumnWidth()
        let commentRows = IndexSet(snapshot.rows.indices.filter {
            if case .comment = snapshot.rows[$0] { return true }
            return false
        })
        if !commentRows.isEmpty { tableView.noteHeightOfRows(withIndexesChanged: commentRows) }
    }

    @objc private func clipBoundsChanged() {
        guard isCurrentViewer else { return }
        let clip = scrollView.contentView.bounds
        if hasRestoredScroll { store.diffScrollOffset = CGPoint(x: codeScroll.offset, y: clip.minY) }
        if !isApplyingUpdate { updateCurrentPath() }
    }

    private func updateCurrentPath() {
        let bounds = scrollView.contentView.bounds
        let row = tableView.row(at: NSPoint(x: bounds.minX + 1, y: bounds.minY + PickyReviewMetrics.fileHeaderHeight + 1))
        guard row >= 0, row < snapshot.rows.count, let fileIndex = fileIndex(ofRow: row) else { return }
        let path = snapshot.files[fileIndex].path
        if store.currentDiffPath != path { store.currentDiffPath = path }
    }

    private func fileIndex(ofRow row: Int) -> Int? {
        switch snapshot.rows[row] {
        case .fileHeader(let file), .notice(let file), .truncatedNotice(let file), .hunkHeader(let file, _), .fileGap(let file): return file
        case .line(let ref): return ref.file
        case .splitLine(let ref): return ref.file
        case .comment(let index):
            let path = snapshot.comments[index].anchor.path
            return snapshot.files.firstIndex { $0.path == path }
        case .draft:
            let path = snapshot.draft?.anchor.path
            return snapshot.files.firstIndex { $0.path == path }
        }
    }

    /// Turns the selected rows into a comment anchor and opens the editor
    /// under the last selected line. `side` is the half the selection started
    /// in (side-by-side layout) or nil (single column). The anchor keeps to the
    /// first selected hunk: the lines between hunks are hidden, so a range
    /// across them would include lines the reviewer never saw.
    private func openDraft(rows: [Int], side: PickyReviewLineSide?) {
        var fileIndex: Int?
        var hunkIndex: Int?
        var lines: [PickyReviewDiffLine] = []
        for row in rows.sorted() where row < snapshot.rows.count {
            let entry: (file: Int, hunk: Int, line: Int)?
            switch snapshot.rows[row] {
            case .line(let ref) where side == nil:
                entry = (ref.file, ref.hunk, ref.line)
            case .splitLine(let ref):
                entry = (side == .old ? ref.left : ref.right).map { (ref.file, ref.hunk, $0) }
            default:
                entry = nil
            }
            guard let entry, entry.file == (fileIndex ?? entry.file), entry.hunk == (hunkIndex ?? entry.hunk) else { continue }
            fileIndex = entry.file
            hunkIndex = entry.hunk
            lines.append(snapshot.files[entry.file].hunks[entry.hunk].lines[entry.line])
        }
        tableView.deselectAll(nil)
        guard let fileIndex, !lines.isEmpty else { return }
        let file = snapshot.files[fileIndex]
        let path = file.path
        let anchor = side.map { PickyReviewDraftAnchor.anchor(path: path, previousPath: file.previousPath, lines: lines, side: $0) }
            ?? PickyReviewDraftAnchor.anchor(path: path, previousPath: file.previousPath, lines: lines)
        guard let anchor else { return }
        let excerpt = lines.prefix(3).map { $0.text.trimmingCharacters(in: .whitespaces) }.joined(separator: "\n")
        if !store.beginDraft(anchor: anchor, excerpt: excerpt, origin: .changes) {
            NSSound.beep()
            store.pendingDraftFocus = true
            store.pendingDraftReveal = .whole
            focusDraftIfNeeded()
        }
    }

    // MARK: Text selection and find

    /// The code a row shows on a side, and where it is drawn: its code area
    /// stays put while the text moves left by the code offset.
    private func selectableLine(row: Int, side: PickyReviewLineSide?) -> PickyReviewSelectableLine? {
        guard row >= 0, row < snapshot.rows.count else { return nil }
        switch snapshot.rows[row] {
        case .line(let ref) where side == nil:
            return PickyReviewSelectableLine(
                key: .diff(file: ref.file, hunk: ref.hunk, line: ref.line, side: nil),
                text: snapshot.files[ref.file].hunks[ref.hunk].lines[ref.line].text,
                textX: PickyReviewDiffGutter.textX - codeScroll.offset,
                codeMinX: PickyReviewDiffGutter.textX,
                codeMaxX: tableView.bounds.maxX
            )
        case .splitLine(let ref):
            guard let side, let index = side == .old ? ref.left : ref.right else { return nil }
            let halves = PickyReviewRowView.halfRects(visible: tableView.bounds, height: 0)
            let half = side == .old ? halves.left : halves.right
            return PickyReviewSelectableLine(
                key: .diff(file: ref.file, hunk: ref.hunk, line: index, side: side),
                text: snapshot.files[ref.file].hunks[ref.hunk].lines[index].text,
                textX: half.minX + PickyReviewSplitGutter.textX - codeScroll.offset,
                codeMinX: half.minX + PickyReviewSplitGutter.textX,
                codeMaxX: half.maxX
            )
        default:
            return nil
        }
    }

    private func row(for key: PickyReviewTextLineKey) -> Int? {
        if rowByKeyCache == nil {
            var rows: [PickyReviewTextLineKey: Int] = [:]
            for (row, item) in snapshot.rows.enumerated() {
                switch item {
                case .line(let ref):
                    rows[.diff(file: ref.file, hunk: ref.hunk, line: ref.line, side: nil)] = row
                case .splitLine(let ref):
                    if let left = ref.left { rows[.diff(file: ref.file, hunk: ref.hunk, line: left, side: .old)] = row }
                    if let right = ref.right { rows[.diff(file: ref.file, hunk: ref.hunk, line: right, side: .new)] = row }
                default:
                    break
                }
            }
            rowByKeyCache = rows
        }
        return rowByKeyCache?[key]
    }

    private func highlights(row: Int, key: PickyReviewTextLineKey, side: PickyReviewLineSide?, text: String) -> PickyReviewLineHighlights {
        var value = PickyReviewLineHighlights()
        if let selection = tableView.textSelection, selection.side == side {
            value.selection = selection.selection(inRow: row, length: (text as NSString).length)
            value.selectionIsActive = tableView.isTextSelectionActive
        }
        value.findMatches = store.find.ranges(for: key)
        value.currentFindMatch = store.find.currentRange(for: key)
        return value
    }

    private func splitHighlights(row: Int, ref: PickyReviewSplitRef) -> (left: PickyReviewLineHighlights, right: PickyReviewLineHighlights) {
        let lines = snapshot.files[ref.file].hunks[ref.hunk].lines
        func side(_ index: Int?, _ side: PickyReviewLineSide) -> PickyReviewLineHighlights {
            guard let index else { return PickyReviewLineHighlights() }
            return highlights(row: row, key: .diff(file: ref.file, hunk: ref.hunk, line: index, side: side), side: side, text: lines[index].text)
        }
        return (side(ref.left, .old), side(ref.right, .new))
    }

    /// Selected text or find matches changed: repaint the visible lines.
    private func refreshLineHighlights() {
        tableView.enumerateAvailableRowViews { rowView, row in
            guard row < self.snapshot.rows.count else { return }
            switch self.snapshot.rows[row] {
            case .line(let ref):
                let text = self.snapshot.files[ref.file].hunks[ref.hunk].lines[ref.line].text
                (rowView.view(atColumn: 0) as? PickyReviewDiffLineCell)?.highlights = self.highlights(
                    row: row, key: .diff(file: ref.file, hunk: ref.hunk, line: ref.line, side: nil), side: nil, text: text
                )
            case .splitLine(let ref):
                guard let cell = rowView.view(atColumn: 0) as? PickyReviewSplitLineCell else { return }
                let highlights = self.splitHighlights(row: row, ref: ref)
                cell.leftHighlights = highlights.left
                cell.rightHighlights = highlights.right
            default:
                break
            }
        }
    }

    /// Scrolls the current find match into view, opening its file first when it is collapsed.
    private func revealPendingMatch() {
        guard let match = pendingReveal else { return }
        guard case .diff(let fileIndex, _, _, let side) = match.key, fileIndex < snapshot.files.count else {
            pendingReveal = nil
            return
        }
        if let row = row(for: match.key), let line = selectableLine(row: row, side: side) {
            pendingReveal = nil
            reveal(match.range, row: row, line: line)
            return
        }
        let path = snapshot.files[fileIndex].path
        guard store.collapsedPaths.contains(path) else {
            pendingReveal = nil
            return
        }
        // The rows rebuild; the reload calls this again.
        store.expand(path: path)
    }

    private func reveal(_ range: NSRange, row: Int, line: PickyReviewSelectableLine) {
        let clip = scrollView.contentView
        let visible = clip.bounds
        var origin = visible.origin
        let rowRect = tableView.rect(ofRow: row)
        // Below the sticky file header, or centered when off screen.
        if rowRect.minY < visible.minY + PickyReviewMetrics.fileHeaderHeight || rowRect.maxY > visible.maxY {
            origin.y = max(0, rowRect.midY - visible.height / 2)
        }
        clip.scroll(to: origin)
        scrollView.reflectScrolledClipView(clip)
        codeScroll.setOffset(PickyReviewFindReveal.horizontalOffset(
            current: codeScroll.offset,
            matchStart: PickyReviewLineGlyphs.caretX(in: line.text, at: range.location),
            matchEnd: PickyReviewLineGlyphs.caretX(in: line.text, at: NSMaxRange(range)),
            codeWidth: codeScroll.visibleWidth - PickyReviewMetrics.trailingInset,
            maximum: codeScroll.maximum
        ))
    }

    // MARK: Syntax and changed words

    private func language(forFile index: Int) -> PickyReviewSyntaxLanguage? {
        if let known = languageByFile[index] { return known }
        let language = PickyReviewSyntaxLanguage.language(forPath: snapshot.files[index].path)
        languageByFile[index] = .some(language)
        return language
    }

    /// Colors for one line, requesting its hunk when they are not ready yet.
    private func syntaxSpans(file: Int, hunk: Int, line: Int) -> [PickyReviewSyntaxSpan]? {
        guard let language = language(forFile: file) else { return nil }
        return store.syntax.hunkSpans(snapshot.files[file].hunks[hunk], language: language)?[line]
    }

    /// Changed words in a removed or added line, compared with its partner.
    private func emphasis(file: Int, hunk: Int, line: Int) -> [NSRange] {
        let ref = PickyReviewLineRef(file: file, hunk: hunk, line: line)
        if let known = emphasisByLine[ref] { return known }
        let hunkRef = PickyReviewHunkRef(file: file, hunk: hunk)
        let value = snapshot.files[file].hunks[hunk]
        let partners = partnersByHunk[hunkRef] ?? PickyReviewLinePairing.partners(value)
        partnersByHunk[hunkRef] = partners
        guard let partner = partners[line] else {
            emphasisByLine[ref] = []
            return []
        }
        let (removed, added) = value.lines[line].kind == .deletion ? (line, partner) : (partner, line)
        let changes = PickyReviewInlineDiff.changes(old: value.lines[removed].text, new: value.lines[added].text)
        emphasisByLine[PickyReviewLineRef(file: file, hunk: hunk, line: removed)] = changes?.old ?? []
        emphasisByLine[PickyReviewLineRef(file: file, hunk: hunk, line: added)] = changes?.new ?? []
        return emphasisByLine[ref] ?? []
    }

    private func splitSide(file: Int, hunk: Int, line: Int?) -> PickyReviewSplitLineCell.Side? {
        guard let line else { return nil }
        return PickyReviewSplitLineCell.Side(
            line: snapshot.files[file].hunks[hunk].lines[line],
            spans: syntaxSpans(file: file, hunk: hunk, line: line),
            emphasis: emphasis(file: file, hunk: hunk, line: line)
        )
    }

    /// A hunk's colors arrived: repaint only the visible rows that show it.
    private func applySyntax(hunkKey key: Int) {
        tableView.enumerateAvailableRowViews { rowView, row in
            guard row < self.snapshot.rows.count else { return }
            let file: Int
            let hunk: Int
            switch self.snapshot.rows[row] {
            case .line(let ref): (file, hunk) = (ref.file, ref.hunk)
            case .splitLine(let ref): (file, hunk) = (ref.file, ref.hunk)
            default: return
            }
            guard let language = self.language(forFile: file),
                  PickyReviewSyntaxService.hunkKey(self.snapshot.files[file].hunks[hunk], language: language) == key else { return }
            switch self.snapshot.rows[row] {
            case .line(let ref):
                (rowView.view(atColumn: 0) as? PickyReviewDiffLineCell)?.setSpans(self.syntaxSpans(file: file, hunk: hunk, line: ref.line))
            case .splitLine(let ref):
                (rowView.view(atColumn: 0) as? PickyReviewSplitLineCell)?.setSpans(
                    left: ref.left.flatMap { self.syntaxSpans(file: file, hunk: hunk, line: $0) },
                    right: ref.right.flatMap { self.syntaxSpans(file: file, hunk: hunk, line: $0) }
                )
            default:
                break
            }
        }
    }

    // MARK: Data source and delegate

    func numberOfRows(in tableView: NSTableView) -> Int { snapshot.rows.count }

    private func cardPlacement(for side: PickyReviewLineSide) -> PickyReviewCardPlacement {
        isSplit
            ? .half(side, inset: PickyReviewSplitGutter.textX - DS.Spacing.space2)
            : .fixed(leading: PickyReviewDiffGutter.textX - DS.Spacing.space2)
    }

    func tableView(_ tableView: NSTableView, heightOfRow row: Int) -> CGFloat {
        switch snapshot.rows[row] {
        case .fileHeader: PickyReviewMetrics.fileHeaderHeight
        case .notice, .truncatedNotice: PickyReviewMetrics.noticeHeight
        case .hunkHeader: PickyReviewMetrics.hunkHeight
        case .line, .splitLine: PickyReviewMetrics.lineHeight
        case .comment(let index):
            PickyReviewCommentLayout.height(
                for: snapshot.comments[index].text,
                cardWidth: cardPlacement(for: snapshot.comments[index].anchor.side).width(visibleWidth: scrollView.contentSize.width)
            ) + DS.Spacing.space2
        case .draft: PickyReviewDraftCell.height
        case .fileGap: PickyReviewMetrics.gapHeight
        }
    }

    func tableView(_ tableView: NSTableView, isGroupRow row: Int) -> Bool {
        if case .fileHeader = snapshot.rows[row] { return true }
        return false
    }

    func tableView(_ tableView: NSTableView, shouldSelectRow row: Int) -> Bool {
        switch snapshot.rows[row] {
        case .line, .splitLine: true
        default: false
        }
    }

    func tableView(_ tableView: NSTableView, rowViewForRow row: Int) -> NSTableRowView? {
        let view = tableView.pickyReviewReuse("diff-row") { PickyReviewRowView() }
        view.isInDraftRange = false
        view.halves = nil
        view.draftHalf = nil
        let numbering = snapshot.numbering
        switch snapshot.rows[row] {
        case .fileHeader:
            view.style = .header
        case .hunkHeader, .notice, .truncatedNotice:
            view.style = .hunk
        case .line(let ref):
            let file = snapshot.files[ref.file]
            let line = file.hunks[ref.hunk].lines[ref.line]
            switch line.kind {
            case .addition: view.style = .addition
            case .deletion: view.style = .deletion
            case .context: view.style = .plain
            }
            if let anchor = snapshot.draft?.anchor {
                let coversOld = line.kind != .addition && anchor.covers(path: file.path, side: .old, line: line.oldNumber, numbering: numbering)
                let coversNew = line.kind != .deletion && anchor.covers(path: file.path, side: .new, line: line.newNumber, numbering: numbering)
                view.isInDraftRange = coversOld || coversNew
            }
        case .splitLine(let ref):
            let file = snapshot.files[ref.file]
            let lines = file.hunks[ref.hunk].lines
            let left = ref.left.map { lines[$0] }
            let right = ref.right.map { lines[$0] }
            view.style = .plain
            view.halves = (Self.halfStyle(left), Self.halfStyle(right))
            if let anchor = snapshot.draft?.anchor {
                if let left, anchor.covers(path: file.path, side: .old, line: left.oldNumber, numbering: numbering) {
                    view.draftHalf = .old
                } else if let right, anchor.covers(path: file.path, side: .new, line: right.newNumber, numbering: numbering) {
                    view.draftHalf = .new
                }
            }
        case .comment, .draft, .fileGap:
            view.style = .plain
        }
        return view
    }

    private static func halfStyle(_ line: PickyReviewDiffLine?) -> PickyReviewRowView.HalfStyle {
        switch line?.kind {
        case nil: .empty
        case .context: .plain
        case .addition: .addition
        case .deletion: .deletion
        }
    }

    func tableView(_ tableView: NSTableView, viewFor tableColumn: NSTableColumn?, row: Int) -> NSView? {
        switch snapshot.rows[row] {
        case .line(let ref):
            let cell = tableView.pickyReviewReuse("diff-line") { PickyReviewDiffLineCell() }
            let line = snapshot.files[ref.file].hunks[ref.hunk].lines[ref.line]
            cell.configure(
                line,
                hovered: self.tableView.hoveredRow == row,
                spans: syntaxSpans(file: ref.file, hunk: ref.hunk, line: ref.line),
                emphasis: emphasis(file: ref.file, hunk: ref.hunk, line: ref.line),
                highlights: highlights(row: row, key: .diff(file: ref.file, hunk: ref.hunk, line: ref.line, side: nil), side: nil, text: line.text)
            )
            cell.setCodeOffset(codeScroll.offset)
            return cell
        case .splitLine(let ref):
            let cell = tableView.pickyReviewReuse("diff-split") { PickyReviewSplitLineCell() }
            cell.configure(
                left: splitSide(file: ref.file, hunk: ref.hunk, line: ref.left),
                right: splitSide(file: ref.file, hunk: ref.hunk, line: ref.right),
                hoveredSide: self.tableView.hoveredRow == row ? self.tableView.hoveredSide : nil,
                highlights: splitHighlights(row: row, ref: ref)
            )
            cell.setCodeOffset(codeScroll.offset)
            return cell
        case .hunkHeader(let file, let hunk):
            let cell = tableView.pickyReviewReuse("diff-hunk") { PickyReviewHunkCell() }
            cell.configure(snapshot.files[file].hunks[hunk].header)
            return cell
        case .fileHeader(let fileIndex):
            let file = snapshot.files[fileIndex]
            let cell = tableView.pickyReviewReuse("diff-header") { PickyReviewFileHeaderCell() }
            cell.configure(
                file: file,
                collapsed: store.collapsedPaths.contains(file.path) || file.isBinary,
                viewed: store.viewedPaths.contains(file.path),
                comments: store.commentCount(path: file.path)
            )
            let path = file.path
            cell.onToggleCollapsed = { [weak self] in self?.store.toggleCollapsed(path: path) }
            cell.onToggleViewed = { [weak self] in self?.store.toggleViewed(path: path) }
            cell.onOpenFile = { [weak self] in self?.store.openFile(path: path, line: nil) }
            let isDeleted = file.status == .deleted
            cell.makeContextMenu = { [weak self] in
                guard let root = self?.store.loadedRepository?.root else { return nil }
                return PickyReviewFileNSMenu.make(root: root, path: path, isKnownMissing: isDeleted)
            }
            return cell
        case .notice(let fileIndex):
            let file = snapshot.files[fileIndex]
            let cell = tableView.pickyReviewReuse("diff-notice") { PickyReviewNoticeCell() }
            if !file.isBinary, file.hunks.isEmpty {
                cell.configure(message: PickyReviewNoLinesNotice.message(for: file), detail: "", expandable: false)
                cell.onExpand = nil
                return cell
            }
            let reason = PickyReviewCollapsePolicy.reason(for: file)
            let detail = L10n.t("hud.review.collapsed.lines", Int64(file.changedLineCount))
            switch reason {
            case .binary:
                cell.configure(message: L10n.t("hud.review.binary"), detail: "", expandable: false)
            case .generated:
                cell.configure(message: L10n.t("hud.review.collapsed.generated"), detail: detail, expandable: true)
            case .large, nil:
                cell.configure(message: L10n.t("hud.review.collapsed.large"), detail: detail, expandable: true)
            }
            let path = file.path
            cell.onExpand = { [weak self] in self?.store.toggleCollapsed(path: path) }
            return cell
        case .truncatedNotice:
            let cell = tableView.pickyReviewReuse("diff-notice") { PickyReviewNoticeCell() }
            cell.configure(message: PickyReviewTruncatedNotice.message(), detail: "", expandable: false)
            cell.onExpand = nil
            return cell
        case .comment(let index):
            let comment = snapshot.comments[index]
            let cell = tableView.pickyReviewReuse("diff-comment") { PickyReviewCommentCell() }
            cell.configure(comment, placement: cardPlacement(for: comment.anchor.side))
            let id = comment.id
            cell.onDelete = { [weak self] in self?.store.deleteComment(id: id) }
            cell.onEdit = { [weak self] in self?.beginEditing(id) }
            return cell
        case .draft:
            let cell = tableView.pickyReviewReuse("diff-draft") { PickyReviewDraftCell() }
            if let draft = snapshot.draft {
                cell.configure(
                    label: PickyReviewCommentPresentation.lineLabel(draft.anchor),
                    body: store.draftText,
                    isEditing: draft.editingCommentID != nil,
                    placement: cardPlacement(for: draft.anchor.side)
                )
            }
            cell.onTextChange = { [weak self] text in self?.store.draftText = text }
            cell.onSubmit = { [weak self] text in self?.store.submitDraft(text: text) }
            cell.onCancel = { [weak self] in self?.store.cancelDraft() }
            return cell
        case .fileGap:
            return tableView.pickyReviewReuse("diff-gap") { PickyReviewFlippedView() }
        }
    }

    private func beginEditing(_ id: UUID) {
        if !store.beginEditing(commentID: id, origin: .changes) {
            NSSound.beep()
            focusDraftIfNeeded()
        }
    }
}

nonisolated struct PickyReviewHunkRef: Hashable {
    let file: Int
    let hunk: Int
}

/// The anchor for a set of selected lines in one file. In the single-column
/// layout any line that exists on the new side anchors there, so the comment
/// also shows in the file viewer; a selection of removed lines anchors on the
/// old side. In the side-by-side layout the half the selection started in decides.
/// `previousPath` is the file's name in the old side's commit when it was
/// renamed; an old-side anchor carries it so the message names a path that exists there.
enum PickyReviewDraftAnchor {
    static func anchor(path: String, previousPath: String? = nil, lines: [PickyReviewDiffLine], side: PickyReviewLineSide) -> PickyReviewLineAnchor? {
        let numbers = lines.compactMap { line -> Int? in
            switch side {
            case .old: line.kind == .addition ? nil : line.oldNumber
            case .new: line.kind == .deletion ? nil : line.newNumber
            }
        }
        guard let start = numbers.min(), let end = numbers.max() else { return nil }
        return PickyReviewLineAnchor(path: path, sourcePath: side == .old ? previousPath : nil, side: side, startLine: start, endLine: end)
    }

    static func anchor(path: String, previousPath: String? = nil, lines: [PickyReviewDiffLine]) -> PickyReviewLineAnchor? {
        let newNumbers = lines.filter { $0.kind != .deletion }.map(\.newNumber)
        if let start = newNumbers.min(), let end = newNumbers.max() {
            return PickyReviewLineAnchor(path: path, side: .new, startLine: start, endLine: end)
        }
        let oldNumbers = lines.map(\.oldNumber)
        guard let start = oldNumbers.min(), let end = oldNumbers.max() else { return nil }
        return PickyReviewLineAnchor(path: path, sourcePath: previousPath, side: .old, startLine: start, endLine: end)
    }
}

struct PickyReviewDiffTableRepresentable: NSViewRepresentable {
    @ObservedObject var store: PickyReviewStore
    /// Observed so typing a query repaints the lines without the rest of the window.
    @ObservedObject var find: PickyReviewFindModel
    @Environment(\.pickyAppFontScale) private var fontScale
    /// Read so a runtime language switch reloads the AppKit-drawn rows.
    @Environment(\.locale) private var locale

    @Environment(\.pickyReviewViewerGeneration) private var viewerGeneration

    func makeCoordinator() -> PickyReviewDiffTableController { PickyReviewDiffTableController(store: store) }
    func makeNSView(context: Context) -> PickyReviewCodeViewport { context.coordinator.viewport }
    func updateNSView(_ nsView: PickyReviewCodeViewport, context: Context) {
        context.coordinator.viewerGeneration = viewerGeneration
        context.coordinator.sync(fontScale: fontScale, locale: locale.identifier)
    }
}
