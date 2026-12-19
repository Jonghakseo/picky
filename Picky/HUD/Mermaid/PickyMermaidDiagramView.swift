//
//  PickyMermaidDiagramView.swift
//  Picky
//
//  Draws a `PickyMermaidLayout` inside the same frame as a fenced code block:
//  a caption row with the diagram kind and a source toggle, then the diagram in
//  a horizontal scroll view that fades at the trailing edge while more of it is
//  off to the right. Shared by conversation bubbles and the report viewer.
//

import AppKit
import SwiftUI

/// Paints lovely-mermaid output on a fixed cell grid.
///
/// A monospaced string in a text view would not line up: Hangul falls back to
/// a proportional font whose advance (about 10.4pt at 12pt) is not two
/// monospaced cells (14.8pt), so every box after a Korean label drifts.
/// Frames and connectors are therefore placed one cell at a time, and labels
/// are drawn as a single run centered in the columns the layout reserved for
/// them. Box-drawing characters are stroked as paths that reach the cell edges,
/// the way terminals draw them; their glyphs carry side bearings that would
/// turn `──` into a dashed rule. Block elements (pie bars and their `░` track)
/// are filled as rectangles for the same reason.
final class PickyMermaidGridView: NSView {
    let layout: PickyMermaidLayout
    private let font: NSFont
    private let labelFont: NSFont
    let cellWidth: CGFloat
    let cellHeight: CGFloat

    init(layout: PickyMermaidLayout, fontSize: CGFloat) {
        self.layout = layout
        font = NSFont.monospacedSystemFont(ofSize: fontSize, weight: .regular)
        labelFont = NSFont.monospacedSystemFont(ofSize: fontSize, weight: .medium)
        cellWidth = ("M" as NSString).size(withAttributes: [.font: font]).width
        cellHeight = ceil(font.ascender - font.descender)
        super.init(frame: .zero)
        setAccessibilityElement(true)
        setAccessibilityRole(.image)
        setAccessibilityLabel(layout.kindLabel)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

    override var isFlipped: Bool { true }
    override var isOpaque: Bool { false }

    var contentSize: NSSize {
        NSSize(width: ceil(CGFloat(layout.columns) * cellWidth), height: CGFloat(layout.rows.count) * cellHeight)
    }

    private func color(for role: PickyMermaidSpan.Role) -> NSColor {
        switch role {
        case .text: NSColor(DS.Colors.textPrimary)
        case .edge, .edgeLabel, .title: NSColor(DS.Colors.textSecondary)
        case .border, .none: NSColor(DS.Colors.textTertiary)
        }
    }

    override func draw(_ dirtyRect: NSRect) {
        let firstRow = max(0, Int(dirtyRect.minY / cellHeight))
        let lastRow = min(layout.rows.count - 1, Int(dirtyRect.maxY / cellHeight))
        guard firstRow <= lastRow else { return }
        for rowIndex in firstRow...lastRow {
            let y = CGFloat(rowIndex) * cellHeight
            var column = 0
            for span in layout.rows[rowIndex] {
                let color = color(for: span.role)
                // Titles (pie, timeline, frontmatter) read as one run like labels;
                // cell by cell, Hangul would spread over its two-cell slots.
                if span.role == .text || span.role == .edgeLabel || span.role == .title {
                    drawLabel(span, startColumn: column, y: y, color: color)
                } else {
                    var cellColumn = column
                    var bar: (start: CGFloat, end: CGFloat, block: Block)?
                    for cell in span.cells {
                        let x = CGFloat(cellColumn) * cellWidth
                        if let block = Block.table[cell.text], cell.width > 0 {
                            // One rectangle per run: abutting cell rects leave
                            // hairline seams at fractional cell widths.
                            let end = x + block.fraction * cellWidth
                            if let current = bar, current.block.shade == block.shade, current.end >= x - 0.01 {
                                bar = (current.start, end, block)
                            } else {
                                if let current = bar { fillBar(current, y: y, color: color) }
                                bar = (x, end, block)
                            }
                        } else {
                            if let current = bar { fillBar(current, y: y, color: color) }
                            bar = nil
                            drawCell(cell, column: cellColumn, y: y, color: color)
                        }
                        cellColumn += cell.width
                    }
                    if let bar { fillBar(bar, y: y, color: color) }
                }
                column += span.columns
            }
        }
    }

    private func drawLabel(_ span: PickyMermaidSpan, startColumn: Int, y: CGFloat, color: NSColor) {
        let leading = span.cells.prefix { $0.text == " " }
        let rest = span.cells.dropFirst(leading.count)
        let trailingCount = rest.reversed().prefix { $0.text == " " }.count
        let core = rest.dropLast(trailingCount)
        guard !core.isEmpty else { return }
        let text = core.map(\.text).joined() as NSString
        let attributes: [NSAttributedString.Key: Any] = [
            .font: span.role == .text ? labelFont : font,
            .foregroundColor: color
        ]
        let slotStart = CGFloat(startColumn + leading.reduce(0) { $0 + $1.width }) * cellWidth
        let slotWidth = CGFloat(core.reduce(0) { $0 + $1.width }) * cellWidth
        let naturalWidth = text.size(withAttributes: attributes).width
        text.draw(at: NSPoint(x: slotStart + max(0, (slotWidth - naturalWidth) / 2), y: y), withAttributes: attributes)
    }

    private func drawCell(_ cell: PickyMermaidCell, column: Int, y: CGFloat, color: NSColor) {
        guard cell.width > 0, cell.text != " " else { return }
        if let arms = BoxArms.table[cell.text] {
            strokeBox(arms, column: column, y: y, color: color)
            return
        }
        let attributes: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: color]
        let glyph = cell.text as NSString
        let naturalWidth = glyph.size(withAttributes: attributes).width
        let slotWidth = CGFloat(cell.width) * cellWidth
        let x = CGFloat(column) * cellWidth + (slotWidth - naturalWidth) / 2
        glyph.draw(at: NSPoint(x: x, y: y), withAttributes: attributes)
    }

