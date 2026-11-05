//
//  PickyMarkdownEditing.swift
//  Picky
//
//  What the Markdown editor's toolbar and keys do to the source text: bold, heading, list, and checkbox toggles, continuing a
//  list on Return, indenting list items with Tab, and inserting a recording time. Each command reads the text and the selection
//  and returns one replacement, so the editor applies it as a single undoable change. Ranges are UTF-16, like NSTextView's.
//

import Foundation

nonisolated struct PickyMarkdownEdit: Equatable, Sendable {
    /// The part of the old text to replace.
    let range: NSRange
    let replacement: String
    /// The selection afterwards, in the new text.
    let selection: NSRange

    func applied(to text: String) -> String {
        (text as NSString).replacingCharacters(in: range, with: replacement)
    }
}

nonisolated enum PickyMarkdownEditing {
    enum LineStyle: Equatable, Sendable {
        case heading
        case bullet
        case task
    }

    // MARK: - Bold

    /// Wraps the selection in `**`, or unwraps it when it is already bold. With nothing selected it leaves the caret between `****`.
    static func toggleBold(in text: String, selection: NSRange) -> PickyMarkdownEdit {
        let ns = text as NSString
        let marker = "**"
        let markerLength = 2
        if selection.length == 0 {
            return PickyMarkdownEdit(range: selection, replacement: marker + marker, selection: NSRange(location: selection.location + markerLength, length: 0))
        }
        let selected = ns.substring(with: selection)
        let before = NSRange(location: selection.location - markerLength, length: markerLength)
        let after = NSRange(location: NSMaxRange(selection), length: markerLength)
        if before.location >= 0, NSMaxRange(after) <= ns.length, ns.substring(with: before) == marker, ns.substring(with: after) == marker {
            return PickyMarkdownEdit(range: NSRange(location: before.location, length: selection.length + 2 * markerLength), replacement: selected,
                                     selection: NSRange(location: before.location, length: selection.length))
        }
        if selected.count >= 2 * markerLength, selected.hasPrefix(marker), selected.hasSuffix(marker) {
            let inner = String(selected.dropFirst(markerLength).dropLast(markerLength))
            return PickyMarkdownEdit(range: selection, replacement: inner, selection: NSRange(location: selection.location, length: (inner as NSString).length))
        }
        return PickyMarkdownEdit(range: selection, replacement: marker + selected + marker,
                                 selection: NSRange(location: selection.location + markerLength, length: selection.length))
    }

    // MARK: - Line styles

    /// Turns the selected lines into headings, bullets, or checkboxes; when every one already is, turns them back into plain lines.
    /// Blank lines in a selection of several are left alone.
    static func toggle(_ style: LineStyle, in text: String, selection: NSRange) -> PickyMarkdownEdit {
        let ns = text as NSString
        let block = lineBlock(of: ns, selection: selection)
        let lines = ns.substring(with: block).components(separatedBy: "\n")
        let considered = lines.count == 1 ? lines : lines.filter { !$0.trimmingCharacters(in: .whitespaces).isEmpty }
        let removing = !considered.isEmpty && considered.allSatisfy { has(style, $0) }
        let newLines = lines.map { line in
            guard lines.count == 1 || !line.trimmingCharacters(in: .whitespaces).isEmpty else { return line }
            return removing ? plain(line) : apply(style, to: line)
        }
        let replacement = newLines.joined(separator: "\n")
        let newSelection: NSRange
        if selection.length == 0, lines.count == 1 {
            // The caret keeps its place in the words; one inside the old marker lands after the new one.
            let offset = selection.location - block.location
            let oldPrefix = (prefix(of: lines[0]) as NSString).length
            let newPrefix = (prefix(of: newLines[0]) as NSString).length
            let inWords = max(0, offset - oldPrefix)
            newSelection = NSRange(location: block.location + newPrefix + inWords, length: 0)
        } else {
            newSelection = NSRange(location: block.location, length: (replacement as NSString).length)
        }
        return PickyMarkdownEdit(range: block, replacement: replacement, selection: newSelection)
    }

    private static func has(_ style: LineStyle, _ line: String) -> Bool {
        switch style {
        case .heading: return headingPrefix(of: line) != nil
        case .bullet: return PickyMarkdownLine(line).marker == .bullet
        case .task: if case .task? = PickyMarkdownLine(line).marker { return true } else { return false }
        }
    }

    private static func apply(_ style: LineStyle, to line: String) -> String {
        let words = content(of: line)
        let parsed = PickyMarkdownLine(line)
        switch style {
        case .heading:
            return "## " + words
        case .bullet:
            return parsed.indent + PickyMarkdownLine.markerText(.bullet, symbol: bulletSymbol(parsed)) + words
        case .task:
            return parsed.indent + PickyMarkdownLine.markerText(.task(done: false), symbol: bulletSymbol(parsed)) + words
        }
    }

    private static func bulletSymbol(_ line: PickyMarkdownLine) -> Character {
        switch line.marker {
        case .bullet?, .task?: line.markerSymbol
        default: "-"
        }
    }

    /// The line without its heading or list marker, keeping its indent for a list item.
    private static func plain(_ line: String) -> String {
        if headingPrefix(of: line) != nil { return content(of: line) }
        let parsed = PickyMarkdownLine(line)
        return parsed.indent + parsed.content
    }

    /// The words of a line, without indent, heading hashes, or list marker.
    private static func content(of line: String) -> String {
        if let heading = headingPrefix(of: line) { return String(line.dropFirst(heading.count)) }
        return PickyMarkdownLine(line).content
    }

    /// Everything before the words: indent and marker, or heading hashes.
    private static func prefix(of line: String) -> String {
        if let heading = headingPrefix(of: line) { return heading }
        let parsed = PickyMarkdownLine(line)
        guard parsed.marker != nil else { return parsed.indent }
        return String(line.prefix(line.count - parsed.content.count))
    }

    private static func headingPrefix(of line: String) -> String? {
        let hashes = line.prefix { $0 == "#" }.count
        guard (1...6).contains(hashes) else { return nil }
        let afterHashes = line.dropFirst(hashes)
        guard afterHashes.first == " " else { return nil }
        return String(line.prefix(hashes + 1 + afterHashes.dropFirst().prefix { $0 == " " }.count))
    }

    // MARK: - Return and Tab

    /// Return inside a list item starts the next item (an open checkbox, the next number). Return on an empty item ends the list:
    /// a nested one moves out a level, a top-level one loses its marker. Nil lets the editor insert a plain line break.
    static func newline(in text: String, selection: NSRange) -> PickyMarkdownEdit? {
        let ns = text as NSString
        let lineRange = ns.lineRange(for: NSRange(location: selection.location, length: 0))
        let line = ns.substring(with: lineRange).trimmingCharacters(in: CharacterSet(charactersIn: "\n"))
        let parsed = PickyMarkdownLine(line)
        guard let marker = parsed.marker else { return nil }
        let prefixLength = (prefix(of: line) as NSString).length
        guard selection.location - lineRange.location >= prefixLength else { return nil }
        if parsed.content.trimmingCharacters(in: .whitespaces).isEmpty, selection.length == 0 {
            let lineOnly = NSRange(location: lineRange.location, length: (line as NSString).length)
            let replacement = parsed.indentLevel > 0 ? outdented(line) : ""
            return PickyMarkdownEdit(range: lineOnly, replacement: replacement,
                                     selection: NSRange(location: lineRange.location + (replacement as NSString).length, length: 0))
        }
        let next: PickyMarkdownDocument.ListMarker = switch marker {
        case .bullet: .bullet
        case .ordered(let number): .ordered(number + 1)
        case .task: .task(done: false)
        }
        let insertion = "\n" + parsed.indent + PickyMarkdownLine.markerText(next, symbol: parsed.markerSymbol)
        return PickyMarkdownEdit(range: selection, replacement: insertion,
                                 selection: NSRange(location: selection.location + (insertion as NSString).length, length: 0))
    }

    /// Tab moves the selected list items in a level, Shift-Tab out. Nil when a selected line is not a list item, so Tab does what
    /// it does elsewhere.
    static func indent(in text: String, selection: NSRange, outdent: Bool) -> PickyMarkdownEdit? {
        let ns = text as NSString
        let block = lineBlock(of: ns, selection: selection)
        let lines = ns.substring(with: block).components(separatedBy: "\n")
        guard lines.allSatisfy({ $0.trimmingCharacters(in: .whitespaces).isEmpty || PickyMarkdownLine($0).marker != nil }),
              lines.contains(where: { PickyMarkdownLine($0).marker != nil }) else { return nil }
        let newLines = lines.map { line -> String in
            guard PickyMarkdownLine(line).marker != nil else { return line }
            return outdent ? outdented(line) : "  " + line
        }
        let replacement = newLines.joined(separator: "\n")
        if selection.length == 0, lines.count == 1 {
            let shift = (replacement as NSString).length - (lines[0] as NSString).length
            return PickyMarkdownEdit(range: block, replacement: replacement,
                                     selection: NSRange(location: max(block.location, selection.location + shift), length: 0))
        }
        return PickyMarkdownEdit(range: block, replacement: replacement, selection: NSRange(location: block.location, length: (replacement as NSString).length))
    }

    private static func outdented(_ line: String) -> String {
        if line.hasPrefix("\t") { return String(line.dropFirst()) }
        let spaces = line.prefix { $0 == " " }.count
        return String(line.dropFirst(min(2, spaces)))
    }

    // MARK: - Recording time

    /// Puts a recording time (`04:12`) where the user writes: a new item on an empty line, after the marker of an item, or at the caret.
    static func insertTime(_ time: String, in text: String, selection: NSRange) -> PickyMarkdownEdit {
        let ns = text as NSString
        let lineRange = ns.lineRange(for: NSRange(location: selection.location, length: 0))
        let line = ns.substring(with: lineRange).trimmingCharacters(in: CharacterSet(charactersIn: "\n"))
        if line.trimmingCharacters(in: .whitespaces).isEmpty, selection.length == 0 {
            let lineOnly = NSRange(location: lineRange.location, length: (line as NSString).length)
            let replacement = "- \(time) "
            return PickyMarkdownEdit(range: lineOnly, replacement: replacement,
                                     selection: NSRange(location: lineRange.location + (replacement as NSString).length, length: 0))
        }
        let inserted = "\(time) "
        return PickyMarkdownEdit(range: selection, replacement: inserted, selection: NSRange(location: selection.location + (inserted as NSString).length, length: 0))
    }

    // MARK: - Helpers

    /// The whole lines the selection touches, without the final line break.
    private static func lineBlock(of ns: NSString, selection: NSRange) -> NSRange {
        // A selection that ends right after a line break does not take the next line.
        var effective = selection
        if selection.length > 0, ns.character(at: NSMaxRange(selection) - 1) == 10 { effective.length -= 1 }
        var range = ns.lineRange(for: effective)
        if range.length > 0, ns.character(at: NSMaxRange(range) - 1) == 10 { range.length -= 1 }
        return range
    }
}
