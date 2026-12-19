//
//  PickyMermaidLayoutEngine.swift
//  Picky
//
//  Lays out ```mermaid fences as box-drawing art for conversation bubbles and
//  the report viewer. The layout comes from lovely-mermaid, the renderer Pi's own
//  TUI uses, bundled as `picky-mermaid.js` (see
//  `agentd/scripts/build-mermaid-bundle.mjs`) and run in JavaScriptCore. No web
//  view and no network: the result is a grid of styled cells that
//  `PickyMermaidGridView` paints.
//

import Foundation
import JavaScriptCore

/// One grapheme cluster and the number of grid columns it occupies (0, 1 or 2).
struct PickyMermaidCell: Equatable {
    let text: String
    let width: Int
}

struct PickyMermaidSpan: Equatable {
    enum Role: String {
        case border, text, edge, edgeLabel, title, none
    }

    let role: Role
    let cells: [PickyMermaidCell]

    var columns: Int { cells.reduce(0) { $0 + $1.width } }
}

enum PickyMermaidDiagramKind: String {
    case flowchart, sequence, state, `class`, er, pie, mindmap, timeline, gitgraph

    var labelKey: String {
        switch self {
        case .flowchart: "hud.markdown.diagram.flowchart"
        case .sequence: "hud.markdown.diagram.sequence"
        case .state: "hud.markdown.diagram.state"
        case .class: "hud.markdown.diagram.class"
        case .er: "hud.markdown.diagram.er"
        case .pie: "hud.markdown.diagram.pie"
        case .mindmap: "hud.markdown.diagram.mindmap"
        case .timeline: "hud.markdown.diagram.timeline"
        case .gitgraph: "hud.markdown.diagram.gitgraph"
        }
    }
}

struct PickyMermaidLayout: Equatable {
    let kind: PickyMermaidDiagramKind?
    /// Width of the art in grid columns.
    let columns: Int
    let rows: [[PickyMermaidSpan]]

    var kindLabel: String { L10n.t(kind?.labelKey ?? "hud.markdown.diagram.generic") }
}

@MainActor
final class PickyMermaidLayoutEngine {
    static let shared = PickyMermaidLayoutEngine()

    /// Sources longer than this stay code blocks. lovely-mermaid also caps
    /// how many nodes and edges it lays out; this bound keeps one oversized
    /// fence from stalling the main thread before it gets there.
    static let maxSourceLength = 20_000
    private static let logPrefix = "🧾 Picky markdown —"

    private final class Entry {
        let layout: PickyMermaidLayout?
        init(_ layout: PickyMermaidLayout?) { self.layout = layout }
    }

    private let bundleURL: URL?
    private var context: JSContext?
    private var layoutFunction: JSValue?
    private var didLoad = false
    private let cache = NSCache<NSString, Entry>()

    init(bundleURL: URL? = Bundle.main.url(forResource: "picky-mermaid", withExtension: "js")) {
        self.bundleURL = bundleURL
        cache.countLimit = 64
    }

    /// The diagram for a mermaid source, or `nil` when it cannot be drawn: an
    /// unsupported diagram type, an empty or unreadable source, a refused
    /// layout, or a missing engine. Callers show `nil` as a plain code block.
    /// Results are cached by source, so re-rendering a bubble is free.
    func layout(for source: String) -> PickyMermaidLayout? {
        let key = source as NSString
        if let cached = cache.object(forKey: key) { return cached.layout }
        let layout = computeLayout(for: source)
        cache.setObject(Entry(layout), forKey: key)
        return layout
    }

    private func computeLayout(for source: String) -> PickyMermaidLayout? {
        guard source.count <= Self.maxSourceLength,
              !source.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              let function = loadedLayoutFunction(),
              let json = function.call(withArguments: [source])?.toString(),
              let data = json.data(using: .utf8),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let art = object["art"] as? [String: Any],
              let columns = art["width"] as? Int,
              let rawRows = art["rows"] as? [[[String: Any]]]
        else { return nil }

        var rows: [[PickyMermaidSpan]] = []
        rows.reserveCapacity(rawRows.count)
        for rawRow in rawRows {
            var spans: [PickyMermaidSpan] = []
            spans.reserveCapacity(rawRow.count)
            for rawSpan in rawRow {
                guard let roleName = rawSpan["c"] as? String,
                      let rawCells = rawSpan["g"] as? [[Any]]
                else { return nil }
                let cells = rawCells.compactMap { pair -> PickyMermaidCell? in
                    guard pair.count == 2, let text = pair[0] as? String, let width = pair[1] as? Int
                    else { return nil }
                    return PickyMermaidCell(text: text, width: width)
                }
                spans.append(PickyMermaidSpan(role: PickyMermaidSpan.Role(rawValue: roleName) ?? .none, cells: cells))
            }
            rows.append(spans)
        }
        return PickyMermaidLayout(
            kind: (object["kind"] as? String).flatMap(PickyMermaidDiagramKind.init(rawValue:)),
            columns: columns,
            rows: rows
        )
    }

    private func loadedLayoutFunction() -> JSValue? {
        if didLoad { return layoutFunction }
        didLoad = true
        guard let bundleURL,
              let script = try? String(contentsOf: bundleURL, encoding: .utf8),
              let context = JSContext()
        else {
            PickyLog.notice(
                .markdown,
                prefix: Self.logPrefix,
                message: "mermaid engine unavailable; diagrams stay code blocks"
            )
            return nil
        }
        let prefix = Self.logPrefix
        context.exceptionHandler = { _, exception in
            let detail = exception?.toString() ?? "unknown"
            PickyLog.notice(.markdown, prefix: prefix, message: "mermaid engine error: \(detail)")
        }
        context.evaluateScript(script, withSourceURL: bundleURL)
        let function = context.objectForKeyedSubscript("PickyMermaid")?.objectForKeyedSubscript("layout")
        guard let function, !function.isUndefined else { return nil }
        self.context = context
        layoutFunction = function
        return function
    }
}