    private func fillBar(_ bar: (start: CGFloat, end: CGFloat, block: Block), y: CGFloat, color: NSColor) {
        // Inset so bars on neighbouring rows stay apart, as text lines do.
        let inset = (cellHeight * 0.2).rounded()
        (bar.block.shade ? color.withAlphaComponent(0.35) : color).setFill()
        NSRect(x: bar.start, y: y + inset, width: bar.end - bar.start, height: cellHeight - inset * 2).fill()
    }

    private func strokeBox(_ arms: BoxArms, column: Int, y: CGFloat, color: NSColor) {
        let minX = CGFloat(column) * cellWidth
        let maxX = minX + cellWidth
        let maxY = y + cellHeight
        // Half-pixel centers keep 1pt strokes crisp; whole-point gaps keep the
        // two rails of a double line crisp too.
        let centerX = (minX + cellWidth / 2).rounded(.down) + 0.5
        let centerY = (y + cellHeight / 2).rounded(.down) + 0.5
        let path = NSBezierPath()
        path.lineWidth = arms.heavy ? 2 : 1
        if arms.dashed { path.setLineDash([2.5, 2], count: 2, phase: 0) }
        if arms.rounded {
            let horizontalEnd = arms.left != .none ? minX : maxX
            let verticalEnd = arms.up != .none ? y : maxY
            let radius = min(cellWidth, cellHeight) / 2
            path.move(to: NSPoint(x: horizontalEnd, y: centerY))
            path.line(to: NSPoint(x: centerX + (arms.left != .none ? -radius : radius), y: centerY))
            path.curve(
                to: NSPoint(x: centerX, y: centerY + (arms.up != .none ? -radius : radius)),
                controlPoint1: NSPoint(x: centerX, y: centerY),
                controlPoint2: NSPoint(x: centerX, y: centerY)
            )
            path.line(to: NSPoint(x: centerX, y: verticalEnd))
        } else {
            let gap = max(1, (cellWidth / 4).rounded())
            for rail in arms.rails(gap: gap) {
                // `along` runs from the center toward the arm's cell edge.
                func point(_ along: CGFloat) -> NSPoint {
                    switch rail.direction {
                    case .left: NSPoint(x: centerX - along, y: centerY + rail.across)
                    case .right: NSPoint(x: centerX + along, y: centerY + rail.across)
                    case .up: NSPoint(x: centerX + rail.across, y: centerY - along)
                    case .down: NSPoint(x: centerX + rail.across, y: centerY + along)
                    }
                }
                let edge: CGFloat = switch rail.direction {
                case .left: centerX - minX
                case .right: maxX - centerX
                case .up: centerY - y
                case .down: maxY - centerY
                }
                path.move(to: point(rail.start))
                path.line(to: point(edge))
            }
        }
        color.setStroke()
        path.stroke()
    }

