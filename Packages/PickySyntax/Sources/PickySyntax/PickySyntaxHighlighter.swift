//
//  PickySyntaxHighlighter.swift
//  PickySyntax
//
//  Parses code with tree-sitter and returns colored ranges as Picky token
//  kinds. tree-sitter types stay private to this file so the app module
//  depends only on the types declared here.
//

import Foundation
@_implementationOnly import PickyGrammarCSS
@_implementationOnly import PickyGrammarLua
@_implementationOnly import PickyGrammarPython
@_implementationOnly import PickyGrammarSQL
@_implementationOnly import PickyGrammarVue
@_implementationOnly import PickyGrammarYAML
@_implementationOnly import SwiftTreeSitter
@_implementationOnly import TreeSitterBash
@_implementationOnly import TreeSitterC
@_implementationOnly import TreeSitterCPP
@_implementationOnly import TreeSitterCSharp
@_implementationOnly import TreeSitterDockerfile
@_implementationOnly import TreeSitterGo
@_implementationOnly import TreeSitterHCL
@_implementationOnly import TreeSitterHTML
@_implementationOnly import TreeSitterJava
@_implementationOnly import TreeSitterJSON
@_implementationOnly import TreeSitterKotlin
@_implementationOnly import TreeSitterMarkdown
@_implementationOnly import TreeSitterMarkdownInline
@_implementationOnly import TreeSitterObjc
@_implementationOnly import TreeSitterPHP
@_implementationOnly import TreeSitterRuby
@_implementationOnly import TreeSitterRust
@_implementationOnly import TreeSitterSCSS
@_implementationOnly import TreeSitterSwift
@_implementationOnly import TreeSitterTOML
@_implementationOnly import TreeSitterTSX
@_implementationOnly import TreeSitterTypeScript
@_implementationOnly import TreeSitterXML

/// Languages the review window can color.
public enum PickySyntaxLanguage: String, CaseIterable, Sendable {
    case swift
    /// `.js`, `.mjs`, `.cjs`, `.jsx`: parsed with the TSX grammar.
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
    /// Block structure; inline text, fenced code, HTML blocks, and front
    /// matter are colored by their own grammars.
    case markdown
    case toml
    case dockerfile
    /// HCL, including Terraform files.
    case hcl
    case sql
    case rust
    case java
    case c
    /// Objective-C, also used for C headers.
    case objc
    /// Single-file components; script, style, and template expressions are
    /// colored by their own grammars.
    case vue
    case kotlin
    case ruby
    case cpp
    case csharp
    /// PHP files, including the HTML around `<?php ?>` blocks.
    case php
    case lua
    /// XML documents, including property lists, Interface Builder files, SVG,
    /// XSLT, MSBuild projects, and XAML.
    case xml
}

/// The handful of roles the review palette colors. Everything else
/// (variables, operators, punctuation) keeps the regular text color.
public enum PickySyntaxToken: UInt8, CaseIterable, Sendable {
    case keyword
    case string
    case comment
    /// Numbers, booleans, built-in constants, escapes, object keys.
    case constant
    case type
    case function
    /// JSX/HTML element names.
    case tag
}

public struct PickySyntaxSpan: Equatable, Sendable {
    /// UTF-16 offsets into the highlighted text.
    public let location: Int
    public let length: Int
    public let token: PickySyntaxToken

    public init(location: Int, length: Int, token: PickySyntaxToken) {
        self.location = location
        self.length = length
        self.token = token
    }
}

/// Highlights code. Not thread-safe: confine one instance to one serial queue.
/// Each grammar is set up the first time it is used (Swift takes ~80 ms).
public final class PickySyntaxHighlighter: @unchecked Sendable {
    /// How deep embedded code is followed: Markdown → fenced HTML → its script.
    static let maximumInjectionDepth = 2
    static let binaryPropertyListMagic = "bplist"

    private var setups: [PickySyntaxGrammar: GrammarSetup] = [:]
    private var unavailable: Set<PickySyntaxGrammar> = []
    private let queries: Bundle?

