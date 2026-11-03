//
//  PickyReportMarkdownModel.swift
//  Picky
//
//  Markdown parsing and presentation models shared by the report viewer and
//  conversation bubbles: blocks, outline, search, and outline layout policy.
//

import Foundation
import SwiftUI

/// Column alignment declared by a GFM table delimiter row (`:--`, `:-:`, `--:`).
enum PickyMarkdownTableAlignment: Equatable {
    case leading, center, trailing
}

/// Agents often write the HTML `<br>` tag for a line break, especially in
/// table cells. The renderers do not interpret HTML, so the tag is mapped to
/// Markdown semantics instead of being shown as literal text. Code spans keep
/// the tag verbatim; fenced code blocks never reach this helper.
enum PickyMarkdownLineBreakTag {
    private static let tag = try! NSRegularExpression(pattern: "<br\\s*/?>", options: [.caseInsensitive])

    /// A line made only of `<br>` tags separates blocks like a blank line.
    static func isStandalone(_ trimmedLine: String) -> Bool {
        guard !trimmedLine.isEmpty else { return false }
        let range = NSRange(trimmedLine.startIndex..., in: trimmedLine)
        let stripped = tag.stringByReplacingMatches(in: trimmedLine, range: range, withTemplate: "")
        return stripped.count < trimmedLine.count
            && stripped.trimmingCharacters(in: .whitespaces).isEmpty
    }

    /// Replaces inline `<br>` tags outside code spans with a newline.
    static func normalizedInline(_ text: String) -> String {
        guard text.range(of: "<br", options: .caseInsensitive) != nil else { return text }
        var output = ""
        var replaced = false
        var index = text.startIndex
        while index < text.endIndex {
            if text[index] == "`" {
                let fenceEnd = text[index...].firstIndex { $0 != "`" } ?? text.endIndex
                let fence = String(text[index..<fenceEnd])
                if let close = closingFence(fence, in: text, from: fenceEnd) {
                    output += text[index..<close]
                    index = close
                } else {
                    output += fence
                    index = fenceEnd
                }
                continue
            }
            if text[index] == "<",
               let match = tag.firstMatch(in: text, range: NSRange(index..., in: text)),
               let range = Range(match.range, in: text), range.lowerBound == index {
                output += "\n"
                replaced = true
                index = range.upperBound
                continue
            }
            output.append(text[index])
            index = text.index(after: index)
        }
        return replaced ? output.trimmingCharacters(in: .newlines) : text
    }

    /// End of the code span opened by `fence`: the next backtick run of the same length.
    private static func closingFence(_ fence: String, in text: String, from start: String.Index) -> String.Index? {
        var index = start
        while index < text.endIndex {
            guard text[index] == "`" else {
                index = text.index(after: index)
                continue
            }
            let runEnd = text[index...].firstIndex { $0 != "`" } ?? text.endIndex
            if text.distance(from: index, to: runEnd) == fence.count { return runEnd }
            index = runEnd
        }
        return nil
    }
}

/// Prepares inline Markdown for Foundation's parser, which follows GFM and
/// CommonMark to the letter in two places that misrender Korean text.
///
/// - A pair of single tildes strikes through, so a sentence with two ranges
///   such as `11~12%` and `250~300` loses everything in between. Only
///   `~~text~~` strikes through here: a lone `~` is escaped.
/// - A `**` or `~~` run with punctuation on its inner side and a letter on
///   its outer side can neither open nor close (the flanking rules), so
///   `**API(v2)**를` shows the asterisks. English puts a space there; Korean
///   attaches the particle. When the outer neighbor is a CJK character, a
///   word joiner goes between the run and the punctuation so the run counts
///   as a delimiter. Renderers remove the joiner with `removingJoiners`.
///
/// Code spans and backslash escapes pass through unchanged.
enum PickyInlineMarkdownSource {
    static let joiner: Character = "\u{2060}"

    static func prepared(_ text: String) -> String {
        guard text.contains("~") || text.contains("*") else { return text }
        let characters = Array(text)
        var output = ""
        var index = 0
        while index < characters.count {
            let character = characters[index]
            if character == "`" {
                let fenceEnd = runEnd(of: character, in: characters, from: index)
                let close = closingFence(length: fenceEnd - index, in: characters, from: fenceEnd) ?? fenceEnd
                output.append(contentsOf: characters[index..<close])
                index = close
                continue
            }
            if character == "\\" {
                let end = min(index + 2, characters.count)
                output.append(contentsOf: characters[index..<end])
                index = end
                continue
            }
            guard character == "~" || character == "*" else {
                output.append(character)
                index += 1
                continue
            }
            let end = runEnd(of: character, in: characters, from: index)
            if character == "~", end - index == 1 {
                output += "\\~"
                index = end
                continue
            }
            let previous = index > 0 ? characters[index - 1] : nil
            let next = end < characters.count ? characters[end] : nil
            if let previous, isPunctuation(previous), let next, isCJK(next) {
                output.append(joiner)
            }
            output.append(contentsOf: characters[index..<end])
            if let previous, isCJK(previous), let next, isPunctuation(next) {
                output.append(joiner)
            }
            index = end
        }
        return output
    }

