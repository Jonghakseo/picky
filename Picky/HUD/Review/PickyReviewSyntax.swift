//
//  PickyReviewSyntax.swift
//  Picky
//
//  Syntax colors for the review window. The PickySyntax package parses code
//  with tree-sitter; this file decides which files get colors, splits a hunk
//  into its old and new text so each side parses as real code, and caches
//  results by content so a refresh that leaves a hunk unchanged reuses them.
//

import Foundation
import PickySyntax

nonisolated enum PickyReviewSyntaxLanguage: String, CaseIterable, Sendable {
    case swift
    case javascript
    case typescript
    case tsx
    case json
    case bash
    case html
    case css
    case scss
    case yaml
    case python
    case go
    case markdown
    case toml
    case dockerfile
    case hcl
    case sql
    case rust
    case java
    case c
    case objc
    case vue
    case kotlin
    case ruby
    case cpp
    case csharp
    case php
    case lua
    case xml

    /// The grammar for a file, by extension or well-known name. Nil keeps the
    /// file in the plain text color.
    static func language(forPath path: String) -> PickyReviewSyntaxLanguage? {
        let name = (path as NSString).lastPathComponent.lowercased()
        switch name {
        case "package.resolved": return .json
        case ".bashrc", ".bash_profile", ".zshrc", ".zprofile", ".profile": return .bash
        case "dockerfile", "containerfile": return .dockerfile
        case "cargo.lock", "poetry.lock", "uv.lock", "pipfile": return .toml
        case "gemfile", "rakefile", "podfile", "fastfile", "appfile", "matchfile", "brewfile", "dangerfile": return .ruby
        // .NET configuration files; other `.config` files can be anything.
        case "web.config", "app.config", "nuget.config", "packages.config": return .xml
        default: break
        }
        // Dockerfile.dev, Dockerfile.prod
        if name.hasPrefix("dockerfile.") { return .dockerfile }
        switch (name as NSString).pathExtension {
        case "swift": return .swift
        case "js", "mjs", "cjs", "jsx": return .javascript
        case "ts", "mts", "cts": return .typescript
        case "tsx": return .tsx
        case "json", "jsonc", "xcstrings": return .json
        case "sh", "bash", "zsh": return .bash
        case "html", "htm": return .html
        case "css": return .css
        case "scss": return .scss
        case "yml", "yaml": return .yaml
        case "py", "pyi": return .python
        case "go": return .go
        case "md", "markdown", "mdx": return .markdown
        case "toml": return .toml
        case "dockerfile": return .dockerfile
        // .tofu is OpenTofu's name for Terraform files.
        case "tf", "tfvars", "tofu", "hcl": return .hcl
        case "sql": return .sql
        case "rs": return .rust
        case "java": return .java
        case "c": return .c
        // Objective-C parses C headers too; C++ keeps its own header extensions.
        case "m", "h": return .objc
        case "cpp", "cc", "cxx", "hpp", "hh", "hxx": return .cpp
        case "cs": return .csharp
        case "php": return .php
        case "lua": return .lua
        // Only text property lists reach the highlighter: the Host reports a
        // file with a NUL byte in its first 8,000 bytes as binary, as Git does
        // for diffs, and a binary file shows no lines. A rare binary plist
        // without one shows as undecodable text; the highlighter leaves text
        // that starts with the binary plist header uncolored.
        case "xml", "plist", "xib", "storyboard", "svg": return .xml
        // Formats defined as XML documents: schemas and stylesheets; MSBuild
        // projects, NuGet specs, .NET resources, and XAML; Xcode schemes,
        // workspaces, entitlements, privacy manifests, and plural strings
        // (property lists, so the binary rule above applies); XLIFF, which
        // Xcode exports for localization.
        case "xsd", "xsl", "xslt": return .xml
        case "csproj", "vbproj", "fsproj", "vcxproj", "proj", "props", "targets", "nuspec", "resx", "xaml": return .xml
        case "xcscheme", "xcworkspacedata", "entitlements", "xcprivacy", "stringsdict": return .xml
        case "xliff", "xlf": return .xml
        case "vue": return .vue
        case "kt", "kts": return .kotlin
        case "rb", "rake", "gemspec": return .ruby
        default: return nil
        }
    }

    fileprivate var engineLanguage: PickySyntaxLanguage {
        switch self {
        case .swift: .swift
        case .javascript: .javascript
        case .typescript: .typescript
        case .tsx: .tsx
        case .json: .json
        case .bash: .bash
        case .html: .html
        case .css: .css
        case .scss: .scss
        case .yaml: .yaml
        case .python: .python
        case .go: .go
        case .markdown: .markdown
        case .toml: .toml
        case .dockerfile: .dockerfile
        case .hcl: .hcl
        case .sql: .sql
        case .rust: .rust
        case .java: .java
        case .c: .c
        case .objc: .objc
        case .vue: .vue
        case .kotlin: .kotlin
        case .ruby: .ruby
        case .cpp: .cpp
        case .csharp: .csharp
        case .php: .php
        case .lua: .lua
        case .xml: .xml
        }
    }
}