    public init() {
        queries = PickySyntaxResources.bundle()
    }

    /// False when the bundled highlight queries cannot be found, for example
    /// in a host that does not carry the package's resource bundle.
    public var isAvailable: Bool { queries != nil }

    /// Colored ranges, sorted so that a range nested inside another comes after it.
    public func highlight(_ text: String, language: PickySyntaxLanguage) -> [PickySyntaxSpan] {
        // A binary property list decoded as text stays plain, even where its
        // strings hold tags.
        if language == .xml, text.hasPrefix(Self.binaryPropertyListMagic) { return [] }
        return spans(in: text, grammar: PickySyntaxGrammar(language), depth: 0)
            .sorted { lhs, rhs in
                lhs.location != rhs.location ? lhs.location < rhs.location : lhs.length > rhs.length
            }
    }

    /// Unsorted spans for `text`, including code embedded in it. With
    /// `parts`, only those ranges of `text` are parsed, as one document.
    private func spans(in text: String, grammar: PickySyntaxGrammar, depth: Int, parts: [TSRange]? = nil) -> [PickySyntaxSpan] {
        if parts == nil, let opening = grammar.missingOpeningTag(in: text) {
            // Parse with the tag in front, then move the spans back onto `text`.
            let shift = (opening as NSString).length
            return spans(in: opening + text, grammar: grammar, depth: depth).compactMap { span in
                let end = span.location + span.length
                guard end > shift else { return nil }
                let start = max(span.location, shift)
                return PickySyntaxSpan(location: start - shift, length: end - start, token: span.token)
            }
        }
        guard !text.isEmpty, let setup = setup(for: grammar), let tree = Self.parse(text, parts: parts, with: setup) else { return [] }
        let context = SwiftTreeSitter.Predicate.Context(string: text)
        var host = Self.highlights(in: tree, query: setup.highlights, grammar: grammar, context: context)
        guard depth < Self.maximumInjectionDepth, let injectionQuery = setup.injections else { return host }

        let nsText = text as NSString
        var embedded: [PickySyntaxSpan] = []
        var replaced: [NSRange] = []
        for injection in Self.injections(in: tree, query: injectionQuery, text: nsText, context: context) {
            if let parts = injection.parts {
                // Offsets are already in the host text.
                embedded += spans(in: text, grammar: injection.grammar, depth: depth + 1, parts: parts)
            } else if let range = injection.whole ?? injection.ranges.first {
                let source = injection.whole == nil
                    ? nsText.substring(with: range)
                    : Self.blanked(nsText, keeping: injection.ranges, in: range)
                let inner = spans(in: source, grammar: injection.grammar, depth: depth + 1)
                embedded += inner.map {
                    PickySyntaxSpan(location: $0.location + range.location, length: $0.length, token: $0.token)
                }
            }
            if !injection.layered, injection.grammar.replacesHostColors { replaced += injection.ranges }
        }
        if !replaced.isEmpty {
            let removed = Self.merged(replaced)
            host = host.flatMap { Self.carve($0, removing: removed) }
        }
        return host + embedded
    }

    private static func highlights(
        in tree: MutableTree,
        query: Query,
        grammar: PickySyntaxGrammar,
        context: SwiftTreeSitter.Predicate.Context
    ) -> [PickySyntaxSpan] {
        // tree-sitter's highlighter lets the last matching pattern win for a
        // node; the bundled queries list general patterns first for that reason.
        var winners: [RangeKey: (pattern: Int, token: PickySyntaxToken?)] = [:]
        for match in query.execute(in: tree).resolve(with: context) {
            for capture in match.captures {
                let components = capture.nameComponents
                guard PickySyntaxCaptureMap.isHighlight(components) else { continue }
                let range = capture.range
                guard range.length > 0 else { continue }
                let key = RangeKey(location: range.location, length: range.length)
                if let existing = winners[key], existing.pattern > capture.patternIndex { continue }
                winners[key] = (capture.patternIndex, PickySyntaxCaptureMap.token(for: components, in: grammar))
            }
        }
        return winners.compactMap { key, value in
            value.token.map { PickySyntaxSpan(location: key.location, length: key.length, token: $0) }
        }
    }

