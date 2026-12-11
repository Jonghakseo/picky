//
//  PickyReadingDocument.swift
//  Picky
//
//  Builds one attributed string for a whole markdown text (a Hub inbox body, a meeting's notes, a Picky
//  answer, a report, a task's details), so it can be drawn by one NSTextView and a drag selects across
//  every block. SwiftUI's `.textSelection(.enabled)` selects inside one `Text` only, and these texts were
//  stacks of them, so a drag stopped at the end of a paragraph or a line.
//
//  Code blocks and tables join the same text through TextKit 1 `NSTextBlock` and `NSTextTable`.
//  The view is `PickyReadingText`.
//

import AppKit
import SwiftUI

/// One piece of a document.
enum PickyReadingBlock: Equatable {
    /// A markdown block. `id` names it so a report can scroll to it and highlight it.
    case markdown(PickyReportMarkdownRenderer.Block, id: String? = nil)
    /// A section label such as "결정", inside the same text so a selection crosses it.
    case sectionLabel(String)
    case bullet(String)
    /// Text shown as written (no markdown), one paragraph per line.
    case plainLines([String], monospaced: Bool)

    static func blocks(markdown: String) -> [Self] {
        PickyReportMarkdownRenderer().blocks(from: markdown).map { .markdown($0) }
    }
}

/// Sizes and colors of a document. The long-form presets (`hubReading`, `compact`) scale the Pickle bubble's
/// rhythm (`PickyMarkdownRhythm`) to their body size; the report keeps its own wider rhythm.
struct PickyReadingStyle: Equatable {
    /// How far apart the lines of one paragraph sit.
    enum Leading: Equatable {
        /// A multiple of the font's natural line height, as the Pickle bubble draws
        /// (`PickyMarkdownRhythm.lineHeightMultiple`), so the gap grows with the type.
        case multiple(CGFloat)
        /// Points added under every line, unscaled by the type size.
        case extra(CGFloat)
    }

    var bodySize: CGFloat
    var bodyWeight: NSFont.Weight = .regular
    var leading: Leading
    var textColor: Color
    var emphasisColor: Color
    var bulletColor: Color
    var inlineCodeColor: Color?
    var linkColor: Color = DS.Colors.link
    /// Headings, labels, code boxes, and tables. A document in the Hub is drawn with the Hub's colors and
    /// one in the dock's windows with theirs, so a theme can restyle one window without the other.
    var chrome: Chrome = .hud
    /// Heading sizes from level 1; deeper levels use the last one.
    var headingSizes: [CGFloat]
    /// Level 1, then every other level.
    var headingWeights: [NSFont.Weight] = [.semibold]
    var headingRounded = false
    /// Gaps between blocks, keyed on the pair of blocks they separate.
    var spacing: PickyMarkdownBlockSpacing.Metrics
    var labelSize: CGFloat = PickyHubTheme.Typography.caption
    var labelGap: CGFloat = 18
    var labelToContent: CGFloat = 0
    /// Gap between the lines of a `.plainLines` block.
    var lineGap: CGFloat = 2
    var bulletIndent: CGFloat
    var codeSize: CGFloat
    var codePadding: CGFloat
    var tableSize: CGFloat
    var tableCellPadding = CGSize(width: 7, height: 7)
    /// Report tables: shaded header, alternating rows, and a wider border.
    var reportTable = false
    /// A bar on the left of a quote (the report); elsewhere a quote reads as a paragraph.
    var quoteBar = false

    /// The colors of a document's parts other than its running text.
    struct Chrome: Equatable {
        var heading: Color
        var quote: Color
        var quoteBar: Color
        var sectionLabel: Color
        var codeBackground: Color
        var codeBorder: Color
        var codeText: Color
        var tableBorder: Color
        /// Header row of a plain table. A report table shades its rows itself.
        var tableHeader: Color
        var tableHeaderText: Color

        static var hud: Self {
            Self(
                heading: DS.Colors.textPrimary, quote: DS.Colors.textSecondary, quoteBar: DS.Colors.borderStrong,
                sectionLabel: DS.Colors.textTertiary, codeBackground: DS.Colors.CodeBlock.background, codeBorder: DS.Colors.CodeBlock.border,
                codeText: DS.Colors.CodeBlock.text, tableBorder: DS.Colors.borderSubtle, tableHeader: DS.Colors.surface2,
                tableHeaderText: DS.Colors.textPrimary)
        }

