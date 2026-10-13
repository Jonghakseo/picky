//
//  PickyUnifiedDiffParser.swift
//  Picky
//
//  Parses `git diff` output into per-file hunks with old/new line numbers.
//  Hunk bodies are read by the counts in each `@@` header, so a removed line
//  such as `-- comment` (rendered `--- comment`) is never mistaken for a file
//  header.
//

import Foundation

nonisolated enum PickyUnifiedDiffParser {
    static func parse(_ patch: String) -> [PickyReviewFileDiff] {
        var files: [PickyReviewFileDiff] = []
        var file: FileBuilder?
        var hunk: HunkBuilder?

        func closeHunk() {
            if let finished = hunk { file?.hunks.append(finished.build()) }
            hunk = nil
        }
        func closeFile() {
            closeHunk()
            if let finished = file?.build() { files.append(finished) }
            file = nil
        }

        // Swift reads "\r\n" as one Character, so splitting on "\n" alone would
        // join every line of a CRLF file, and the next file's header, into one.
        for raw in patch.split(omittingEmptySubsequences: false, whereSeparator: { $0 == "\n" || $0 == "\r\n" }) {
            let line = raw.hasSuffix("\r") ? raw.dropLast() : raw

            if var current = hunk, current.expectsMoreLines {
                if current.consume(line) {
                    hunk = current
                    continue
                }
                // A header-shaped line before the counts are met means the
                // patch was cut short; finish the hunk and read it as metadata.
                closeHunk()
            } else if hunk != nil, line.hasPrefix("\\") {
                // "\ No newline at end of file" trails the last line of a hunk.
                continue
            }

            if line.hasPrefix("diff --git ") {
                closeFile()
                file = FileBuilder(headerPath: headerPath(line.dropFirst("diff --git ".count)))
                continue
            }
            guard file != nil else { continue }

            if line.hasPrefix("@@") {
                closeHunk()
                hunk = HunkBuilder(header: String(line))
            } else if line.hasPrefix("new file mode") {
                file?.status = .added
                file?.newMode = modeValue(line, prefix: "new file mode")
            } else if line.hasPrefix("deleted file mode") {
                file?.status = .deleted
                file?.oldMode = modeValue(line, prefix: "deleted file mode")
            } else if line.hasPrefix("old mode ") {
                file?.oldMode = String(line.dropFirst("old mode ".count))
            } else if line.hasPrefix("new mode ") {
                file?.newMode = String(line.dropFirst("new mode ".count))
            } else if line.hasPrefix("rename from ") {
                file?.previousPath = unquote(line.dropFirst("rename from ".count))
                file?.status = .renamed
            } else if line.hasPrefix("rename to ") {
                file?.renamedPath = unquote(line.dropFirst("rename to ".count))
                file?.status = .renamed
            } else if line.hasPrefix("--- ") {
                file?.oldPath = markerPath(line.dropFirst(4), prefix: "a/")
            } else if line.hasPrefix("+++ ") {
                file?.newPath = markerPath(line.dropFirst(4), prefix: "b/")
            } else if line.hasPrefix("Binary files ") || line.hasPrefix("GIT binary patch") {
                file?.isBinary = true
            }
        }
        closeFile()
        // A type change (regular file ↔ symlink) arrives as a deletion and an
        // addition of the same path; they are one file to review.
        return PickyReviewFileDiff.coalesced(files)
    }

    private static func modeValue(_ line: Substring, prefix: String) -> String? {
        let mode = line.dropFirst(prefix.count).trimmingCharacters(in: .whitespaces)
        return mode.isEmpty ? nil : mode
    }

    /// A text file Git does not track yet, shown as an addition of every line.
    /// Line counting matches the HUD chip: a final line without a newline counts.
    static func addedFileDiff(path: String, text: String, isTruncated: Bool) -> PickyReviewFileDiff {
        var lines = text.components(separatedBy: "\n")
        if lines.last == "" { lines.removeLast() }
        let diffLines = lines.enumerated().map { index, line in
            PickyReviewDiffLine(
                kind: .addition,
                oldNumber: 0,
                newNumber: index + 1,
                text: line.hasSuffix("\r") ? String(line.dropLast()) : line
            )
        }
        let hunks = diffLines.isEmpty ? [] : [PickyReviewHunk(header: "@@ -0,0 +1,\(diffLines.count) @@", lines: diffLines)]
        return PickyReviewFileDiff(path: path, status: .added, isTruncated: isTruncated, hunks: hunks)
    }

    /// `@@ -a[,b] +c[,d] @@ …`; an omitted count means one line. When a side
    /// has no lines, its start is the line just before the change.
    static func hunkRanges(in header: String) -> (oldStart: Int, oldCount: Int, newStart: Int, newCount: Int) {
        let parts = header.split(separator: " ")
        func parse(_ part: Substring?) -> (Int, Int) {
            guard let part else { return (0, 0) }
            let fields = part.dropFirst().split(separator: ",", omittingEmptySubsequences: false)
            let start = Int(fields.first ?? "") ?? 0
            let count = fields.count > 1 ? Int(fields[1]) ?? 0 : 1
            return (start, count)
        }
        let old = parse(parts.first { $0.hasPrefix("-") })
        let new = parse(parts.first { $0.hasPrefix("+") })
        return (old.0, old.1, new.0, new.1)
    }

    // MARK: - Paths

    /// `diff --git a/<path> b/<path>` is only unambiguous when both sides match,
    /// which is the case for every non-rename. Renames carry `rename to`.
    static func headerPath(_ rest: Substring) -> String? {
        if rest.hasPrefix("\"") {
            let tokens = quotedTokens(rest)
            guard tokens.count == 2 else { return nil }
            return stripPrefix(tokens[1], "b/")
        }
        let text = String(rest)
        guard text.hasPrefix("a/"), text.count >= 5, (text.count - 5) % 2 == 0 else { return nil }
        let pathLength = (text.count - 5) / 2
        let first = text.dropFirst(2).prefix(pathLength)
        let second = text.suffix(pathLength)
        guard text.dropFirst(2 + pathLength).hasPrefix(" b/"), first == second else { return nil }
        return String(first)
    }

    private static func markerPath(_ value: Substring, prefix: String) -> String? {
        var text = value
        // Git appends a tab to these lines when the name contains a space.
        if text.hasSuffix("\t") { text = text.dropLast() }
        if text == "/dev/null" { return nil }
        return stripPrefix(unquote(text), prefix)
    }

    private static func stripPrefix(_ path: String, _ prefix: String) -> String {
        path.hasPrefix(prefix) ? String(path.dropFirst(prefix.count)) : path
    }

    private static func quotedTokens(_ text: Substring) -> [String] {
        var tokens: [String] = []
        var remainder = text
        while !remainder.isEmpty {
            if remainder.hasPrefix("\"") {
                guard let end = closingQuoteIndex(in: remainder) else { return tokens }
                tokens.append(unquote(remainder[remainder.startIndex...end]))
                remainder = remainder[remainder.index(after: end)...].drop { $0 == " " }
            } else {
                let token = remainder.prefix { $0 != " " }
                tokens.append(String(token))
                remainder = remainder.dropFirst(token.count).drop { $0 == " " }
            }
        }
        return tokens
    }

    private static func closingQuoteIndex(in text: Substring) -> Substring.Index? {
        var index = text.index(after: text.startIndex)
        var escaped = false
        while index < text.endIndex {
            let character = text[index]
            if escaped {
                escaped = false
            } else if character == "\\" {
                escaped = true
            } else if character == "\"" {
                return index
            }
            index = text.index(after: index)
        }
        return nil
    }

    /// Decodes Git's C-style quoting, including octal-escaped UTF-8 bytes.
    static func unquote(_ value: Substring) -> String {
        guard value.count >= 2, value.hasPrefix("\""), value.hasSuffix("\"") else { return String(value) }
        let body = Array(value.dropFirst().dropLast().utf8)
        var bytes: [UInt8] = []
        var index = 0
        while index < body.count {
            let byte = body[index]
            guard byte == UInt8(ascii: "\\"), index + 1 < body.count else {
                bytes.append(byte)
                index += 1
                continue
            }
            let next = body[index + 1]
            switch next {
            case UInt8(ascii: "n"): bytes.append(0x0A); index += 2
            case UInt8(ascii: "t"): bytes.append(0x09); index += 2
            case UInt8(ascii: "r"): bytes.append(0x0D); index += 2
            case UInt8(ascii: "\""), UInt8(ascii: "\\"): bytes.append(next); index += 2
            case UInt8(ascii: "0")...UInt8(ascii: "7"):
                var value: UInt8 = 0
                var consumed = 0
                while consumed < 3, index + 1 + consumed < body.count,
                      (UInt8(ascii: "0")...UInt8(ascii: "7")).contains(body[index + 1 + consumed]) {
                    value = value &* 8 &+ (body[index + 1 + consumed] - UInt8(ascii: "0"))
                    consumed += 1
                }
                bytes.append(value)
                index += 1 + consumed
            default:
                bytes.append(next)
                index += 2
            }
        }
        return String(decoding: bytes, as: UTF8.self)
    }

    // MARK: - Builders

    private struct FileBuilder {
        let headerPath: String?
        var oldPath: String?
        var newPath: String?
        var renamedPath: String?
        var previousPath: String?
        var status: PickyReviewFileStatus = .modified
        var isBinary = false
        var oldMode: String?
        var newMode: String?
        var hunks: [PickyReviewHunk] = []

        init(headerPath: String?) {
            self.headerPath = headerPath
        }

        func build() -> PickyReviewFileDiff? {
            let path = renamedPath ?? newPath ?? oldPath ?? headerPath
            guard let path, !path.isEmpty else { return nil }
            return PickyReviewFileDiff(
                path: path,
                previousPath: status == .renamed ? previousPath : nil,
                status: status,
                isBinary: isBinary,
                oldMode: oldMode,
                newMode: newMode,
                hunks: hunks
            )
        }
    }

    private struct HunkBuilder {
        let header: String
        private var oldNumber: Int
        private var newNumber: Int
        private var oldRemaining: Int
        private var newRemaining: Int
        private var lines: [PickyReviewDiffLine] = []

        init(header: String) {
            self.header = header
            let ranges = PickyUnifiedDiffParser.hunkRanges(in: header)
            oldNumber = ranges.oldStart
            newNumber = ranges.newStart
            oldRemaining = ranges.oldCount
            newRemaining = ranges.newCount
        }

        var expectsMoreLines: Bool { oldRemaining > 0 || newRemaining > 0 }

        /// Returns false when `line` is not hunk content.
        mutating func consume(_ line: Substring) -> Bool {
            guard let marker = line.first else {
                // Some tools strip the single space of an empty context line.
                appendContext("")
                return true
            }
            let text = String(line.dropFirst())
            switch marker {
            case " ":
                appendContext(text)
            case "+":
                guard newRemaining > 0 else { return false }
                lines.append(PickyReviewDiffLine(kind: .addition, oldNumber: 0, newNumber: newNumber, text: text))
                newNumber += 1
                newRemaining -= 1
            case "-":
                guard oldRemaining > 0 else { return false }
                lines.append(PickyReviewDiffLine(kind: .deletion, oldNumber: oldNumber, newNumber: 0, text: text))
                oldNumber += 1
                oldRemaining -= 1
            case "\\":
                break
            default:
                return false
            }
            return true
        }

        private mutating func appendContext(_ text: String) {
            lines.append(PickyReviewDiffLine(kind: .context, oldNumber: oldNumber, newNumber: newNumber, text: text))
            oldNumber += 1
            newNumber += 1
            oldRemaining = max(0, oldRemaining - 1)
            newRemaining = max(0, newRemaining - 1)
        }

        func build() -> PickyReviewHunk {
            PickyReviewHunk(header: header, lines: lines)
        }
    }
}
