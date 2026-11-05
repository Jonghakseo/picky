//
//  PickyMarkdownDocument.swift
//  Picky
//
//  A short Markdown document the user writes (a meeting's context or memo), read line by line: headings, paragraphs, quotes,
//  fenced code, and list items that may be nested, numbered, checkboxes, or start with a recording time (`- 04:12 ...`, the line
//  the meeting card adds). Each block keeps the line it came from, so the reader can tick a checkbox in the source text.
//  This is not a full CommonMark parser: these documents are notes, and the editor shows the source, so nothing is lost.
//

import Foundation

nonisolated struct PickyMarkdownDocument: Equatable, Sendable {
    enum ListMarker: Equatable, Sendable {
        case bullet
        case ordered(Int)
        case task(done: Bool)
    }

    enum Block: Equatable, Sendable {
        case heading(level: Int, text: String)
        case paragraph(String)
        case quote(String)
        case code(String)
        /// `indent` counts nesting levels (two spaces or a tab each). `time` is a leading `mm:ss` (or `h:mm:ss`).
        case item(indent: Int, marker: ListMarker, time: String?, text: String, line: Int)
    }

    let blocks: [Block]

    init(_ markdown: String) {
        blocks = Self.parse(markdown)
    }

    // MARK: - Parsing

    private static func parse(_ markdown: String) -> [Block] {
        let lines = Self.lines(of: markdown)
        var blocks: [Block] = []
        var paragraph: [String] = []
        var quote: [String] = []
        var code: [String]?

        func flush() {
            if !paragraph.isEmpty { blocks.append(.paragraph(paragraph.joined(separator: "\n"))); paragraph = [] }
            if !quote.isEmpty { blocks.append(.quote(quote.joined(separator: "\n"))); quote = [] }
        }

        for (index, line) in lines.enumerated() {
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            if var lines = code {
                if trimmed.hasPrefix("```") {
                    blocks.append(.code(lines.joined(separator: "\n")))
                    code = nil
                } else {
                    lines.append(line)
                    code = lines
                }
                continue
            }
            if trimmed.hasPrefix("```") { flush(); code = []; continue }
            if trimmed.isEmpty { flush(); continue }
            if let heading = heading(trimmed) { flush(); blocks.append(heading); continue }
            if let item = item(line, index: index) { flush(); blocks.append(item); continue }
            if trimmed.hasPrefix(">") {
                if !paragraph.isEmpty { flush() }
                quote.append(String(trimmed.dropFirst()).trimmingCharacters(in: .whitespaces))
                continue
            }
            if !quote.isEmpty { flush() }
            paragraph.append(trimmed)
        }
        if let code { blocks.append(.code(code.joined(separator: "\n"))) }
        flush()
        return blocks
    }

    private static func heading(_ trimmed: String) -> Block? {
        let hashes = trimmed.prefix { $0 == "#" }.count
        guard (1...6).contains(hashes) else { return nil }
        let rest = trimmed.dropFirst(hashes)
        guard rest.first == " " else { return nil }
        return .heading(level: hashes, text: rest.trimmingCharacters(in: .whitespaces))
    }

    private static func item(_ line: String, index: Int) -> Block? {
        let parsed = PickyMarkdownLine(line)
        guard let marker = parsed.marker else { return nil }
        var text = parsed.content
        var time: String?
        if let match = text.firstMatch(of: Self.timePattern) {
            time = String(match.1)
            text = String(text[match.range.upperBound...])
        }
        return .item(indent: parsed.indentLevel, marker: marker, time: time, text: text, line: index)
    }

    /// A recording time at the start of an item, followed by a space: `04:12 `, `1:02:03 `.
    nonisolated(unsafe) static let timePattern = #/^((?:\d{1,2}:)?\d{1,3}:\d{2}) /#

    static func lines(of markdown: String) -> [String] {
        markdown.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n")
            .components(separatedBy: "\n")
    }

    // MARK: - Editing from the reader

    /// The document with the checkbox on `line` ticked or cleared; nil when that line is not a checkbox item.
    static func togglingTask(in markdown: String, line: Int) -> String? {
        var lines = lines(of: markdown)
        guard lines.indices.contains(line) else { return nil }
        let parsed = PickyMarkdownLine(lines[line])
        guard case .task(let done)? = parsed.marker else { return nil }
        lines[line] = parsed.replacingMarker(with: .task(done: !done))
        return lines.joined(separator: "\n")
    }
}

/// One source line split into its indent, list marker, and content. The editor's commands and the reader share it.
nonisolated struct PickyMarkdownLine: Equatable, Sendable {
    /// Leading whitespace as written.
    let indent: String
    let marker: PickyMarkdownDocument.ListMarker?
    /// The bullet character (`-`, `*`, `+`) or the ordered delimiter (`.`, `)`), as written.
    let markerSymbol: Character
    let content: String

    var indentLevel: Int {
        indent.reduce(0) { $0 + ($1 == "\t" ? 2 : 1) } / 2
    }

    init(_ line: String) {
        let indent = String(line.prefix { $0 == " " || $0 == "\t" })
        let rest = line.dropFirst(indent.count)
        self.indent = indent
        if let symbol = rest.first, "-*+".contains(symbol), rest.dropFirst().first == " " || rest.count == 1 {
            let afterBullet = rest.dropFirst(2)
            markerSymbol = symbol
            for (box, done) in [("[ ]", false), ("[x]", true), ("[X]", true)] where afterBullet.hasPrefix(box) {
                let after = afterBullet.dropFirst(3)
                if after.isEmpty || after.first == " " {
                    marker = .task(done: done)
                    content = String(after.drop { $0 == " " })
                    return
                }
            }
            marker = .bullet
            content = String(afterBullet)
            return
        }
        let digits = rest.prefix { $0.isNumber }
        if !digits.isEmpty, digits.count <= 9, let number = Int(digits) {
            let after = rest.dropFirst(digits.count)
            if let delimiter = after.first, delimiter == "." || delimiter == ")", after.dropFirst().first == " " || after.count == 1 {
                marker = .ordered(number)
                markerSymbol = delimiter
                content = String(after.dropFirst(2))
                return
            }
        }
        marker = nil
        markerSymbol = "-"
        content = String(rest)
    }

    /// The marker as it is written at the start of the line, including the space after it (`- `, `- [ ] `, `3. `).
    static func markerText(_ marker: PickyMarkdownDocument.ListMarker?, symbol: Character = "-") -> String {
        switch marker {
        case nil: ""
        case .bullet: "\(symbol) "
        case .ordered(let number): "\(number)\(symbol == ")" ? ")" : ".") "
        case .task(let done): "\(symbol) [\(done ? "x" : " ")] "
        }
    }

    func replacingMarker(with marker: PickyMarkdownDocument.ListMarker?) -> String {
        // Keep the symbol the user wrote when the kind of list stays (`*` bullets stay `*`, `1)` stays `1)`).
        let wasOrdered = if case .ordered? = self.marker { true } else { false }
        let isOrdered = if case .ordered? = marker { true } else { false }
        let symbol: Character = if self.marker != nil, wasOrdered == isOrdered { markerSymbol } else { isOrdered ? "." : "-" }
        return indent + Self.markerText(marker, symbol: symbol) + content
    }
}
