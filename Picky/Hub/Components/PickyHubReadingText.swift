//
//  PickyHubReadingText.swift
//  Picky
//
//  The Hub's long reading text (an inbox item's body, a meeting's summary and decisions) drawn in one
//  NSTextView, so a drag sweeps across paragraphs, lists, code blocks, and tables and ⌘C copies all of it.
//
//  SwiftUI's `.textSelection(.enabled)` only selects inside one `Text`, and a markdown body is a stack of
//  them, so a drag stopped at the end of a line. The HUD bubble moved to one NSTextView for the same reason
//  (`PickyMarkdownInlineTextView`); this view keeps the Hub's reading sizes and also takes code blocks and
//  tables into the same text, with TextKit 1 `NSTextBlock` and `NSTextTable`.
//

import AppKit
import SwiftUI

/// One piece of a Hub reading document.
enum PickyHubReadingBlock: Equatable {
    case markdown(PickyReportMarkdownRenderer.Block)
    /// A section label such as "결정", inside the same text so a selection crosses it.
    case sectionLabel(String)
    case bullet(String)

    static func blocks(markdown: String, sectionLabel: String? = nil, bullets: [String] = []) -> [Self] {
        var result = PickyReportMarkdownRenderer().blocks(from: markdown).map(Self.markdown)
        if !bullets.isEmpty {
            if let sectionLabel { result.append(.sectionLabel(sectionLabel)) }
            result += bullets.map(Self.bullet)
        }
        return result
    }
}

struct PickyHubReadingText: NSViewRepresentable {
    let blocks: [PickyHubReadingBlock]

    @Environment(\.pickyAppFontScale) private var fontScale
    @Environment(\.pickyMarkdownLinkContext) private var linkContext

    init(blocks: [PickyHubReadingBlock]) {
        self.blocks = blocks
    }

    init(markdown: String, sectionLabel: String? = nil, bullets: [String] = []) {
        self.blocks = PickyHubReadingBlock.blocks(markdown: markdown, sectionLabel: sectionLabel, bullets: bullets)
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeNSView(context: Context) -> PickyHubReadingTextView {
        let view = PickyHubReadingTextView.make()
        view.delegate = context.coordinator
        return view
    }

    func updateNSView(_ view: PickyHubReadingTextView, context: Context) {
        context.coordinator.linkContext = linkContext
        let key = Coordinator.Key(blocks: blocks, scale: fontScale)
        guard context.coordinator.lastKey != key else { return }
        context.coordinator.lastKey = key
        view.textStorage?.setAttributedString(PickyHubReadingDocument.attributedString(blocks, scale: fontScale))
        view.invalidateIntrinsicContentSize()
    }

    func sizeThatFits(_ proposal: ProposedViewSize, nsView: PickyHubReadingTextView, context: Context) -> CGSize? {
        let width = proposal.width.flatMap { $0.isFinite ? $0 : nil } ?? 600
        return CGSize(width: width, height: nsView.height(forWidth: width))
    }

    final class Coordinator: PickyMarkdownLinkTextViewDelegate {
        struct Key: Equatable {
            let blocks: [PickyHubReadingBlock]
            let scale: CGFloat
        }
        var lastKey: Key?
    }
}

final class PickyHubReadingTextView: NSTextView {
    /// TextKit 1, because `NSTextBlock` and `NSTextTable` draw code boxes and tables only there.
    static func make() -> PickyHubReadingTextView {
        let storage = NSTextStorage()
        let manager = NSLayoutManager()
        storage.addLayoutManager(manager)
        let container = NSTextContainer(size: NSSize(width: 600, height: CGFloat.greatestFiniteMagnitude))
        container.lineFragmentPadding = 0
        container.widthTracksTextView = false
        manager.addTextContainer(container)
        let view = PickyHubReadingTextView(frame: .zero, textContainer: container)
        view.isEditable = false
        view.isSelectable = true
        view.isRichText = true
        view.drawsBackground = false
        view.textContainerInset = .zero
        view.isVerticallyResizable = false
        view.isHorizontallyResizable = false
        view.linkTextAttributes = [.foregroundColor: NSColor(DS.Colors.accentText), .cursor: NSCursor.pointingHand]
        return view
    }

    /// Measures at `width`, then gives the container the view's own width back, so a measuring pass at
    /// another width never leaves the drawn text wider than the view.
    func height(forWidth width: CGFloat) -> CGFloat {
        guard let container = textContainer, let manager = layoutManager else { return 0 }
        container.size = NSSize(width: max(width, 1), height: .greatestFiniteMagnitude)
        manager.ensureLayout(for: container)
        let height = ceil(manager.usedRect(for: container).height)
        if frame.width > 0 { container.size = NSSize(width: frame.width, height: .greatestFiniteMagnitude) }
        return height
    }