    @_implementationOnly private struct Injection {
        /// Where the embedded code is in the host text.
        let ranges: [NSRange]
        /// Set when the ranges are parsed together as one document.
        let parts: [TSRange]?
        let grammar: PickySyntaxGrammar
        /// Set when the embedded grammar reads this stretch with everything
        /// outside `ranges` turned into spaces, so offsets stay the same.
        var whole: NSRange?
        /// Drawn over the host's colors, which stay where the embedded
        /// grammar leaves the text uncolored.
        var layered = false
    }

    /// Embedded code the injection query finds, in languages Picky can color.
    /// When two patterns claim the same range, the later one wins, so a
    /// specific pattern (`<script lang="ts">`) can follow a general one.
    /// Ranges whose pattern sets `injection.combined` to a value are parsed
    /// together, one document per language, as the HTML between PHP blocks
    /// is. (SwiftTreeSitter drops a `#set!` without a value, so Picky-owned
    /// queries spell it `(#set! injection.combined "true")`.)
    ///
    /// Two Picky-owned settings serve doc comments, whose markup sits between
    /// comment markers: `picky.exclude-children` hands the embedded grammar
    /// only the text between the captured node's children, and
    /// `picky.layered` draws the embedded colors over the host's.
    private static func injections(in tree: MutableTree, query: Query, text: NSString, context: SwiftTreeSitter.Predicate.Context) -> [Injection] {
        var winners: [RangeKey: (pattern: Int, injection: Injection)] = [:]
        var combined: [PickySyntaxGrammar: [(range: NSRange, part: TSRange)]] = [:]
        for match in query.execute(in: tree).resolve(with: context) {
            guard let content = match.captures(named: "injection.content").first else { continue }
            let range = content.range
            guard range.length > 0, NSMaxRange(range) <= text.length else { continue }
            let name: String?
            if let capture = match.captures(named: "injection.language").first, NSMaxRange(capture.range) <= text.length {
                name = text.substring(with: capture.range)
            } else {
                name = match.metadata["injection.language"]
            }
            guard let name, let grammar = PickySyntaxGrammar(injectionName: name) else { continue }
            if match.metadata["injection.combined"] != nil {
                combined[grammar, default: []].append((range, content.node.tsRange))
                continue
            }
            let key = RangeKey(location: range.location, length: range.length)
            if let existing = winners[key], existing.pattern > match.patternIndex { continue }
            var injection = Injection(ranges: [range], parts: nil, grammar: grammar)
            if match.metadata["picky.exclude-children"] != nil {
                injection = Injection(ranges: textBetweenChildren(of: content.node), parts: nil, grammar: grammar)
                injection.whole = range
            }
            injection.layered = match.metadata["picky.layered"] != nil
            winners[key] = (match.patternIndex, injection)
        }
        let single = winners.values.map(\.injection).filter { !$0.ranges.isEmpty }
        return single + combined.map { grammar, found in
            // The parser takes its ranges in document order.
            let ordered = found.sorted { $0.range.location < $1.range.location }
            return Injection(ranges: ordered.map(\.range), parts: ordered.map(\.part), grammar: grammar)
        }
    }

    /// The stretches of `node` that its children leave uncovered, in order.
    private static func textBetweenChildren(of node: Node) -> [NSRange] {
        var gaps: [NSRange] = []
        var start = node.range.location
        for index in 0..<node.childCount {
            guard let child = node.child(at: index) else { continue }
            if child.range.location > start {
                gaps.append(NSRange(location: start, length: child.range.location - start))
            }
            start = max(start, NSMaxRange(child.range))
        }
        if NSMaxRange(node.range) > start {
            gaps.append(NSRange(location: start, length: NSMaxRange(node.range) - start))
        }
        return gaps
    }