nonisolated enum PickyReviewSyntaxToken: UInt8, Sendable {
    case keyword
    case string
    case comment
    case constant
    case type
    case function
    case tag
}

/// A colored range. In per-line results the range is relative to the line.
nonisolated struct PickyReviewSyntaxSpan: Equatable, Sendable {
    let range: NSRange
    let token: PickyReviewSyntaxToken
}

// MARK: - Engine

/// The tree-sitter highlighter, confined to one serial queue shared by every
/// review window so each grammar's query is compiled once per app run.
nonisolated final class PickyReviewSyntaxEngine: @unchecked Sendable {
    static let shared = PickyReviewSyntaxEngine()
    /// Larger texts stay plain: parsing them would delay every other request.
    static let maximumLength = 1_500_000

    let queue = DispatchQueue(label: "com.jonghakseo.picky.review-syntax", qos: .userInitiated)
    private var highlighter: PickySyntaxHighlighter?

    /// Call on `queue` only.
    func highlight(_ text: String, language: PickyReviewSyntaxLanguage) -> [PickyReviewSyntaxSpan] {
        dispatchPrecondition(condition: .onQueue(queue))
        guard (text as NSString).length <= Self.maximumLength else { return [] }
        let engine = highlighter ?? PickySyntaxHighlighter()
        highlighter = engine
        return engine.highlight(text, language: language.engineLanguage).map {
            PickyReviewSyntaxSpan(range: NSRange(location: $0.location, length: $0.length), token: Self.token($0.token))
        }
    }

    private static func token(_ token: PickySyntaxToken) -> PickyReviewSyntaxToken {
        switch token {
        case .keyword: .keyword
        case .string: .string
        case .comment: .comment
        case .constant: .constant
        case .type: .type
        case .function: .function
        case .tag: .tag
        }
    }
}

// MARK: - Hunks and files

nonisolated enum PickyReviewSyntaxLayout {
    struct Side: Equatable {
        let text: String
        /// Line index in the hunk (or file) and that line's UTF-16 range in `text`.
        let lines: [(index: Int, range: NSRange)]

        static func == (lhs: Side, rhs: Side) -> Bool {
            lhs.text == rhs.text && lhs.lines.map(\.index) == rhs.lines.map(\.index)
                && lhs.lines.map(\.range) == rhs.lines.map(\.range)
        }
    }

    /// One hunk as two texts: the old side (context and removed lines) and
    /// the new side (context and added lines). Each parses as real code, so a
    /// string or comment that spans lines keeps its color.
    static func sides(of hunk: PickyReviewHunk) -> (old: Side, new: Side) {
        (side(of: hunk, excluding: .addition), side(of: hunk, excluding: .deletion))
    }

    private static func side(of hunk: PickyReviewHunk, excluding excluded: PickyReviewLineKind) -> Side {
        joined(hunk.lines.enumerated().compactMap { index, line in line.kind == excluded ? nil : (index, line.text) })
    }

    static func joined(_ lines: [(index: Int, text: String)]) -> Side {
        var text = ""
        var ranges: [(index: Int, range: NSRange)] = []
        ranges.reserveCapacity(lines.count)
        var offset = 0
        for (index, line) in lines {
            let length = (line as NSString).length
            ranges.append((index, NSRange(location: offset, length: length)))
            text += line
            text += "\n"
            offset += length + 1
        }
        return Side(text: text, lines: ranges)
    }

    /// Splits spans over the lines they touch, relative to each line. Spans
    /// keep their order, so a nested span still draws after its parent.
    static func distribute(_ spans: [PickyReviewSyntaxSpan], over lines: [(index: Int, range: NSRange)]) -> [Int: [PickyReviewSyntaxSpan]] {
        guard !lines.isEmpty else { return [:] }
        var result: [Int: [PickyReviewSyntaxSpan]] = [:]
        for span in spans where span.range.length > 0 {
            // Last line that starts at or before the span.
            var low = 0
            var high = lines.count - 1
            var first = 0
            while low <= high {
                let middle = (low + high) / 2
                if lines[middle].range.location <= span.range.location {
                    first = middle
                    low = middle + 1
                } else {
                    high = middle - 1
                }
            }
            let end = NSMaxRange(span.range)
            var position = first
            while position < lines.count, lines[position].range.location < end {
                let line = lines[position]
                let overlap = NSIntersectionRange(span.range, line.range)
                if overlap.length > 0 {
                    result[line.index, default: []].append(PickyReviewSyntaxSpan(
                        range: NSRange(location: overlap.location - line.range.location, length: overlap.length),
                        token: span.token
                    ))
                }
                position += 1
            }
        }
        return result
    }

    /// Per-line spans for a hunk: added and unchanged lines from the new
    /// side, removed lines from the old side.
    static func hunkLineSpans(_ hunk: PickyReviewHunk, highlight: (String) -> [PickyReviewSyntaxSpan]) -> [Int: [PickyReviewSyntaxSpan]] {
        let (old, new) = sides(of: hunk)
        var result: [Int: [PickyReviewSyntaxSpan]] = [:]
        if hunk.lines.contains(where: { $0.kind != .deletion }) {
            result = distribute(highlight(new.text), over: new.lines)
        }
        let removed = old.lines.filter { hunk.lines[$0.index].kind == .deletion }
        if !removed.isEmpty {
            for (index, spans) in distribute(highlight(old.text), over: removed) {
                result[index] = spans
            }
        }
        return result
    }
}