    /// A block element: the left `fraction` of the cell filled, or a shade
    /// (`░`) filling the whole cell faintly.
    struct Block {
        let fraction: CGFloat
        var shade = false

        static let table: [String: Block] = [
            "█": Block(fraction: 1), "▉": Block(fraction: 7 / 8), "▊": Block(fraction: 6 / 8),
            "▋": Block(fraction: 5 / 8), "▌": Block(fraction: 4 / 8), "▍": Block(fraction: 3 / 8),
            "▎": Block(fraction: 2 / 8), "▏": Block(fraction: 1 / 8), "░": Block(fraction: 1, shade: true)
        ]
    }

    /// Which cell edges a box-drawing character connects to, and whether each
    /// arm is a single or a double line.
    struct BoxArms {
        enum Line { case none, single, double }
        enum Direction { case left, right, up, down }

        var left = Line.none, right = Line.none, up = Line.none, down = Line.none
        var rounded = false, dashed = false, heavy = false

        /// One straight line of an arm: `across` is its offset from the cell
        /// center perpendicular to the arm, `start` how far from the center it
        /// begins (negative reaches past the center, as a double corner's outer
        /// rail does). Every rail ends at the arm's cell edge.
        struct Rail: Equatable {
            let direction: Direction
            let across: CGFloat
            let start: CGFloat
        }

        func line(_ direction: Direction) -> Line {
            switch direction {
            case .left: left
            case .right: right
            case .up: up
            case .down: down
            }
        }

        /// The rails for double-line rails `gap` from the center. Single arms
        /// stop at a crossing double line's near rail; double rails join their
        /// neighbours so corners and tees (`╔` `╤` `╟`) close without stubs.
        func rails(gap: CGFloat) -> [Rail] {
            var rails: [Rail] = []
            for direction in [Direction.left, .right, .up, .down] {
                let horizontal = direction == .left || direction == .right
                let before = line(horizontal ? .up : .left)
                let after = line(horizontal ? .down : .right)
                let back = line(direction == .left ? .right : direction == .right ? .left : direction == .up ? .down : .up)
                switch line(direction) {
                case .none:
                    continue
                case .single:
                    let start = before == .double || after == .double ? gap : 0
                    rails.append(Rail(direction: direction, across: 0, start: start))
                case .double:
                    for across in [-gap, gap] {
                        let side = across < 0 ? before : after
                        let opposite = across < 0 ? after : before
                        let start: CGFloat = if side != .none {
                            side == .double ? gap : 0
                        } else if back != .none {
                            0
                        } else {
                            opposite == .double ? -gap : 0
                        }
                        rails.append(Rail(direction: direction, across: across, start: start))
                    }
                }
            }
            return rails
        }