    static func removingJoiners(_ text: String) -> String {
        text.contains(joiner) ? text.filter { $0 != joiner } : text
    }

    static func removeJoiners(from attributed: inout AttributedString) {
        let joiner = String(joiner)
        while let range = attributed.range(of: joiner) {
            attributed.removeSubrange(range)
        }
    }

    private static func runEnd(of character: Character, in characters: [Character], from start: Int) -> Int {
        var end = start
        while end < characters.count, characters[end] == character { end += 1 }
        return end
    }

    private static func closingFence(length: Int, in characters: [Character], from start: Int) -> Int? {
        var index = start
        while index < characters.count {
            guard characters[index] == "`" else {
                index += 1
                continue
            }
            let end = runEnd(of: "`", in: characters, from: index)
            if end - index == length { return end }
            index = end
        }
        return nil
    }

    private static func isPunctuation(_ character: Character) -> Bool {
        character.isPunctuation || character.isSymbol
    }

    private static func isCJK(_ character: Character) -> Bool {
        guard let scalar = character.unicodeScalars.first else { return false }
        switch scalar.value {
        case 0x1100...0x11FF, 0x3040...0x30FF, 0x3130...0x318F, 0x3400...0x4DBF,
             0x4E00...0x9FFF, 0xAC00...0xD7AF, 0xF900...0xFAFF:
            return true
        default:
            return false
        }
    }
}

struct PickyReportMarkdownRenderer {
    private static let slowBlockParseLogThreshold: TimeInterval = 0.05

    enum Block: Equatable {
        case heading(level: Int, text: String)
        case paragraph(String)
        case bullet(String)
        /// `alignments` has one entry per column.
        case table(headers: [String], rows: [[String]], alignments: [PickyMarkdownTableAlignment])
        case codeBlock(String)
        /// A fence whose info string starts with `mermaid`. Renderers draw it as
        /// a diagram when the layout engine can, and as a code block otherwise.
        case mermaid(String)
        /// Lines that start with `>`, without the markers, joined by newlines.
        case quote(String)

        /// A quote as Markdown source again, for renderers that show it as a plain paragraph.
        static func quotedSource(_ text: String) -> String {
            text.components(separatedBy: "\n").map { $0.isEmpty ? ">" : "> \($0)" }.joined(separator: "\n")
        }
    }

    func blocks(from markdown: String) -> [Block] {
        let key = markdown as NSString
        if let cached = Self.blockCache.object(forKey: key) {
            return cached.blocks
        }
        let startedAt = Date()
        let computed = computeBlocks(from: markdown)
        let elapsed = Date().timeIntervalSince(startedAt)
        if elapsed >= Self.slowBlockParseLogThreshold {
            Self.logSlowMarkdownWork(
                name: "markdown blocks parse slow",
                duration: elapsed,
                details: "markdownChars=\(markdown.count) blocks=\(computed.count)"
            )
        }
        Self.blockCache.setObject(BlockCacheEntry(blocks: computed), forKey: key, cost: markdown.utf8.count)
        return computed
    }