        static var hub: Self {
            Self(
                heading: PickyHubTheme.Colors.textPrimary, quote: PickyHubTheme.Colors.textSecondary, quoteBar: PickyHubTheme.Colors.border,
                sectionLabel: PickyHubTheme.Colors.textTertiary, codeBackground: PickyHubTheme.Colors.navHighlight,
                codeBorder: PickyHubTheme.Colors.border, codeText: PickyHubTheme.Colors.codeText,
                tableBorder: PickyHubTheme.Colors.borderSoft, tableHeader: PickyHubTheme.Colors.navHighlight,
                tableHeaderText: PickyHubTheme.Colors.textPrimary)
        }
    }

    /// `PickyMainAgentMarkdownText` at `.reading`: the Hub conversation, inbox, and meeting notes. The Pickle
    /// bubble's rhythm (`PickyMarkdownRhythm`) at a 14 pt body, in the Hub's colors.
    static var hubReading: Self {
        let body: CGFloat = 14
        return Self(
            bodySize: body, leading: .multiple(PickyMarkdownRhythm.lineHeightMultiple),
            textColor: PickyHubTheme.Colors.textBody, emphasisColor: PickyHubTheme.Colors.textPrimary,
            bulletColor: PickyHubTheme.Colors.textSecondary, inlineCodeColor: PickyHubTheme.Colors.codeText,
            linkColor: PickyHubTheme.Colors.link, chrome: .hub,
            headingSizes: PickyMarkdownRhythm.headingSizes(forBody: body), spacing: PickyMarkdownRhythm.blockSpacing(forBody: body),
            bulletIndent: 16, codeSize: 12, codePadding: 10, tableSize: 12.5)
    }

    /// `PickyMainAgentMarkdownText` at `.compact`: the Messages panel, Quick Input, and the meeting card. The
    /// Pickle bubble's rhythm at an 11.5 pt body.
    static func compact(hubTypography: Bool) -> Self {
        let body: CGFloat = 11.5
        return Self(
            bodySize: body, bodyWeight: hubTypography ? .regular : .medium, leading: .multiple(PickyMarkdownRhythm.lineHeightMultiple),
            textColor: DS.Colors.textBody, emphasisColor: DS.Colors.textPrimary, bulletColor: DS.Colors.textSecondary,
            inlineCodeColor: DS.Colors.codeText,
            headingSizes: PickyMarkdownRhythm.headingSizes(forBody: body), spacing: PickyMarkdownRhythm.blockSpacing(forBody: body),
            labelSize: 10.5, labelGap: 10,
            bulletIndent: 12, codeSize: 10.5, codePadding: 8, tableSize: 10.5, tableCellPadding: CGSize(width: 6, height: 5))
    }

    /// `PickyMarkdownReportView`.
    static var report: Self {
        Self(
            bodySize: 15, leading: .extra(6), textColor: DS.Colors.textBody, emphasisColor: DS.Colors.textPrimary,
            bulletColor: DS.Colors.textSecondary, inlineCodeColor: DS.Colors.codeText, headingSizes: [26, 20, 17, 15.5],
            headingWeights: [.semibold, .medium], headingRounded: true, spacing: PickyMarkdownBlockSpacing.report, bulletIndent: 18,
            codeSize: 14, codePadding: 12, tableSize: 14, tableCellPadding: CGSize(width: 10, height: 8), reportTable: true, quoteBar: true)
    }

    /// The Hub task details: caption lines under caption labels.
    static var taskDetails: Self {
        Self(
            bodySize: PickyHubTheme.Typography.caption, leading: .extra(0), textColor: PickyHubTheme.Colors.textSecondary,
            emphasisColor: PickyHubTheme.Colors.textSecondary, bulletColor: PickyHubTheme.Colors.textTertiary,
            linkColor: PickyHubTheme.Colors.link, chrome: .hub,
            headingSizes: [13], spacing: .uniform(2), labelGap: PickyHubTheme.Spacing.related, labelToContent: 2,
            bulletIndent: 14, codeSize: 11, codePadding: 8, tableSize: 11)
    }
}