        static let table: [String: BoxArms] = {
            var table: [String: BoxArms] = [:]
            func add(_ characters: String, _ arms: BoxArms) {
                for character in characters { table[String(character)] = arms }
            }
            add("─", .init(left: .single, right: .single))
            add("│", .init(up: .single, down: .single))
            add("╌┄┈", .init(left: .single, right: .single, dashed: true))
            add("╎┆┊", .init(up: .single, down: .single, dashed: true))
            add("━", .init(left: .single, right: .single, heavy: true))
            add("┃", .init(up: .single, down: .single, heavy: true))
            add("┌", .init(right: .single, down: .single))
            add("┐", .init(left: .single, down: .single))
            add("└", .init(right: .single, up: .single))
            add("┘", .init(left: .single, up: .single))
            add("┏", .init(right: .single, down: .single, heavy: true))
            add("┓", .init(left: .single, down: .single, heavy: true))
            add("┗", .init(right: .single, up: .single, heavy: true))
            add("┛", .init(left: .single, up: .single, heavy: true))
            add("╭", .init(right: .single, down: .single, rounded: true))
            add("╮", .init(left: .single, down: .single, rounded: true))
            add("╰", .init(right: .single, up: .single, rounded: true))
            add("╯", .init(left: .single, up: .single, rounded: true))
            add("├", .init(right: .single, up: .single, down: .single))
            add("┤", .init(left: .single, up: .single, down: .single))
            add("┬", .init(left: .single, right: .single, down: .single))
            add("┴", .init(left: .single, right: .single, up: .single))
            add("┼", .init(left: .single, right: .single, up: .single, down: .single))
            add("┣", .init(right: .single, up: .single, down: .single, heavy: true))
            add("┫", .init(left: .single, up: .single, down: .single, heavy: true))
            add("┳", .init(left: .single, right: .single, down: .single, heavy: true))
            add("┻", .init(left: .single, right: .single, up: .single, heavy: true))
            add("╋", .init(left: .single, right: .single, up: .single, down: .single, heavy: true))
            add("═", .init(left: .double, right: .double))
            add("║", .init(up: .double, down: .double))
            add("╔", .init(right: .double, down: .double))
            add("╗", .init(left: .double, down: .double))
            add("╚", .init(right: .double, up: .double))
            add("╝", .init(left: .double, up: .double))
            add("╤", .init(left: .double, right: .double, down: .single))
            add("╧", .init(left: .double, right: .double, up: .single))
            add("╪", .init(left: .double, right: .double, up: .single, down: .single))
            add("╟", .init(right: .single, up: .double, down: .double))
            add("╢", .init(left: .single, up: .double, down: .double))
            add("╫", .init(left: .single, right: .single, up: .double, down: .double))
            return table
        }()
    }
}

/// The diagram block: caption row, then the diagram (or its source) in a
/// horizontal scroll view. Its content is fixed at init; flipping the source
/// toggle asks the owner to rebuild the block, so measurement caches keyed by
/// content stay valid.
final class PickyMermaidDiagramView: NSView {
    struct Style {
        let fontSize: CGFloat
        let captionFontSize: CGFloat
        let padding: CGFloat
        let cornerRadius: CGFloat
        let captionVerticalPadding: CGFloat

        /// Matches the bubble's fenced code block (`PickyCodeMarkdownBlockView`).
        static var bubble: Style {
            Style(
                fontSize: PickyHUDTypography.Size.supporting,
                captionFontSize: PickyHUDTypography.Size.meta,
                padding: 8,
                cornerRadius: 7,
                captionVerticalPadding: 5
            )
        }

        /// Matches the report viewer's fenced code block (14pt code). The
        /// caption uses 12pt, the report's step below its 15pt body.
        static func report(scale: CGFloat) -> Style {
            Style(
                fontSize: 14 * scale,
                captionFontSize: 12 * scale,
                padding: 12,
                cornerRadius: DS.CornerRadius.extraLarge,
                captionVerticalPadding: 7
            )
        }
    }

    private enum Metrics {
        static let fadeWidth: CGFloat = 36
        static let captionGap: CGFloat = 12
    }

    let source: String
    let showsSource: Bool
    private let style: Style
    private let onToggleSource: (() -> Void)?
    private let grid: PickyMermaidGridView
    private let sourceView = SelfSizingMarkdownTextView()
    private let scrollView = NSScrollView()
    private let captionField = NSTextField(labelWithString: "")
    private let toggleButton = NSButton(title: "", target: nil, action: nil)
    private let fadeView = PickyMermaidTrailingFadeView()