    private func computeBlocks(from markdown: String) -> [Block] {
        var blocks: [Block] = []
        var paragraphLines: [String] = []
        var codeLines: [String] = []
        var openingFenceLength: Int?
        var openingFenceIsMermaid = false
        let lines = markdown.components(separatedBy: .newlines)
        var index = 0

        func fencedBlock() -> Block {
            let body = codeLines.joined(separator: "\n")
            return openingFenceIsMermaid ? .mermaid(body) : .codeBlock(body)
        }

        func flushParagraph() {
            let text = paragraphLines.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
            if !text.isEmpty { blocks.append(.paragraph(text)) }
            paragraphLines.removeAll()
        }

        while index < lines.count {
            let rawLine = lines[index]
            let line = rawLine.trimmingCharacters(in: .whitespacesAndNewlines)
            if let requiredFenceLength = openingFenceLength {
                if line.allSatisfy({ $0 == "`" }), line.count >= requiredFenceLength {
                    blocks.append(fencedBlock())
                    codeLines.removeAll()
                    openingFenceLength = nil
                } else {
                    codeLines.append(rawLine)
                }
                index += 1
                continue
            }

            let fenceLength = line.prefix(while: { $0 == "`" }).count
            if fenceLength >= 3 {
                flushParagraph()
                openingFenceLength = fenceLength
                let info = line.dropFirst(fenceLength).trimmingCharacters(in: .whitespaces)
                openingFenceIsMermaid = info.split(separator: " ").first?.lowercased() == "mermaid"
                index += 1
                continue
            }

            if let table = parseTable(lines: lines, startingAt: index) {
                flushParagraph()
                blocks.append(table.block)
                index = table.nextIndex
                continue
            }

            if line.isEmpty || PickyMarkdownLineBreakTag.isStandalone(line) {
                flushParagraph()
                index += 1
                continue
            }

            if let heading = parseHeading(line) {
                flushParagraph()
                blocks.append(heading)
                index += 1
                continue
            }

            if line.hasPrefix(">") {
                flushParagraph()
                var quoted: [String] = []
                while index < lines.count {
                    let next = lines[index].trimmingCharacters(in: .whitespaces)
                    guard next.hasPrefix(">") else { break }
                    let body = next.dropFirst()
                    quoted.append(String(body.first == " " ? body.dropFirst() : body))
                    index += 1
                }
                blocks.append(.quote(quoted.joined(separator: "\n").trimmingCharacters(in: .newlines)))
                continue
            }

            if line.hasPrefix("- ") {
                flushParagraph()
                blocks.append(.bullet(String(line.dropFirst(2))))
                index += 1
                continue
            }

            paragraphLines.append(rawLine)
            index += 1
        }

        if openingFenceLength != nil {
            blocks.append(fencedBlock())
        }
        flushParagraph()
        return blocks
    }

    func inlineAttributedString(for markdown: String, strongEmphasisFont: Font? = nil) -> AttributedString {
        let key = markdown as NSString
        var value: AttributedString
        if let cached = Self.inlineCache.object(forKey: key) {
            value = cached.value
        } else {
            value = computeInlineAttributedString(for: markdown)
            Self.inlineCache.setObject(InlineCacheEntry(value: value), forKey: key, cost: markdown.utf8.count)
        }
        // Keep the cached Markdown neutral. A Hub render must not change the
        // default strong-emphasis treatment in standalone transcript/report views.
        if let strongEmphasisFont {
            for run in value.runs {
                guard var intent = run.inlinePresentationIntent, intent.contains(.stronglyEmphasized) else { continue }
                intent.remove(.stronglyEmphasized)
                value[run.range].inlinePresentationIntent = intent
                var font = strongEmphasisFont
                if intent.contains(.code) { font = font.monospaced() }
                if intent.contains(.emphasized) { font = font.italic() }
                value[run.range].font = font
            }
        }
        return value
    }

    private func computeInlineAttributedString(for markdown: String) -> AttributedString {
        let markdown = PickyMarkdownLineBreakTag.normalizedInline(markdown)
        let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        if var attributed = try? AttributedString(
            markdown: PickyInlineMarkdownSource.prepared(markdown),
            options: options
        ) {
            PickyInlineMarkdownSource.removeJoiners(from: &attributed)
            return attributed
        }
        return AttributedString(markdown)
    }

    private func parseTable(lines: [String], startingAt index: Int) -> (block: Block, nextIndex: Int)? {
        guard index + 1 < lines.count,
              let headerCells = parsePipeRow(lines[index]),
              let separatorCells = parsePipeRow(lines[index + 1]),
              isTableSeparator(cells: separatorCells) else { return nil }
        let columnCount = max(headerCells.count, separatorCells.count)
        guard columnCount >= 2 else { return nil }

        var rows: [[String]] = []
        var nextIndex = index + 2
        while nextIndex < lines.count {
            let line = lines[nextIndex].trimmingCharacters(in: .whitespacesAndNewlines)
            guard !line.isEmpty, let cells = parsePipeRow(lines[nextIndex]) else { break }
            if isTableSeparator(cells: cells) { break }
            rows.append(normalizedCells(cells, count: columnCount))
            nextIndex += 1
        }

        let alignments = (0..<columnCount).map { column in
            column < separatorCells.count ? Self.tableAlignment(separatorCell: separatorCells[column]) : .leading
        }
        return (
            .table(headers: normalizedCells(headerCells, count: columnCount), rows: rows, alignments: alignments),
            nextIndex
        )
    }