    /// `whole` of `text` with everything outside `kept` replaced by spaces.
    /// Parsing this copy costs as much as the stretch itself; parsing the
    /// host text with included ranges would copy all of it once per comment.
    private static func blanked(_ text: NSString, keeping kept: [NSRange], in whole: NSRange) -> String {
        let copy = NSMutableString(string: String(repeating: " ", count: whole.length))
        for range in kept {
            let inside = NSIntersectionRange(range, whole)
            guard inside.length > 0 else { continue }
            copy.replaceCharacters(
                in: NSRange(location: inside.location - whole.location, length: inside.length),
                with: text.substring(with: inside)
            )
        }
        return copy as String
    }

    /// `ranges` sorted, with overlapping and touching ranges joined.
    private static func merged(_ ranges: [NSRange]) -> [NSRange] {
        var result: [NSRange] = []
        for range in ranges.sorted(by: { $0.location < $1.location }) where range.length > 0 {
            if let last = result.last, range.location <= NSMaxRange(last) {
                result[result.count - 1].length = max(NSMaxRange(last), NSMaxRange(range)) - last.location
            } else {
                result.append(range)
            }
        }
        return result
    }

    /// The parts of `span` outside `removed`, which is sorted and disjoint
    /// (`merged`). A file with thousands of embedded strings has as many
    /// ranges, so only the ones that reach the span are visited.
    private static func carve(_ span: PickySyntaxSpan, removing removed: [NSRange]) -> [PickySyntaxSpan] {
        // First range that ends after the span starts.
        var low = 0
        var high = removed.count
        while low < high {
            let middle = (low + high) / 2
            if NSMaxRange(removed[middle]) <= span.location { low = middle + 1 } else { high = middle }
        }
        let end = span.location + span.length
        var pieces: [PickySyntaxSpan] = []
        var start = span.location
        var index = low
        while index < removed.count, removed[index].location < end {
            let range = removed[index]
            if range.location > start {
                pieces.append(PickySyntaxSpan(location: start, length: range.location - start, token: span.token))
            }
            start = max(start, NSMaxRange(range))
            index += 1
        }
        if start < end {
            pieces.append(PickySyntaxSpan(location: start, length: end - start, token: span.token))
        }
        return pieces
    }

    private struct RangeKey: Hashable {
        let location: Int
        let length: Int
    }

    @_implementationOnly private struct GrammarSetup {
        let language: Language
        let parser: Parser
        let highlights: Query
        let injections: Query?
    }

    /// Parses `text`, or only `parts` of it. A partial parse gets its own
    /// parser, so the shared one keeps reading whole texts.
    private static func parse(_ text: String, parts: [TSRange]?, with setup: GrammarSetup) -> MutableTree? {
        guard let parts else { return setup.parser.parse(text) }
        let parser = Parser()
        guard !parts.isEmpty, (try? parser.setLanguage(setup.language)) != nil else { return nil }
        parser.includedRanges = parts
        return parser.parse(text)
    }

    private func setup(for grammar: PickySyntaxGrammar) -> GrammarSetup? {
        if let ready = setups[grammar] { return ready }
        guard !unavailable.contains(grammar), let queries else { return nil }
        do {
            let language = Language(grammar.language)
            let parser = Parser()
            try parser.setLanguage(language)
            let highlights = try Self.query(grammar.highlightQueries, language: language, in: queries)
            let injections = try grammar.injectionQueries.isEmpty ? nil : Self.query(grammar.injectionQueries, language: language, in: queries)
            let ready = GrammarSetup(language: language, parser: parser, highlights: highlights, injections: injections)
            setups[grammar] = ready
            return ready
        } catch {
            unavailable.insert(grammar)
            return nil
        }
    }

    private static func query(_ names: [String], language: Language, in bundle: Bundle) throws -> Query {
        let source = try names.map { try read(query: $0, in: bundle) }.joined(separator: "\n")
        return try Query(language: language, data: Data(source.utf8))
    }