    init(
        source: String,
        layout: PickyMermaidLayout,
        style: Style,
        showsSource: Bool,
        onToggleSource: (() -> Void)?
    ) {
        self.source = source
        self.showsSource = showsSource
        self.style = style
        self.onToggleSource = onToggleSource
        grid = PickyMermaidGridView(layout: layout, fontSize: style.fontSize)
        super.init(frame: .zero)

        setAccessibilityElement(true)
        setAccessibilityRole(.group)
        setAccessibilityLabel(layout.kindLabel)

        captionField.font = NSFont.systemFont(ofSize: style.captionFontSize, weight: .medium)
        captionField.textColor = NSColor(DS.Colors.textTertiary)
        captionField.stringValue = layout.kindLabel
        captionField.lineBreakMode = .byTruncatingTail
        captionField.setAccessibilityElement(false)
        addSubview(captionField)

        let toggleTitle = L10n.t(showsSource ? "hud.markdown.diagram.showDiagram" : "hud.markdown.diagram.showSource")
        toggleButton.isBordered = false
        toggleButton.bezelStyle = .regularSquare
        toggleButton.attributedTitle = NSAttributedString(string: toggleTitle, attributes: [
            .font: NSFont.systemFont(ofSize: style.captionFontSize, weight: .medium),
            .foregroundColor: NSColor(DS.Colors.textSecondary)
        ])
        toggleButton.target = self
        toggleButton.action = #selector(toggleSourceClicked)
        toggleButton.isHidden = onToggleSource == nil
        addSubview(toggleButton)

        sourceView.fillsAvailableWidth = false
        sourceView.textContainerInset = .zero
        sourceView.drawsBackground = false
        sourceView.textContainer?.widthTracksTextView = false
        sourceView.isHorizontallyResizable = true
        sourceView.isVerticallyResizable = true
        sourceView.textStorage?.setAttributedString(NSAttributedString(
            string: source.isEmpty ? " " : source,
            attributes: [
                .font: NSFont.monospacedSystemFont(ofSize: style.fontSize, weight: .regular),
                .foregroundColor: NSColor(DS.Colors.codeText)
            ]
        ))

        scrollView.drawsBackground = false
        scrollView.borderType = .noBorder
        scrollView.hasHorizontalScroller = true
        scrollView.hasVerticalScroller = false
        scrollView.autohidesScrollers = true
        scrollView.documentView = showsSource ? sourceView : grid
        scrollView.contentView.postsBoundsChangedNotifications = true
        NotificationCenter.default.addObserver(
            self,
            selector: #selector(scrollBoundsDidChange),
            name: NSView.boundsDidChangeNotification,
            object: scrollView.contentView
        )
        addSubview(scrollView)
        addSubview(fadeView)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

    override var isFlipped: Bool { true }
    override var isOpaque: Bool { false }

    private var documentSize: NSSize {
        if showsSource {
            let size = sourceView.measureUnwrappedSize()
            return NSSize(width: ceil(size.width), height: ceil(size.height))
        }
        return grid.contentSize
    }

    private var captionRowHeight: CGFloat {
        let labelHeight = max(captionField.intrinsicContentSize.height, toggleButton.intrinsicContentSize.height)
        return ceil(labelHeight) + 2 * style.captionVerticalPadding
    }

    func measuredSize(forWidth width: CGFloat) -> NSSize {
        let cap = max(0, width)
        guard cap > 0 else { return .zero }
        let document = documentSize
        let captionWidth = captionField.intrinsicContentSize.width
            + (toggleButton.isHidden ? 0 : Metrics.captionGap + toggleButton.intrinsicContentSize.width)
        let contentWidth = max(document.width, ceil(captionWidth))
        return NSSize(
            width: min(cap, contentWidth + 2 * style.padding),
            height: captionRowHeight + style.padding / 2 + document.height + style.padding
        )
    }

    override func layout() {
        super.layout()
        let innerWidth = max(0, bounds.width - 2 * style.padding)
        let rowHeight = captionRowHeight
        let toggleSize = toggleButton.intrinsicContentSize
        toggleButton.frame = NSRect(
            x: bounds.width - style.padding - toggleSize.width,
            y: (rowHeight - toggleSize.height) / 2,
            width: toggleSize.width,
            height: toggleSize.height
        )
        let captionHeight = captionField.intrinsicContentSize.height
        let captionMaxX = toggleButton.isHidden
            ? bounds.width - style.padding
            : toggleButton.frame.minX - Metrics.captionGap
        captionField.frame = NSRect(
            x: style.padding,
            y: (rowHeight - captionHeight) / 2,
            width: max(0, captionMaxX - style.padding),
            height: captionHeight
        )

        let document = documentSize
        let documentY = rowHeight + style.padding / 2
        scrollView.frame = NSRect(x: style.padding, y: documentY, width: innerWidth, height: document.height)
        scrollView.documentView?.frame = NSRect(
            x: 0,
            y: 0,
            width: max(innerWidth, document.width),
            height: document.height
        )
        fadeView.frame = NSRect(
            x: bounds.width - style.padding - Metrics.fadeWidth,
            y: documentY,
            width: Metrics.fadeWidth + style.padding - 1,
            height: document.height
        )
        updateFade()
    }

    @objc private func scrollBoundsDidChange(_ notification: Notification) {
        updateFade()
    }

    /// The fade marks diagram content beyond the trailing edge, so it goes away
    /// once the user has scrolled to the end.
    private func updateFade() {
        let visible = scrollView.contentView.bounds
        let documentWidth = scrollView.documentView?.frame.width ?? 0
        fadeView.isHidden = visible.maxX >= documentWidth - 0.5
    }

    override func draw(_ dirtyRect: NSRect) {
        super.draw(dirtyRect)
        let path = NSBezierPath(roundedRect: bounds, xRadius: style.cornerRadius, yRadius: style.cornerRadius)
        NSColor(DS.Colors.surface2).setFill()
        path.fill()
        NSColor(DS.Colors.borderSubtle).setStroke()
        path.lineWidth = 0.8
        path.stroke()
        NSColor(DS.Colors.borderSubtle.opacity(0.6)).setFill()
        NSRect(x: 0, y: captionRowHeight, width: bounds.width, height: 0.5).fill()
    }

    @objc private func toggleSourceClicked() {
        onToggleSource?()
    }
}

private final class PickyMermaidTrailingFadeView: NSView {
    override var isOpaque: Bool { false }
    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    override func draw(_ dirtyRect: NSRect) {
        let base = NSColor(DS.Colors.surface2)
        NSGradient(starting: base.withAlphaComponent(0), ending: base)?.draw(in: bounds, angle: 0)
    }
}

/// Bubble block wrapper so the diagram joins the bubble's block layout and
/// measurement cache like any other markdown block.
final class PickyMermaidMarkdownBlockView: PickyMarkdownBlockNSView {
    private let diagramView: PickyMermaidDiagramView