enum PickyReadingDocumentBuilder {
    struct Output {
        let text: NSAttributedString
        /// Where each named block sits in `text`.
        let ranges: [(id: String, range: NSRange)]
    }

    static func build(_ blocks: [PickyReadingBlock], style: PickyReadingStyle, scale: CGFloat) -> Output {
        let out = NSMutableAttributedString()
        var ranges: [(id: String, range: NSRange)] = []
        var previous: PickyReadingBlock?
        let body = NSFont.systemFont(ofSize: style.bodySize * scale, weight: style.bodyWeight)
        let text = NSColor(style.textColor)
        for block in blocks {
            let start = out.length
            let gap = gap(before: block, after: previous, style: style) * scale
            switch block {
            case .markdown(.heading(let level, let value), _):
                appendParagraph(inline(value, font: headingFont(level: level, style: style, scale: scale), color: NSColor(style.chrome.heading), style: style),
                                style: paragraphStyle(gap, style: style, scale: scale), to: out)
            case .markdown(.paragraph(let value), _):
                appendParagraph(inline(value, font: body, color: text, style: style), style: paragraphStyle(gap, style: style, scale: scale), to: out)
            case .markdown(.quote(let value), _):
                if style.quoteBar {
                    appendQuote(inline(value, font: body, color: NSColor(style.chrome.quote), style: style), gap: gap, style: style, scale: scale, to: out)
                } else {
                    appendParagraph(inline(value, font: body, color: text, style: style), style: paragraphStyle(gap, style: style, scale: scale), to: out)
                }
            case .markdown(.bullet(let value), _), .bullet(let value):
                appendBullet(value, gap: gap, style: style, scale: scale, to: out)
            case .sectionLabel(let value):
                let label = NSAttributedString(string: value, attributes: [
                    .font: NSFont.systemFont(ofSize: style.labelSize * scale, weight: .semibold),
                    .foregroundColor: NSColor(style.chrome.sectionLabel)
                ])
                appendParagraph(label, style: paragraphStyle(gap, style: style, scale: scale), to: out)
            case .plainLines(let lines, let monospaced):
                let font = monospaced ? NSFont.monospacedSystemFont(ofSize: style.bodySize * scale, weight: .regular) : body
                for (index, line) in lines.enumerated() {
                    appendParagraph(NSAttributedString(string: line, attributes: [.font: font, .foregroundColor: text]),
                                    style: paragraphStyle(index == 0 ? gap : style.lineGap * scale, style: style, scale: scale), to: out)
                }
            case .markdown(.codeBlock(let value), _), .markdown(.mermaid(let value), _):
                appendCode(value, gap: gap, style: style, scale: scale, to: out)
            case .markdown(.table(let headers, let rows, _), _):
                appendTable(headers: headers, rows: rows, gap: gap, style: style, scale: scale, to: out)
            }
            if case .markdown(_, let id?) = block {
                ranges.append((id, NSRange(location: start, length: out.length - start)))
            }
            previous = block
        }
        // No empty line at the end.
        if out.string.hasSuffix("\n") { out.deleteCharacters(in: NSRange(location: out.length - 1, length: 1)) }
        let clamped = ranges.map { entry in
            (id: entry.id, range: NSRange(location: entry.range.location, length: min(entry.range.length, out.length - entry.range.location)))
        }
        return Output(text: out, ranges: clamped)
    }

    private static func spacingKind(_ block: PickyReadingBlock) -> PickyMarkdownBlockSpacing.Kind {
        switch block {
        case .markdown(.heading, _): .heading
        case .markdown(.bullet, _), .bullet: .bullet
        case .markdown(.table, _), .markdown(.codeBlock, _), .markdown(.mermaid, _): .embedded
        default: .paragraph
        }
    }

    private static func gap(before block: PickyReadingBlock, after previous: PickyReadingBlock?, style: PickyReadingStyle) -> CGFloat {
        guard let previous else { return 0 }
        if case .sectionLabel = block { return style.labelGap }
        if case .sectionLabel = previous { return style.labelToContent }
        return PickyMarkdownBlockSpacing.gap(from: spacingKind(previous), to: spacingKind(block), metrics: style.spacing)
    }