    private static func read(query name: String, in bundle: Bundle) throws -> String {
        let folder = (name as NSString).deletingLastPathComponent
        let file = (name as NSString).lastPathComponent
        guard let url = bundle.url(forResource: file, withExtension: "scm", subdirectory: "Queries/\(folder)") else {
            throw CocoaError(.fileNoSuchFile)
        }
        return try String(contentsOf: url, encoding: .utf8)
    }
}

/// A parser and its queries: every public language, plus grammars that only
/// appear embedded in another one.
enum PickySyntaxGrammar: Hashable {
    case language(PickySyntaxLanguage)
    /// Inline Markdown (emphasis, code spans, links) inside Markdown blocks.
    case markdownInline

    init(_ language: PickySyntaxLanguage) {
        self = .language(language)
    }

    /// The grammar for a language name in an injection query or a Markdown
    /// code fence (` ```ts `).
    init?(injectionName: String) {
        let name = injectionName.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if name == "markdown_inline" {
            self = .markdownInline
            return
        }
        guard let language = Self.languageNames[name] else { return nil }
        self = .language(language)
    }

    private static let languageNames: [String: PickySyntaxLanguage] = {
        let aliases: [PickySyntaxLanguage: [String]] = [
            .swift: ["swift"],
            .javascript: ["javascript", "js", "jsx", "mjs", "cjs", "node"],
            .typescript: ["typescript", "ts", "mts", "cts"],
            .tsx: ["tsx"],
            .json: ["json", "jsonc", "json5"],
            .bash: ["bash", "sh", "shell", "shellscript", "zsh", "console"],
            .html: ["html", "htm", "xhtml"],
            .css: ["css", "postcss"],
            .scss: ["scss", "less"],
            .yaml: ["yaml", "yml"],
            .python: ["python", "py", "python3"],
            .go: ["go", "golang"],
            .markdown: ["markdown", "md"],
            .toml: ["toml"],
            .dockerfile: ["dockerfile", "docker", "containerfile"],
            .hcl: ["hcl", "terraform", "tf"],
            .sql: ["sql", "postgresql", "postgres", "psql", "mysql", "sqlite", "plpgsql"],
            .rust: ["rust", "rs"],
            .java: ["java"],
            .c: ["c"],
            .objc: ["objc", "objective-c", "objectivec", "obj-c", "h"],
            .vue: ["vue"],
            .kotlin: ["kotlin", "kt", "kts"],
            .ruby: ["ruby", "rb"],
            .cpp: ["cpp", "c++", "cc", "cxx", "hpp", "hh", "hxx"],
            .csharp: ["csharp", "c#", "cs"],
            .php: ["php"],
            .lua: ["lua"],
            .xml: ["xml", "plist", "svg", "xsd", "xsl", "xslt", "xaml"],
        ]
        var names: [String: PickySyntaxLanguage] = [:]
        for (language, list) in aliases {
            for name in list { names[name] = language }
        }
        return names
    }()

    /// The opening tag a PHP fragment needs to parse as PHP. The PHP grammar
    /// reads everything before `<?` as HTML, but a hunk from the middle of a
    /// class, or a ```` ```php ```` fence, has no `<?php` line. Nil when the
    /// text opens a PHP block before closing one, and for a fragment that
    /// shows no tag and starts with an HTML tag, which is likely template
    /// markup. A fragment that closes a block (`?>`) first started inside one.
    func missingOpeningTag(in text: String) -> String? {
        guard self == .language(.php) else { return nil }
        let open = text.range(of: "<?")
        let close = text.range(of: "?>")
        switch (open, close) {
        case let (open?, close?): return open.lowerBound < close.lowerBound ? nil : "<?php\n"
        case (.some, nil): return nil
        case (nil, .some): return "<?php\n"
        case (nil, nil):
            guard let first = text.first(where: { !$0.isWhitespace }) else { return nil }
            return first == "<" ? nil : "<?php\n"
        }
    }