    init(source: String, layout: PickyMermaidLayout, showsSource: Bool, onToggleSource: (() -> Void)?) {
        diagramView = PickyMermaidDiagramView(
            source: source,
            layout: layout,
            style: .bubble,
            showsSource: showsSource,
            onToggleSource: onToggleSource
        )
        super.init(frame: .zero)
        addSubview(diagramView)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) is not supported") }

    override func computeMeasuredSize(forWidth width: CGFloat) -> NSSize {
        diagramView.measuredSize(forWidth: width)
    }

    override func layout() {
        super.layout()
        diagramView.frame = bounds
    }
}

/// Report viewer block. The report keeps the toggle state per block, so the
/// representable rebuilds the AppKit view when that state or the scale changes.
struct PickyMermaidReportBlock: NSViewRepresentable {
    let source: String
    let layout: PickyMermaidLayout
    let scale: CGFloat
    let showsSource: Bool
    let onToggleSource: () -> Void

    final class Container: NSView {
        var diagramView: PickyMermaidDiagramView?
        var key: String = ""
        override var isFlipped: Bool { true }
        override func layout() {
            super.layout()
            diagramView?.frame = bounds
        }
    }

    func makeNSView(context: Context) -> Container { Container() }

    func updateNSView(_ container: Container, context: Context) {
        let key = "\(showsSource)|\(scale)|\(source)"
        guard key != container.key else { return }
        container.key = key
        container.diagramView?.removeFromSuperview()
        let view = PickyMermaidDiagramView(
            source: source,
            layout: layout,
            style: .report(scale: scale),
            showsSource: showsSource,
            onToggleSource: onToggleSource
        )
        container.addSubview(view)
        container.diagramView = view
        container.needsLayout = true
        container.invalidateIntrinsicContentSize()
    }

    func sizeThatFits(_ proposal: ProposedViewSize, nsView container: Container, context: Context) -> CGSize? {
        guard let width = proposal.width, width.isFinite else { return nil }
        updateNSView(container, context: context)
        return container.diagramView?.measuredSize(forWidth: width)
    }
}