    private static func headingFont(level: Int, style: PickyReadingStyle, scale: CGFloat) -> NSFont {
        let size = style.headingSizes[min(max(level - 1, 0), style.headingSizes.count - 1)]
        let weight = level == 1 ? style.headingWeights[0] : style.headingWeights[style.headingWeights.count - 1]
        let font = NSFont.systemFont(ofSize: size * scale, weight: weight)
        guard style.headingRounded, let rounded = font.fontDescriptor.withDesign(.rounded) else { return font }
        return NSFont(descriptor: rounded, size: font.pointSize) ?? font
    }

    private static func paragraphStyle(_ gap: CGFloat, style: PickyReadingStyle, scale: CGFloat, headIndent: CGFloat = 0) -> NSMutableParagraphStyle {
        let paragraph = NSMutableParagraphStyle()
        paragraph.paragraphSpacingBefore = gap
        switch style.leading {
        case .multiple(let multiple): paragraph.lineHeightMultiple = multiple
        case .extra(let points): paragraph.lineSpacing = points * scale
        }
        paragraph.headIndent = headIndent
        paragraph.lineBreakStrategy = .hangulWordPriority
        return paragraph
    }

    private static func appendParagraph(_ piece: NSAttributedString, style: NSParagraphStyle, to out: NSMutableAttributedString) {
        let start = out.length
        // A line break inside one markdown paragraph stays a line break, not a new spaced paragraph.
        let lines = NSMutableAttributedString(attributedString: piece)
        lines.mutableString.replaceOccurrences(of: "\n", with: "\u{2028}", options: [], range: NSRange(location: 0, length: lines.length))
        out.append(lines)
        var breakAttributes = piece.length > 0 ? piece.attributes(at: piece.length - 1, effectiveRange: nil) : [:]
        breakAttributes[.link] = nil
        breakAttributes[.backgroundColor] = nil
        out.append(NSAttributedString(string: "\n", attributes: breakAttributes))
        out.addAttribute(.paragraphStyle, value: style, range: NSRange(location: start, length: out.length - start))
    }

    private static func appendBullet(_ value: String, gap: CGFloat, style: PickyReadingStyle, scale: CGFloat, to out: NSMutableAttributedString) {
        let indent = style.bulletIndent * scale
        let line = NSMutableAttributedString(string: "•\t", attributes: [
            .font: NSFont.systemFont(ofSize: style.bodySize * scale, weight: .semibold),
            .foregroundColor: NSColor(style.bulletColor)
        ])
        line.append(inline(value, font: .systemFont(ofSize: style.bodySize * scale, weight: style.bodyWeight), color: NSColor(style.textColor), style: style))
        let paragraph = paragraphStyle(gap, style: style, scale: scale, headIndent: indent)
        paragraph.tabStops = [NSTextTab(textAlignment: .left, location: indent)]
        paragraph.defaultTabInterval = indent
        appendParagraph(line, style: paragraph, to: out)
    }

    private static func appendQuote(_ piece: NSAttributedString, gap: CGFloat, style: PickyReadingStyle, scale: CGFloat, to out: NSMutableAttributedString) {
        let bar = NSTextBlock()
        bar.setValue(100, type: .percentageValueType, for: .width)
        bar.setBorderColor(NSColor(style.chrome.quoteBar), for: .minX)
        bar.setWidth(3, type: .absoluteValueType, for: .border, edge: .minX)
        bar.setWidth(12 * scale, type: .absoluteValueType, for: .padding, edge: .minX)
        bar.setWidth(gap, type: .absoluteValueType, for: .margin, edge: .minY)
        let paragraph = paragraphStyle(0, style: style, scale: scale)
        paragraph.textBlocks = [bar]
        appendParagraph(piece, style: paragraph, to: out)
    }