    private func parsePipeRow(_ line: String) -> [String]? {
        let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.contains("|") else { return nil }
        var body = trimmed
        if body.first == "|" { body.removeFirst() }
        if body.last == "|" { body.removeLast() }
        let cells = body.split(separator: "|", omittingEmptySubsequences: false)
            .map { String($0).trimmingCharacters(in: .whitespacesAndNewlines) }
        return cells.count >= 2 ? cells : nil
    }

    /// GFM delimiter cells need at least one `-`, optionally wrapped in
    /// colons, so `:-:` and `-` are valid. Requiring three dashes used to drop
    /// aligned tables into plain paragraphs with literal pipes.
    private func isTableSeparator(cells: [String]) -> Bool {
        cells.count >= 2 && cells.allSatisfy { cell in
            let stripped = cell.replacingOccurrences(of: " ", with: "")
            var core = Substring(stripped)
            if core.first == ":" { core.removeFirst() }
            if core.last == ":" { core.removeLast() }
            return !core.isEmpty && core.allSatisfy { $0 == "-" }
        }
    }

    private static func tableAlignment(separatorCell: String) -> PickyMarkdownTableAlignment {
        let stripped = separatorCell.replacingOccurrences(of: " ", with: "")
        switch (stripped.hasPrefix(":"), stripped.hasSuffix(":")) {
        case (true, true): return .center
        case (false, true): return .trailing
        default: return .leading
        }
    }

    private func normalizedCells(_ cells: [String], count: Int) -> [String] {
        if cells.count == count { return cells }
        if cells.count < count { return cells + Array(repeating: "", count: count - cells.count) }
        return Array(cells.prefix(count - 1)) + [cells.dropFirst(count - 1).joined(separator: " | ")]
    }

    private func parseHeading(_ line: String) -> Block? {
        let markerCount = line.prefix(while: { $0 == "#" }).count
        guard markerCount > 0, markerCount <= 6 else { return nil }
        let remainder = line.dropFirst(markerCount)
        guard remainder.first == " " else { return nil }
        let text = remainder.dropFirst().trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return nil }
        return .heading(level: markerCount, text: text)
    }

    // Shared across all renderer instances. NSCache is thread-safe and evicts under memory pressure.
    private static let blockCache: NSCache<NSString, BlockCacheEntry> = {
        let cache = NSCache<NSString, BlockCacheEntry>()
        cache.countLimit = 256
        cache.totalCostLimit = 2 * 1024 * 1024
        return cache
    }()

    private static let inlineCache: NSCache<NSString, InlineCacheEntry> = {
        let cache = NSCache<NSString, InlineCacheEntry>()
        cache.countLimit = 1024
        cache.totalCostLimit = 1 * 1024 * 1024
        return cache
    }()

    private static func logSlowMarkdownWork(name: String, duration: TimeInterval, details: String) {
        PickyLog.noticeRateLimited(
            .markdown,
            key: "markdown.renderer.\(name)",
            cooldown: 5,
            prefix: "🧾 Picky markdown —",
            message: "\(name) durationMs=\(milliseconds(duration)) \(details)"
        )
    }

    private static func milliseconds(_ interval: TimeInterval) -> Int {
        max(0, Int((interval * 1_000).rounded()))
    }

    private final class BlockCacheEntry {
        let blocks: [Block]
        init(blocks: [Block]) { self.blocks = blocks }
    }

    private final class InlineCacheEntry {
        let value: AttributedString
        init(value: AttributedString) { self.value = value }
    }
}

/// Stable, presentation-ready identity for a parsed report block. The identity
/// combines its source index with a deterministic content hash so navigation can
/// survive a report refresh when the nearby block did not change.
struct PickyReportBlockPresentation: Identifiable, Equatable {
    let id: String
    let block: PickyReportMarkdownRenderer.Block
    let plainText: String

    static func blocks(from markdown: String, renderer: PickyReportMarkdownRenderer = PickyReportMarkdownRenderer()) -> [Self] {
        renderer.blocks(from: markdown).enumerated().map { index, block in
            Self(index: index, block: block, renderer: renderer)
        }
    }

    init(index: Int, block: PickyReportMarkdownRenderer.Block, renderer: PickyReportMarkdownRenderer = PickyReportMarkdownRenderer()) {
        self.id = "report-block-\(index)-\(Self.stableHash(for: Self.sourceText(for: block)))"
        self.block = block
        self.plainText = Self.plainText(for: block, renderer: renderer)
    }