    /// Embedded code normally replaces the host's colors over its range.
    /// Inline Markdown instead layers on its block, so a heading keeps its
    /// color under emphasis and links.
    var replacesHostColors: Bool { self != .markdownInline }

    /// Config formats whose keys are the main structure: their property and
    /// member captures take the key color, as JSON keys do. XML captures its
    /// attribute names as properties; they take the color of HTML attributes.
    var colorsKeys: Bool {
        switch self {
        case .language(.yaml), .language(.toml), .language(.hcl), .language(.css), .language(.scss), .language(.xml): true
        default: false
        }
    }

    fileprivate var language: OpaquePointer {
        switch self {
        case .markdownInline: return tree_sitter_markdown_inline()
        case .language(let language):
            switch language {
            case .swift: return tree_sitter_swift()
            case .javascript, .tsx: return tree_sitter_tsx()
            case .typescript: return tree_sitter_typescript()
            case .json: return tree_sitter_json()
            case .bash: return tree_sitter_bash()
            case .html: return tree_sitter_html()
            case .css: return tree_sitter_css()
            case .scss: return tree_sitter_scss()
            case .yaml: return tree_sitter_yaml()
            case .python: return tree_sitter_python()
            case .go: return tree_sitter_go()
            case .markdown: return tree_sitter_markdown()
            case .toml: return tree_sitter_toml()
            case .dockerfile: return tree_sitter_dockerfile()
            case .hcl: return tree_sitter_hcl()
            case .sql: return tree_sitter_sql()
            case .rust: return tree_sitter_rust()
            case .java: return tree_sitter_java()
            case .c: return tree_sitter_c()
            case .objc: return tree_sitter_objc()
            case .vue: return tree_sitter_vue()
            case .kotlin: return tree_sitter_kotlin()
            case .ruby: return tree_sitter_ruby()
            case .cpp: return tree_sitter_cpp()
            case .csharp: return tree_sitter_c_sharp()
            case .php: return tree_sitter_php()
            case .lua: return tree_sitter_lua()
            case .xml: return tree_sitter_xml()
            }
        }
    }

    /// Highlight query files, joined in order: later patterns win. TypeScript
    /// adds to the JavaScript queries, SCSS to CSS, and Objective-C and C++ to
    /// C, as in editors that ship these grammars.
    var highlightQueries: [String] {
        switch self {
        case .markdownInline: return ["markdown-inline/highlights"]
        case .language(let language):
            switch language {
            case .swift: return ["swift/highlights"]
            case .javascript: return ["javascript/highlights", "javascript/highlights-jsx"]
            case .typescript: return ["javascript/highlights", "typescript/highlights"]
            case .tsx: return ["javascript/highlights", "javascript/highlights-jsx", "typescript/highlights"]
            case .json: return ["json/highlights", "picky/json-keys"]
            case .scss: return ["css/highlights", "scss/highlights"]
            case .objc: return ["c/highlights", "objc/highlights"]
            // tree-sitter-cpp's own config lists the C query first.
            case .cpp: return ["c/highlights", "cpp/highlights"]
            case .csharp: return ["c-sharp/highlights"]
            case .lua: return ["lua/highlights", "picky/lua-fixes"]
            case .vue: return ["vue/html-tags-highlights", "vue/highlights"]
            case .toml: return ["toml/highlights", "picky/toml-keys"]
            case .kotlin: return ["kotlin/highlights", "picky/kotlin-fixes"]
            case .bash, .html, .css, .yaml, .python, .go, .markdown, .dockerfile, .hcl, .sql, .rust, .java, .c, .ruby, .php, .xml:
                return ["\(language.rawValue)/highlights"]
            }
        }
    }