    override func setFrameSize(_ newSize: NSSize) {
        super.setFrameSize(newSize)
        textContainer?.size = NSSize(width: max(newSize.width, 1), height: .greatestFiniteMagnitude)
    }
}

/// Builds the reading text. Sizes follow `PickyMainAgentMarkdownText` at `.reading` density.
enum PickyHubReadingDocument {
    private static let bodySize: CGFloat = 14
    private static let lineSpacing: CGFloat = 4
    private static let blockSpacing: CGFloat = 10
    private static let sectionSpacing: CGFloat = 18
    private static let bulletIndent: CGFloat = 16

    static func attributedString(_ blocks: [PickyHubReadingBlock], scale: CGFloat = 1) -> NSAttributedString {
        let out = NSMutableAttributedString()
        let primary = NSColor(PickyHubTheme.Colors.textPrimary)
        let body = NSFont.systemFont(ofSize: bodySize * scale)
        var previousWasBox = false
        for (index, block) in blocks.enumerated() {
            // A box's own margin sits under it; the next paragraph adds a little so text does not touch a table.
            let gap: CGFloat = index == 0 ? 0 : (previousWasBox ? blockSpacing + 4 : blockSpacing) * scale
            previousWasBox = false
            switch block {
            case .markdown(.heading(let level, let text)):
                let size: CGFloat = level == 1 ? 16 : level == 2 ? 15 : 14.5
                appendParagraph(inline(text, font: .systemFont(ofSize: size * scale, weight: .semibold), color: primary), to: out, style: paragraph(gap, scale: scale))
            case .markdown(.paragraph(let text)), .markdown(.quote(let text)):
                appendParagraph(inline(text, font: body, color: primary), to: out, style: paragraph(gap, scale: scale))
            case .markdown(.bullet(let text)), .bullet(let text):
                appendBullet(text, gap: gap, scale: scale, to: out)
            case .sectionLabel(let text):
                let label = NSAttributedString(string: text, attributes: [
                    .font: NSFont.systemFont(ofSize: PickyHubTheme.Typography.caption * scale, weight: .semibold),
                    .foregroundColor: NSColor(PickyHubTheme.Colors.textTertiary)
                ])
                appendParagraph(label, to: out, style: paragraph(index == 0 ? 0 : sectionSpacing * scale, scale: scale))
            case .markdown(.codeBlock(let text)), .markdown(.mermaid(let text)):
                appendCode(text, scale: scale, to: out)
                previousWasBox = true
            case .markdown(.table(let headers, let rows, _)):
                appendTable(headers: headers, rows: rows, scale: scale, to: out)
                previousWasBox = true
            }
        }
        // No empty line at the end.
        if out.string.hasSuffix("\n") { out.deleteCharacters(in: NSRange(location: out.length - 1, length: 1)) }
        return out
    }

    private static func paragraph(_ before: CGFloat, scale: CGFloat, headIndent: CGFloat = 0) -> NSMutableParagraphStyle {
        let style = NSMutableParagraphStyle()
        style.paragraphSpacingBefore = before
        style.lineSpacing = lineSpacing * scale
        style.headIndent = headIndent
        style.lineBreakStrategy = .hangulWordPriority
        return style
    }

    private static func appendParagraph(_ piece: NSAttributedString, to out: NSMutableAttributedString, style: NSParagraphStyle) {
        let start = out.length
        // A line break inside one markdown paragraph stays a line break, not a new spaced paragraph.
        let lines = NSMutableAttributedString(attributedString: piece)
        lines.mutableString.replaceOccurrences(of: "\n", with: "\u{2028}", options: [], range: NSRange(location: 0, length: lines.length))
        out.append(lines)
        var breakAttributes = piece.length > 0 ? piece.attributes(at: piece.length - 1, effectiveRange: nil) : [:]
        breakAttributes[.link] = nil
        out.append(NSAttributedString(string: "\n", attributes: breakAttributes))
        out.addAttribute(.paragraphStyle, value: style, range: NSRange(location: start, length: out.length - start))
    }

    private static func appendBullet(_ text: String, gap: CGFloat, scale: CGFloat, to out: NSMutableAttributedString) {
        let indent = bulletIndent * scale
        let line = NSMutableAttributedString(string: "•\t", attributes: [
            .font: NSFont.systemFont(ofSize: bodySize * scale, weight: .semibold),
            .foregroundColor: NSColor(PickyHubTheme.Colors.textTertiary)
        ])
        line.append(inline(text, font: .systemFont(ofSize: bodySize * scale), color: NSColor(PickyHubTheme.Colors.textPrimary)))
        let style = paragraph(gap, scale: scale, headIndent: indent)
        style.tabStops = [NSTextTab(textAlignment: .left, location: indent)]
        style.defaultTabInterval = indent
        appendParagraph(line, to: out, style: style)
    }

