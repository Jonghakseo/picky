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
}