    private static func sourceText(for block: PickyReportMarkdownRenderer.Block) -> String {
        switch block {
        case .heading(let level, let text): "heading|\(level)|\(text)"
        case .paragraph(let text): "paragraph|\(text)"
        case .bullet(let text): "bullet|\(text)"
        case .table(let headers, let rows, _): "table|\(headers.joined(separator: "|"))|\(rows.map { $0.joined(separator: "|") }.joined(separator: "\\n"))"
        case .codeBlock(let text): "code|\(text)"
        case .mermaid(let text): "mermaid|\(text)"
        case .quote(let text): "quote|\(text)"
        }
    }

    private static func plainText(for block: PickyReportMarkdownRenderer.Block, renderer: PickyReportMarkdownRenderer) -> String {
        func rendered(_ markdown: String) -> String {
            String(renderer.inlineAttributedString(for: markdown).characters)
        }

        switch block {
        case .heading(_, let text), .paragraph(let text), .bullet(let text), .codeBlock(let text), .mermaid(let text), .quote(let text):
            return rendered(text)
        case .table(let headers, let rows, _):
            return ([headers] + rows).flatMap { $0 }.map(rendered).joined(separator: " ")
        }
    }

    private static func stableHash(for text: String) -> String {
        // FNV-1a is deliberately deterministic (unlike Swift's randomized
        // `Hasher`) and needs no additional framework dependency.
        var hash: UInt64 = 14_695_981_039_346_656_037
        for byte in text.utf8 {
            hash ^= UInt64(byte)
            hash &*= 1_099_511_628_211
        }
        return String(hash, radix: 16)
    }
}

struct PickyReportOutlineEntry: Identifiable, Equatable {
    /// The outline row must not reuse the report block's identity. A
    /// `ScrollViewReader` searches every enclosed scroll view for the target ID,
    /// so duplicate IDs can route navigation back to the outline's own scroll
    /// view instead of the report body.
    let id: String
    let targetBlockID: String
    let level: Int
    let title: String

    static func entries(from blocks: [PickyReportBlockPresentation]) -> [Self] {
        blocks.compactMap { block in
            guard case .heading(let level, let title) = block.block, (1...3).contains(level) else { return nil }
            return Self(
                id: "report-outline-\(block.id)",
                targetBlockID: block.id,
                level: level,
                title: title
            )
        }
    }
}

struct PickyReportSearchState: Equatable {
    private(set) var query = ""
    private(set) var matches: [String] = []
    private(set) var currentIndex: Int?

    var currentMatchID: String? {
        guard let currentIndex, matches.indices.contains(currentIndex) else { return nil }
        return matches[currentIndex]
    }

    mutating func update(query: String, in blocks: [PickyReportBlockPresentation]) {
        self.query = query
        let term = query.trimmingCharacters(in: .whitespacesAndNewlines)
        matches = term.isEmpty ? [] : blocks.compactMap { block in
            block.plainText.localizedCaseInsensitiveContains(term) ? block.id : nil
        }
        currentIndex = matches.isEmpty ? nil : 0
    }

    mutating func selectNext() {
        guard !matches.isEmpty else { return }
        currentIndex = ((currentIndex ?? -1) + 1) % matches.count
    }

    mutating func selectPrevious() {
        guard !matches.isEmpty else { return }
        currentIndex = ((currentIndex ?? 0) - 1 + matches.count) % matches.count
    }
}

enum PickyReportOutlinePresentationMode: Equatable {
    case pushed
    case overlay
}

/// Keeps the report's readable text column at or above 500pt when the outline
/// occupies layout space. The 48pt content inset and 1pt divider are included
/// so this policy reflects the actual column available to report prose.
enum PickyReportOutlineLayoutPolicy {
    static let sidebarWidth: CGFloat = 192
    static let contentHorizontalInsets: CGFloat = 48
    static let dividerWidth: CGFloat = 1
    static let minimumReadingColumnWidth: CGFloat = 500

    static let minimumPushedViewerWidth = sidebarWidth + dividerWidth + contentHorizontalInsets + minimumReadingColumnWidth

    static func presentationMode(forViewerWidth width: CGFloat) -> PickyReportOutlinePresentationMode {
        width >= minimumPushedViewerWidth ? .pushed : .overlay
    }

    static func readingColumnWidth(forPushedViewerWidth width: CGFloat) -> CGFloat {
        max(0, width - sidebarWidth - dividerWidth - contentHorizontalInsets)
    }
}
