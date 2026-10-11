//
//  PickySyntaxHighlighter.swift
//  PickySyntax
//
//  Parses code with tree-sitter and returns colored ranges as Picky token
//  kinds. tree-sitter types stay private to this file so the app module
//  depends only on the types declared here.
//

import Foundation
@_implementationOnly import SwiftTreeSitter
@_implementationOnly import TreeSitterBash
@_implementationOnly import TreeSitterJSON
@_implementationOnly import TreeSitterSwift
@_implementationOnly import TreeSitterTSX
@_implementationOnly import TreeSitterTypeScript

/// Languages the review window can color.
public enum PickySyntaxLanguage: String, CaseIterable, Sendable {
    case swift
    /// `.js`, `.mjs`, `.cjs`, `.jsx`: parsed with the TSX grammar.
    case javascript
    case typescript
    case tsx
    case json
    case bash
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
/// Each language is set up the first time it is used (Swift takes ~80 ms).
public final class PickySyntaxHighlighter: @unchecked Sendable {
    private var setups: [PickySyntaxLanguage: LanguageSetup] = [:]
    private var unavailable: Set<PickySyntaxLanguage> = []
    private let queries: Bundle?

    public init() {
        queries = PickySyntaxResources.bundle()
    }

    /// False when the bundled highlight queries cannot be found, for example
    /// in a host that does not carry the package's resource bundle.
    public var isAvailable: Bool { queries != nil }

    /// Colored ranges, sorted so that a range nested inside another comes after it.
    public func highlight(_ text: String, language: PickySyntaxLanguage) -> [PickySyntaxSpan] {
        guard !text.isEmpty, let setup = setup(for: language), let tree = setup.parser.parse(text) else { return [] }
        let matches = setup.query.execute(in: tree).resolve(with: Predicate.Context(string: text))

        // tree-sitter's highlighter lets the last matching pattern win for a
        // node; the bundled queries list general patterns first for that reason.
        var winners: [RangeKey: (pattern: Int, token: PickySyntaxToken?)] = [:]
        for match in matches {
            for capture in match.captures {
                let components = capture.nameComponents
                guard PickySyntaxCaptureMap.isHighlight(components) else { continue }
                let range = capture.range
                guard range.length > 0 else { continue }
                let key = RangeKey(location: range.location, length: range.length)
                if let existing = winners[key], existing.pattern > capture.patternIndex { continue }
                winners[key] = (capture.patternIndex, PickySyntaxCaptureMap.token(for: components))
            }
        }
        return winners
            .compactMap { key, value in
                value.token.map { PickySyntaxSpan(location: key.location, length: key.length, token: $0) }
            }
            .sorted { lhs, rhs in
                lhs.location != rhs.location ? lhs.location < rhs.location : lhs.length > rhs.length
            }
    }

    private struct RangeKey: Hashable {
        let location: Int
        let length: Int
    }

    private struct LanguageSetup {
        let parser: Parser
        let query: Query
    }

    private func setup(for language: PickySyntaxLanguage) -> LanguageSetup? {
        if let ready = setups[language] { return ready }
        guard !unavailable.contains(language), let queries else { return nil }
        do {
            let grammar = Language(Self.grammar(for: language))
            let parser = Parser()
            try parser.setLanguage(grammar)
            let source = try Self.querySources(for: language).map { try Self.read(query: $0, in: queries) }.joined(separator: "\n")
            let query = try Query(language: grammar, data: Data(source.utf8))
            let ready = LanguageSetup(parser: parser, query: query)
            setups[language] = ready
            return ready
        } catch {
            unavailable.insert(language)
            return nil
        }
    }

    private static func grammar(for language: PickySyntaxLanguage) -> OpaquePointer {
        switch language {
        case .swift: tree_sitter_swift()
        case .javascript, .tsx: tree_sitter_tsx()
        case .typescript: tree_sitter_typescript()
        case .json: tree_sitter_json()
        case .bash: tree_sitter_bash()
        }
    }

    /// TypeScript queries only add to the JavaScript ones, as in editors that
    /// ship these grammars. Order matters: later patterns win.
    private static func querySources(for language: PickySyntaxLanguage) -> [String] {
        switch language {
        case .swift: ["swift/highlights"]
        case .javascript: ["javascript/highlights", "javascript/highlights-jsx"]
        case .typescript: ["javascript/highlights", "typescript/highlights"]
        case .tsx: ["javascript/highlights", "javascript/highlights-jsx", "typescript/highlights"]
        case .json: ["json/highlights", "picky/json-keys"]
        case .bash: ["bash/highlights"]
        }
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

/// Maps tree-sitter capture names to Picky token kinds.
enum PickySyntaxCaptureMap {
    /// Captures that are not highlights: predicate helpers (`@_name`) and
    /// editor annotations such as `@spell`. They never override a highlight.
    static func isHighlight(_ components: [String]) -> Bool {
        guard let head = components.first, !head.isEmpty, !head.hasPrefix("_") else { return false }
        return !["spell", "nospell", "none", "conceal"].contains(head)
    }

    static func token(for components: [String]) -> PickySyntaxToken? {
        guard let head = components.first else { return nil }
        let name = components.joined(separator: ".")
        switch head {
        case "keyword", "conditional", "repeat", "include", "exception", "storageclass":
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
            return .tag
        case "variable":
            // self/this/super; plain variables, parameters, and members stay uncolored.
            return name == "variable.builtin" ? .constant : nil
        default:
            // operator, punctuation, label, spell, embedded, property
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