    var injectionQueries: [String] {
        switch self {
        case .language(.html): ["html/injections"]
        case .language(.markdown): ["markdown/injections"]
        case .language(.vue): ["picky/vue-injections"]
        // HTML around the PHP blocks, and heredocs that name their language.
        case .language(.php): ["php/injections", "picky/php-html-injections"]
        // Strings marked `// lang=json` and the like, and XML doc comments.
        // Regex and comment-tag injections name grammars Picky does not
        // carry, so they leave the text in the host's colors.
        case .language(.csharp): ["c-sharp/injections", "picky/c-sharp-doc-injections"]
        // Raw strings whose delimiter names a language: R"sql(...)sql".
        case .language(.cpp): ["cpp/injections"]
        // C declarations in ffi.cdef strings.
        case .language(.lua): ["lua/injections"]
        default: []
        }
    }
}

/// Maps tree-sitter capture names to Picky token kinds.
enum PickySyntaxCaptureMap {
    /// Captures that are not highlights: predicate helpers (`@_name`) and
    /// editor annotations such as `@spell`. They never override a highlight.
    static func isHighlight(_ components: [String]) -> Bool {
        guard let head = components.first, !head.isEmpty, !head.hasPrefix("_") else { return false }
        return !["spell", "nospell", "none", "conceal"].contains(head)
    }

    static func token(for components: [String], in grammar: PickySyntaxGrammar) -> PickySyntaxToken? {
        if grammar.colorsKeys, ["property", "variable.member", "field"].contains(components.joined(separator: ".")) {
            return .constant
        }
        return token(for: components)
    }

    static func token(for components: [String]) -> PickySyntaxToken? {
        guard let head = components.first else { return nil }
        let name = components.joined(separator: ".")
        switch head {
        case "keyword", "conditional", "repeat", "include", "exception", "storageclass", "preproc":
            return .keyword
        case "comment":
            return .comment
        case "string":
            if name == "string.escape" { return .constant }
            // JSON object keys read better in the constant color, as on code hosts.
            if name == "string.special.key" { return .constant }
            return .string
        case "character":
            return name == "character.special" ? .constant : .string
        case "escape", "number", "boolean", "constant", "float":
            return .constant
        case "type", "constructor":
            return .type
        case "function", "method":
            return .function
        case "attribute":
            return .constant
        case "tag":
            // Element names; their attributes take the attribute color.
            if name == "tag.attribute" { return .constant }
            return name == "tag" ? .tag : nil
        case "variable":
            // self/this/super; plain variables, parameters, and members stay uncolored.
            return name == "variable.builtin" ? .constant : nil
        case "text":
            // Markdown captures.
            switch name {
            case "text.title": return .keyword
            case "text.literal": return .string
            case "text.uri": return .constant
            case "text.reference": return .function
            default: return nil
            }
        default:
            // operator, punctuation, label, embedded, property, markup, and
            // `picky.plain`, which Picky-owned queries use to clear a range
            return nil
        }
    }
}

/// Finds the package's resource bundle without `Bundle.module`, which traps
/// when the bundle is missing (for example in offscreen render harnesses).
enum PickySyntaxResources {
    private final class Finder {}
    static let bundleName = "PickySyntax_PickySyntax.bundle"

    static func bundle() -> Bundle? {
        for directory in candidateDirectories() {
            let url = directory.appendingPathComponent(bundleName)
            if FileManager.default.fileExists(atPath: url.path), let bundle = Bundle(url: url) { return bundle }
        }
        return nil
    }

    private static func candidateDirectories() -> [URL] {
        var directories: [URL] = []
        if let resources = Bundle.main.resourceURL { directories.append(resources) }
        directories.append(Bundle.main.bundleURL)
        // The image that holds this code: Picky.app/Contents/MacOS/<binary> → Contents/Resources.
        var info = Dl_info()
        if dladdr(#dsohandle, &info) != 0, let path = info.dli_fname {
            let image = URL(fileURLWithPath: String(cString: path)).resolvingSymlinksInPath()
            let macOS = image.deletingLastPathComponent()
            directories.append(macOS.deletingLastPathComponent().appendingPathComponent("Resources"))
            directories.append(macOS)
        }
        // SwiftPM test bundles keep resource bundles next to the .xctest bundle.
        directories.append(Bundle(for: Finder.self).bundleURL.deletingLastPathComponent())
        return directories
    }
}
