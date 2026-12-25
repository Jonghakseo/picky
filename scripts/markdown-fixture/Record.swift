// Reads contracts/markdown/cases.json and prints what the app's own Markdown code makes of each case.
import AppKit
import Foundation

@main
struct Record {
    static func main() throws {
        let input = try JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))) as! [String: [String]]
        let output: [String: Any] = [
            "documents": input["documents"]!.map { PickyReportMarkdownRenderer().blocks(from: $0).map(block) },
            "lines": input["lines"]!.map(bubbleLine),
            "notes": input["lines"]!.map(noteLine),
            "addresses": input["addresses"]!.map { String($0.prefix(PickyInlineMarkdownSource.bareURLLength($0))) },
            "styles": Dictionary(uniqueKeysWithValues: presets.map { ($0.name, style($0.style)) }),
            "readings": input["readings"]!.map { text in
                Dictionary(uniqueKeysWithValues: presets.map { ($0.name, reading(PickyReadingBlock.blocks(markdown: text), $0.style)) })
            },
            "labelled": Dictionary(uniqueKeysWithValues: presets.map { ($0.name, reading(labelled, $0.style)) }),
            "lineHeights": Dictionary(uniqueKeysWithValues: stride(from: 9.0, through: 40, by: 0.5).map { (size: Double) in
                (String(size), NSLayoutManager().defaultLineHeight(for: .systemFont(ofSize: size)))
            }),
            "sources": input["sources"]!.map { PickyMarkdownSourceStyle.runs(in: $0).map { ["\($0.role)", $0.range.location, $0.range.length] as [Any] } },
        ]
        let data = try JSONSerialization.data(withJSONObject: output, options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes])
        print(String(decoding: data, as: UTF8.self))
    }

    static func block(_ block: PickyReportMarkdownRenderer.Block) -> [String: Any] {
        switch block {
        case let .heading(level, text): ["kind": "heading", "level": level, "text": text]
        case let .paragraph(text): ["kind": "paragraph", "text": text]
        case let .bullet(text): ["kind": "bullet", "text": text]
        case let .table(headers, rows, alignments):
            ["kind": "table", "headers": headers, "rows": rows, "alignments": alignments.map { $0 == .center ? "center" : $0 == .trailing ? "right" : "left" }]
        case let .codeBlock(text): ["kind": "code", "text": text]
        case let .mermaid(text): ["kind": "mermaid", "text": text]
        case let .quote(text): ["kind": "quote", "text": text]
        }
    }

    /// A line of a bubble or a report: [text, styles, link].
    static func bubbleLine(_ text: String) -> [[String]] { runs(PickyReportMarkdownRenderer().inlineAttributedString(for: text)) }

    /// A line of a Hub note, parsed as `PickyMarkdownDocumentView.inline` does.
    static func noteLine(_ text: String) -> [[String]] {
        let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        guard var parsed = try? AttributedString(markdown: text, options: options) else { return [[text, "", ""]] }
        PickyInlineMarkdownSource.boundBareLinks(in: &parsed, source: text)
        return runs(parsed)
    }

    /// Neighbors that look the same are one run, whatever attributes only the parser cares about split them.
    static func runs(_ attributed: AttributedString) -> [[String]] {
        var runs: [[String]] = []
        for run in attributed.runs {
            var styles = ""
            let intent = run.inlinePresentationIntent ?? []
            if intent.contains(.stronglyEmphasized) { styles += "b" }
            if intent.contains(.emphasized) { styles += "i" }
            if intent.contains(.strikethrough) { styles += "s" }
            if intent.contains(.code) { styles += "c" }
            let next = [String(attributed[run.range].characters), styles, run.link?.absoluteString ?? ""]
            if let last = runs.last, last[1] == next[1], last[2] == next[2] { runs[runs.count - 1][0] += next[0] } else { runs.append(next) }
        }
        return runs
    }

    // MARK: - Reading documents

    static var presets: [(name: String, style: PickyReadingStyle)] {
        [("hubReading", .hubReading), ("compact", .compact(hubTypography: false)), ("report", .report), ("taskDetails", .taskDetails)]
    }

    static let labelled: [PickyReadingBlock] = [
        .sectionLabel("Instructions"), .plainLines(["one", "two **as written**"], monospaced: false), .sectionLabel("Checks"),
        .plainLines(["$ ls", "$ pwd"], monospaced: true), .bullet("a decision"), .bullet("another"),
    ]

    static func style(_ style: PickyReadingStyle) -> [String: Any] {
        var record: [String: Any] = [
            "body": style.bodySize, "weight": weight(style.bodyWeight), "headings": style.headingSizes, "headingWeights": style.headingWeights.map(weight),
            "isRounded": style.headingRounded, "label": [style.labelSize, style.labelGap, style.labelToContent], "lineGap": style.lineGap,
            "indent": style.bulletIndent, "code": [style.codeSize, style.codePadding],
            "table": [style.tableSize, style.tableCellPadding.width, style.tableCellPadding.height], "isReport": style.reportTable, "hasQuoteBar": style.quoteBar,
            "gaps": [
                "paragraph": style.spacing.paragraph, "bullet": style.spacing.bullet, "listLeading": style.spacing.listLeading,
                "headingLeading": style.spacing.headingLeading, "headingTrailing": style.spacing.headingTrailing, "embedded": style.spacing.embedded,
            ],
        ]
        switch style.leading {
        case let .multiple(multiple): record["leading"] = ["multiple": multiple]
        case let .extra(points): record["leading"] = ["extra": points]
        }
        return record
    }

    static func weight(_ weight: NSFont.Weight) -> Int { weight == .semibold ? 600 : weight == .medium ? 500 : weight == .bold ? 700 : 400 }

    /// The document as it is drawn, one entry a paragraph: the gap above it, its box if it is in one, and its runs.
    static func reading(_ blocks: [PickyReadingBlock], _ style: PickyReadingStyle) -> [[String: Any]] {
        let text = PickyReadingDocumentBuilder.build(blocks, style: style, scale: 1).text
        let string = text.string as NSString
        var paragraphs: [[String: Any]] = []
        var location = 0
        var after: CGFloat = 0
        while location < string.length {
            let range = string.paragraphRange(for: NSRange(location: location, length: 0))
            location = NSMaxRange(range)
            let paragraph = text.attribute(.paragraphStyle, at: range.location, effectiveRange: nil) as! NSParagraphStyle
            var record: [String: Any] = ["runs": drawnRuns(text, range), "gap": max(paragraph.paragraphSpacingBefore, after), "indent": paragraph.headIndent]
            after = paragraph.paragraphSpacing
            if let box = paragraph.textBlocks.first {
                let cell = box as? NSTextTableBlock
                record["gap"] = max(record["gap"] as! CGFloat, box.width(for: .margin, edge: .minY))
                record["box"] = [
                    "fill": Named.name(of: box.backgroundColor), "border": [box.width(for: .border, edge: .minX), box.width(for: .border, edge: .maxX)],
                    "borderColor": Named.name(of: box.borderColor(for: .minX)), "padding": [box.width(for: .padding, edge: .minY), box.width(for: .padding, edge: .minX)],
                    "cell": cell.map { [$0.startingRow, $0.startingColumn] } ?? [],
                ] as [String: Any]
            }
            paragraphs.append(record)
        }
        return paragraphs
    }

    /// [text, size, weight, `i` and `c` for italic and monospaced, color, link]. The space Hangul's own font makes no difference to is dropped.
    static func drawnRuns(_ text: NSAttributedString, _ range: NSRange) -> [[Any]] {
        var runs: [[Any]] = []
        text.enumerateAttributes(in: range) { attributes, part, _ in
            let words = (text.string as NSString).substring(with: part).replacingOccurrences(of: "\u{2028}", with: "\n")
            let font = attributes[.font] as! NSFont
            let traits = font.fontDescriptor.symbolicTraits
            let bold = NSFontManager.shared.weight(of: font)
            let next: [Any] = [
                words, (font.pointSize * 100).rounded() / 100, bold >= 9 ? 700 : bold >= 8 ? 600 : bold >= 6 ? 500 : 400,
                (traits.contains(.italic) ? "i" : "") + (traits.contains(.monoSpace) ? "c" : ""), Named.name(of: attributes[.foregroundColor] as? NSColor),
                (attributes[.link] as? URL)?.absoluteString ?? "",
            ]
            if let last = runs.last, NSArray(array: Array(last.dropFirst())).isEqual(to: Array(next.dropFirst())) { runs[runs.count - 1][0] = (last[0] as! String) + words } else { runs.append(next) }
        }
        return runs
    }
}