    private static func appendCode(_ value: String, gap: CGFloat, style: PickyReadingStyle, scale: CGFloat, to out: NSMutableAttributedString) {
        // Without a width a text block draws neither its fill nor its border.
        let box = NSTextBlock()
        box.setValue(100, type: .percentageValueType, for: .width)
        box.backgroundColor = NSColor(style.chrome.codeBackground)
        box.setBorderColor(NSColor(style.chrome.codeBorder))
        box.setWidth(style.reportTable ? 1 : 0.8, type: .absoluteValueType, for: .border)
        box.setWidth(style.codePadding * scale, type: .absoluteValueType, for: .padding)
        box.setWidth(gap, type: .absoluteValueType, for: .margin, edge: .minY)
        let paragraph = NSMutableParagraphStyle()
        paragraph.textBlocks = [box]
        paragraph.lineSpacing = 2 * scale
        let start = out.length
        out.append(NSAttributedString(string: (value.isEmpty ? " " : value) + "\n", attributes: [
            .font: NSFont.monospacedSystemFont(ofSize: style.codeSize * scale, weight: .regular),
            .foregroundColor: NSColor(style.chrome.codeText)
        ]))
        out.addAttribute(.paragraphStyle, value: paragraph, range: NSRange(location: start, length: out.length - start))
    }

    private static func appendTable(headers: [String], rows: [[String]], gap: CGFloat, style: PickyReadingStyle, scale: CGFloat, to out: NSMutableAttributedString) {
        let columns = max(headers.count, rows.map(\.count).max() ?? 0)
        guard columns > 0 else { return }
        let all = [headers] + rows
        let cellFont = NSFont.systemFont(ofSize: style.tableSize * scale)
        let headerFont = NSFont.systemFont(ofSize: style.tableSize * scale, weight: .semibold)
        // Each column's share follows the widest line it holds, capped like the old report table, so a short
        // column does not take as much room as a long one.
        let padding = style.tableCellPadding.width * 2 * scale
        let natural: [CGFloat] = (0..<columns).map { column in
            let widest = all.enumerated().map { index, row -> CGFloat in
                let cell = column < row.count ? row[column] : ""
                let font = index == 0 ? headerFont : cellFont
                return cell.components(separatedBy: "\n").map { ($0 as NSString).size(withAttributes: [.font: font]).width }.max() ?? 0
            }.max() ?? 0
            return min(max(ceil(widest) + padding, 44 * scale), 360 * scale)
        }
        let total = natural.reduce(0, +)
        let table = NSTextTable()
        table.numberOfColumns = columns
        table.collapsesBorders = true
        table.layoutAlgorithm = .fixedLayoutAlgorithm
        table.setValue(100, type: .percentageValueType, for: .width)
        table.setValue(total, type: .absoluteValueType, for: .maximumWidth)
        // A table margin repeats on every row in TextKit 1, so the gap above goes on the paragraph before it.
        spaceAfterLastParagraph(gap, in: out)
        let border = NSColor(style.chrome.tableBorder)
        for (rowIndex, row) in all.enumerated() {
            for column in 0..<columns {
                let cell = NSTextTableBlock(table: table, startingRow: rowIndex, rowSpan: 1, startingColumn: column, columnSpan: 1)
                cell.setValue(natural[column] / total * 100, type: .percentageValueType, for: .width)
                cell.setBorderColor(border)
                cell.setWidth(0.5, type: .absoluteValueType, for: .border)
                cell.setWidth(style.tableCellPadding.width * scale, type: .absoluteValueType, for: .padding, edge: .minX)
                cell.setWidth(style.tableCellPadding.width * scale, type: .absoluteValueType, for: .padding, edge: .maxX)
                cell.setWidth(style.tableCellPadding.height * scale, type: .absoluteValueType, for: .padding, edge: .minY)
                cell.setWidth(style.tableCellPadding.height * scale, type: .absoluteValueType, for: .padding, edge: .maxY)
                if style.reportTable {
                    cell.backgroundColor = rowIndex == 0
                        ? NSColor(DS.Colors.surface3.opacity(0.72))
                        : NSColor(DS.Colors.surface2.opacity(rowIndex % 2 == 0 ? 0.18 : 0.45))
                } else if rowIndex == 0 {
                    cell.backgroundColor = NSColor(style.chrome.tableHeader)
                }
                let paragraph = NSMutableParagraphStyle()
                paragraph.textBlocks = [cell]
                paragraph.lineSpacing = (style.reportTable ? 4 : 0) * scale
                paragraph.lineBreakStrategy = .hangulWordPriority
                let value = column < row.count ? row[column] : ""
                let font = rowIndex == 0 ? headerFont : cellFont
                let color = NSColor(rowIndex == 0 ? style.chrome.tableHeaderText : style.textColor)
                let piece = NSMutableAttributedString(attributedString: inline(value.isEmpty ? " " : value, font: font, color: color, style: style))
                piece.append(NSAttributedString(string: "\n", attributes: [.font: font]))
                piece.addAttribute(.paragraphStyle, value: paragraph, range: NSRange(location: 0, length: piece.length))
                out.append(piece)
            }
        }
    }