    private static func appendCode(_ text: String, scale: CGFloat, to out: NSMutableAttributedString) {
        let box = NSTextBlock()
        box.backgroundColor = NSColor(DS.Colors.surface2)
        box.setBorderColor(NSColor(DS.Colors.borderSubtle))
        box.setWidth(0.8, type: .absoluteValueType, for: .border)
        box.setWidth(10 * scale, type: .absoluteValueType, for: .padding)
        box.setWidth(blockSpacing * scale, type: .absoluteValueType, for: .margin, edge: .minY)
        box.setWidth(blockSpacing * scale, type: .absoluteValueType, for: .margin, edge: .maxY)
        let style = NSMutableParagraphStyle()
        style.textBlocks = [box]
        style.lineSpacing = 2 * scale
        let start = out.length
        out.append(NSAttributedString(string: (text.isEmpty ? " " : text) + "\n", attributes: [
            .font: NSFont.monospacedSystemFont(ofSize: 12 * scale, weight: .regular),
            .foregroundColor: NSColor(DS.Colors.codeText)
        ]))
        out.addAttribute(.paragraphStyle, value: style, range: NSRange(location: start, length: out.length - start))
    }

    private static func appendTable(headers: [String], rows: [[String]], scale: CGFloat, to out: NSMutableAttributedString) {
        let columns = max(headers.count, rows.map(\.count).max() ?? 0)
        guard columns > 0 else { return }
        let table = NSTextTable()
        table.numberOfColumns = columns
        table.collapsesBorders = true
        table.layoutAlgorithm = .automaticLayoutAlgorithm
        table.setContentWidth(100, type: .percentageValueType)
        table.setWidth(blockSpacing * scale, type: .absoluteValueType, for: .margin, edge: .minY)
        table.setWidth(blockSpacing * scale, type: .absoluteValueType, for: .margin, edge: .maxY)
        let border = NSColor(PickyHubTheme.Colors.borderSoft)
        let headerFill = NSColor(DS.Colors.surface2)
        let primary = NSColor(PickyHubTheme.Colors.textPrimary)
        for (rowIndex, row) in ([headers] + rows).enumerated() {
            for column in 0..<columns {
                let cell = NSTextTableBlock(table: table, startingRow: rowIndex, rowSpan: 1, startingColumn: column, columnSpan: 1)
                cell.setBorderColor(border)
                cell.setWidth(0.6, type: .absoluteValueType, for: .border)
                cell.setWidth(7 * scale, type: .absoluteValueType, for: .padding)
                if rowIndex == 0 { cell.backgroundColor = headerFill }
                let style = NSMutableParagraphStyle()
                style.textBlocks = [cell]
                style.lineBreakStrategy = .hangulWordPriority
                let text = column < row.count ? row[column] : ""
                let font = NSFont.systemFont(ofSize: 12.5 * scale, weight: rowIndex == 0 ? .semibold : .regular)
                let piece = NSMutableAttributedString(attributedString: inline(text.isEmpty ? " " : text, font: font, color: primary))
                piece.append(NSAttributedString(string: "\n", attributes: [.font: font]))
                piece.addAttribute(.paragraphStyle, value: style, range: NSRange(location: 0, length: piece.length))
                out.append(piece)
            }
        }
    }

    /// Inline markdown (bold, italic, inline code, links) through the same sanitizers as the HUD bubble.
    private static func inline(_ raw: String, font: NSFont, color: NSColor) -> NSAttributedString {
        let text = PickyMarkdownLineBreakTag.normalizedInline(raw)
        let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        let parsed = (try? AttributedString(markdown: PickyInlineMarkdownSource.prepared(text), options: options)) ?? AttributedString(text)
        let result = NSMutableAttributedString()
        for run in parsed.runs {
            let piece = PickyInlineMarkdownSource.removingJoiners(String(parsed[run.range].characters))
            guard !piece.isEmpty else { continue }
            let intent = run.inlinePresentationIntent ?? []
            let runFont: NSFont
            if intent.contains(.code) {
                runFont = .monospacedSystemFont(ofSize: font.pointSize * 0.93, weight: .regular)
            } else {
                var traits = font.fontDescriptor.symbolicTraits
                if intent.contains(.stronglyEmphasized) { traits.insert(.bold) }
                if intent.contains(.emphasized) { traits.insert(.italic) }
                runFont = NSFont(descriptor: font.fontDescriptor.withSymbolicTraits(traits), size: font.pointSize) ?? font
            }
            var attributes: [NSAttributedString.Key: Any] = [.font: runFont, .foregroundColor: color]
            if let link = run.link {
                attributes[.link] = link
                attributes[.foregroundColor] = NSColor(DS.Colors.accentText)
            }
            result.append(NSAttributedString(string: piece, attributes: attributes))
        }
        return result
    }
}
