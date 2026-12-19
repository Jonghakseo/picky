import AppKit
import Testing
@testable import Picky

@MainActor
@Suite("Mermaid diagrams in markdown")
struct PickyMermaidDiagramTests {
    static let sequence = """
    sequenceDiagram
      participant F as 프론트
      participant R as Router
      F->>R: 내 결제 내역
      R-->>F: 합친 결과
    """

    /// A diagram type the engine does not draw.
    static let gantt = "gantt\n  title Plan\n  section A\n  Task : a1, 2026-01-01, 3d"

    static let newKinds: [(PickyMermaidDiagramKind, String, String)] = [
        (.pie, "pie title Pets\n  \"Dogs\" : 386\n  \"Cats\" : 85", "Dogs"),
        (.mindmap, "mindmap\n  root((Picky))\n    Mac\n      HUD\n    Phone", "HUD"),
        (.timeline, "timeline\n  title Release\n  2026-11 : beta\n  2026-12 : 1.0", "beta"),
        (.gitgraph, "gitGraph\n  commit\n  branch feat\n  checkout feat\n  commit\n  checkout main\n  merge feat", "(feat)")
    ]

    @Test func parserKeepsMermaidFencesApartFromCode() throws {
        let markdown = """
        ```mermaid
        flowchart LR
          A --> B
        ```
        ```Mermaid title="flow"
        sequenceDiagram
        ```
        ```js
        mermaid.init()
        ```
        ```mermaid
        sequenceDiagram
          A->>B: still streaming
        """

        #expect(PickyReportMarkdownRenderer().blocks(from: markdown) == [
            .mermaid("flowchart LR\n  A --> B"),
            .mermaid("sequenceDiagram"),
            .codeBlock("mermaid.init()"),
            .mermaid("sequenceDiagram\n  A->>B: still streaming")
        ])
    }

    @Test func bundledEngineLaysOutHangulLabelsOnTwoColumnCells() throws {
        let layout = try #require(PickyMermaidLayoutEngine.shared.layout(for: Self.sequence))

        #expect(layout.kind == .sequence)
        // The grid painter places spans by column and sizes the view from
        // `columns`; no row may run past it, and Hangul must take two cells,
        // or boxes drift. (Rows drop trailing blanks, so they can be shorter.)
        for row in layout.rows {
            #expect(row.reduce(0) { $0 + $1.columns } <= layout.columns)
        }
        #expect(layout.rows.contains { $0.reduce(0) { $0 + $1.columns } == layout.columns })
        let cells = layout.rows.flatMap { $0 }.flatMap(\.cells)
        #expect(cells.contains(PickyMermaidCell(text: "프", width: 2)))
        #expect(cells.contains(PickyMermaidCell(text: "─", width: 1)))
    }

    @Test(arguments: newKinds.indices)
    func bundledEngineDrawsTheNewerDiagramKinds(index: Int) throws {
        let (kind, source, label) = Self.newKinds[index]
        let layout = try #require(PickyMermaidLayoutEngine.shared.layout(for: source))

        #expect(layout.kind == kind)
        #expect(labels(in: layout).joined(separator: " ").contains(label))
        // The caption and the VoiceOver label name the kind, not the generic "Diagram".
        #expect(layout.kindLabel != L10n.t("hud.markdown.diagram.generic"))
        #expect(layout.kindLabel != kind.labelKey)
    }

    @Test func kebabCaseIdsStayOneNodeAndParallelEdgesKeepEveryLabel() throws {
        let engine = PickyMermaidLayoutEngine.shared
        let kebab = try #require(engine.layout(for: "flowchart LR\n  step-1-->step-2"))
        #expect(labels(in: kebab) == ["step-1", "step-2"])

        let parallel = try #require(engine.layout(for: "flowchart LR\n  A -->|one| B\n  A -->|two| B"))
        #expect(labels(in: parallel).contains("one / two"))
    }

    @Test func gridPaintsEveryBoxAndBlockGlyphAsAShape() throws {
        // Double borders (diamonds), activations, pie bars and git lanes: a glyph
        // the painter has no shape for falls back to the font and leaves gaps.
        let sources = [
            "flowchart TD\n  A{Ok?} ==>|yes| B\n  A -->|no| C",
            "sequenceDiagram\n  A->>+B: hi\n  B-->>-A: ok"
        ] + Self.newKinds.map(\.1)
        for source in sources {
            let layout = try #require(PickyMermaidLayoutEngine.shared.layout(for: source))
            var glyphs: Set<String> = []
            for span in layout.rows.joined() where span.role != .text && span.role != .edgeLabel {
                for cell in span.cells where cell.text.unicodeScalars.contains(where: { (0x2500...0x259F).contains($0.value) }) {
                    glyphs.insert(cell.text)
                }
            }
            #expect(!glyphs.isEmpty)
            for glyph in glyphs {
                #expect(
                    PickyMermaidGridView.BoxArms.table[glyph] != nil || PickyMermaidGridView.Block.table[glyph] != nil,
                    "\(glyph) in \(source)"
                )
            }
        }
    }

    @Test func undrawableSourcesHaveNoLayout() {
        let engine = PickyMermaidLayoutEngine.shared
        #expect(engine.layout(for: Self.gantt) == nil)
        #expect(engine.layout(for: "   \n") == nil)
        #expect(PickyMermaidLayoutEngine(bundleURL: nil).layout(for: Self.sequence) == nil)
    }

    @Test func bubbleDrawsSupportedDiagramsAndKeepsOthersAsCode() {
        let drawn = configuredContent("Intro\n\n```mermaid\n\(Self.sequence)\n```")
        #expect(gridViews(in: drawn).count == 1)

        let unsupported = configuredContent("```mermaid\n\(Self.gantt)\n```")
        #expect(gridViews(in: unsupported).isEmpty)
        #expect(textViewStrings(in: unsupported).contains { $0.contains("title Plan") })
    }

    @Test func revealingSourceReplacesDiagramAndRemeasuresBubble() {
        let markdown = "```mermaid\n\(Self.sequence)\n```"
        let content = configuredContent(markdown)
        let diagramSize = content.measuredSize(forWidth: 400)

        content.configure(
            markdown: markdown,
            codeBlockMaxLines: 0,
            onOpenAsReport: nil,
            onCopyText: nil,
            onEditText: nil,
            revealedDiagramSources: [Self.sequence]
        )

        #expect(gridViews(in: content).isEmpty)
        #expect(textViewStrings(in: content).contains(Self.sequence))
        // Same markdown and width: a stale cached height would clip the source.
        #expect(content.measuredSize(forWidth: 400) != diagramSize)
    }

    /// The labels a layout draws as text, in reading order.
    private func labels(in layout: PickyMermaidLayout) -> [String] {
        var labels: [String] = []
        for span in layout.rows.joined() where span.role == .text || span.role == .edgeLabel {
            let text = span.cells.map(\.text).joined().trimmingCharacters(in: .whitespaces)
            if !text.isEmpty { labels.append(text) }
        }
        return labels
    }

    private func configuredContent(_ markdown: String) -> PickyBubbleMarkdownContentView {
        let view = PickyBubbleMarkdownContentView()
        view.configure(markdown: markdown, codeBlockMaxLines: 0, onOpenAsReport: nil, onCopyText: nil, onEditText: nil)
        return view
    }

    private func descendants(of view: NSView) -> [NSView] {
        view.subviews + view.subviews.flatMap(descendants(of:))
    }

    private func gridViews(in view: NSView) -> [PickyMermaidGridView] {
        descendants(of: view).compactMap { $0 as? PickyMermaidGridView }
    }

    private func textViewStrings(in view: NSView) -> [String] {
        descendants(of: view).compactMap { ($0 as? NSTextView)?.string }
    }
}