    private static func spaceAfterLastParagraph(_ gap: CGFloat, in out: NSMutableAttributedString) {
        guard out.length > 0, gap > 0 else { return }
        let last = (out.string as NSString).paragraphRange(for: NSRange(location: out.length - 1, length: 0))
        let current = (out.attribute(.paragraphStyle, at: last.location, effectiveRange: nil) as? NSParagraphStyle) ?? NSParagraphStyle()
        let paragraph = (current.mutableCopy() as? NSMutableParagraphStyle) ?? NSMutableParagraphStyle()
        paragraph.paragraphSpacing = max(paragraph.paragraphSpacing, gap)
        out.addAttribute(.paragraphStyle, value: paragraph, range: last)
    }

    /// Inline markdown (bold, italic, inline code, links) through the same sanitizers as the HUD bubble.
    private static func inline(_ raw: String, font: NSFont, color: NSColor, style: PickyReadingStyle) -> NSAttributedString {
        let text = PickyMarkdownLineBreakTag.normalizedInline(raw)
        let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        let parsed = PickyInlineMarkdownSource.parsed(text, options: options) ?? AttributedString(text)
        let result = NSMutableAttributedString()
        for run in parsed.runs {
            let piece = PickyInlineMarkdownSource.removingJoiners(String(parsed[run.range].characters))
            guard !piece.isEmpty else { continue }
            let intent = run.inlinePresentationIntent ?? []
            var runFont = font
            var runColor = color
            if intent.contains(.code) {
                runFont = .monospacedSystemFont(ofSize: font.pointSize * PickyMarkdownRhythm.inlineCodeRatio, weight: .regular)
                if let code = style.inlineCodeColor { runColor = NSColor(code) }
            } else {
                var base = font
                if intent.contains(.stronglyEmphasized) {
                    // The bold trait finds no heavier face for a medium system font (the compact HUD body),
                    // so bold drew as body text; fall back to the bold weight itself.
                    let traited = NSFont(descriptor: font.fontDescriptor.withSymbolicTraits(font.fontDescriptor.symbolicTraits.union(.bold)), size: font.pointSize)
                    if let traited, NSFontManager.shared.weight(of: traited) > NSFontManager.shared.weight(of: font) {
                        base = traited
                    } else {
                        base = .systemFont(ofSize: font.pointSize, weight: .bold)
                        // Keep the rounded face of the report's level-1 headings.
                        if font.fontName.range(of: "Rounded", options: .caseInsensitive) != nil,
                           let rounded = base.fontDescriptor.withDesign(.rounded) {
                            base = NSFont(descriptor: rounded, size: font.pointSize) ?? base
                        }
                    }
                    runColor = NSColor(style.emphasisColor)
                }
                if intent.contains(.emphasized) {
                    let italic = base.fontDescriptor.withSymbolicTraits(base.fontDescriptor.symbolicTraits.union(.italic))
                    base = NSFont(descriptor: italic, size: base.pointSize) ?? base
                }
                runFont = base
            }
            var attributes: [NSAttributedString.Key: Any] = [.font: runFont, .foregroundColor: runColor]
            if let link = run.link {
                attributes[.link] = link
                attributes[.foregroundColor] = NSColor(style.linkColor)
            }
            result.append(NSAttributedString(string: piece, attributes: attributes))
        }
        return result
    }
}