// MARK: - Per-window service

/// Highlights what the viewers ask for, newest request first, and caches the
/// results by content. Viewers draw plain text until their colors arrive.
@MainActor
final class PickyReviewSyntaxService {
    private struct Request {
        let key: Int
        let isFile: Bool
        let work: @Sendable () -> PickyReviewSyntaxResult
    }

    private let engine: PickyReviewSyntaxEngine
    private var hunks: [Int: [Int: [PickyReviewSyntaxSpan]]] = [:]
    private var hunkOrder: [Int] = []
    private var files: [Int: [Int: [PickyReviewSyntaxSpan]]] = [:]
    private var fileOrder: [Int] = []
    private var queued: [Request] = []
    private var requested = Set<Int>()
    private var isRunning = false

    static let maximumCachedHunks = 4_000
    static let maximumCachedFiles = 12

    /// A hunk's colors arrived; the key is `hunkKey(_:language:)`.
    var onHunkReady: ((Int) -> Void)?

    /// Drops cached colors and waiting requests. A request already running
    /// finishes into the empty cache.
    func removeAll() {
        hunks = [:]
        hunkOrder = []
        files = [:]
        fileOrder = []
        queued = []
        requested = []
    }
    /// A file's colors arrived; the key is `fileKey(path:lines:language:)`.
    var onFileReady: ((Int) -> Void)?

    init(engine: PickyReviewSyntaxEngine = .shared) {
        self.engine = engine
    }

    static func hunkKey(_ hunk: PickyReviewHunk, language: PickyReviewSyntaxLanguage) -> Int {
        var hasher = Hasher()
        hasher.combine(hunk.contentID)
        hasher.combine(language)
        return hasher.finalize()
    }

    static func fileKey(path: String, lines: [String], language: PickyReviewSyntaxLanguage) -> Int {
        var hasher = Hasher()
        hasher.combine(path)
        hasher.combine(language)
        hasher.combine(lines)
        return hasher.finalize()
    }

    /// Colors for a hunk's lines, or nil while they are being computed.
    func hunkSpans(_ hunk: PickyReviewHunk, language: PickyReviewSyntaxLanguage) -> [Int: [PickyReviewSyntaxSpan]]? {
        let key = Self.hunkKey(hunk, language: language)
        if let cached = hunks[key] { return cached }
        enqueue(key: key, isFile: false) { [engine] in
            .hunk(PickyReviewSyntaxLayout.hunkLineSpans(hunk) { engine.highlight($0, language: language) })
        }
        return nil
    }

    /// Colors for a whole file's lines (zero-based), or nil while they are being computed.
    func fileSpans(key: Int, lines: [String], language: PickyReviewSyntaxLanguage) -> [Int: [PickyReviewSyntaxSpan]]? {
        if let cached = files[key] { return cached }
        enqueue(key: key, isFile: true) { [engine] in
            let side = PickyReviewSyntaxLayout.joined(lines.enumerated().map { ($0.offset, $0.element) })
            return .file(PickyReviewSyntaxLayout.distribute(engine.highlight(side.text, language: language), over: side.lines))
        }
        return nil
    }

    private func enqueue(key: Int, isFile: Bool, work: @escaping @Sendable () -> PickyReviewSyntaxResult) {
        guard !requested.contains(key) else {
            // Already waiting: move it to the front so what is on screen goes first.
            if let index = queued.firstIndex(where: { $0.key == key }) {
                queued.append(queued.remove(at: index))
            }
            return
        }
        requested.insert(key)
        queued.append(Request(key: key, isFile: isFile, work: work))
        runNext()
    }

    private func runNext() {
        guard !isRunning, let request = queued.popLast() else { return }
        isRunning = true
        let work = request.work
        engine.queue.async { [weak self] in
            let result = work()
            DispatchQueue.main.async {
                MainActor.assumeIsolated {
                    guard let self else { return }
                    self.isRunning = false
                    self.store(result, key: request.key)
                    self.runNext()
                }
            }
        }
    }

    private func store(_ result: PickyReviewSyntaxResult, key: Int) {
        requested.remove(key)
        switch result {
        case .hunk(let spans):
            hunks[key] = spans
            hunkOrder.append(key)
            if hunkOrder.count > Self.maximumCachedHunks {
                hunks[hunkOrder.removeFirst()] = nil
            }
            onHunkReady?(key)
        case .file(let spans):
            files[key] = spans
            fileOrder.append(key)
            if fileOrder.count > Self.maximumCachedFiles {
                files[fileOrder.removeFirst()] = nil
            }
            onFileReady?(key)
        }
    }
}

nonisolated enum PickyReviewSyntaxResult: Sendable {
    case hunk([Int: [PickyReviewSyntaxSpan]])
    case file([Int: [PickyReviewSyntaxSpan]])
}
