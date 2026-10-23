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

    @Test func undrawableSourcesHaveNoLayout() {
        let engine = PickyMermaidLayoutEngine.shared
        #expect(engine.layout(for: "pie title Share\n  \"A\" : 1") == nil)
        #expect(engine.layout(for: "   \n") == nil)
        #expect(PickyMermaidLayoutEngine(bundleURL: nil).layout(for: Self.sequence) == nil)
    }

    @Test func bubbleDrawsSupportedDiagramsAndKeepsOthersAsCode() {
        let drawn = configuredContent("Intro\n\n```mermaid\n\(Self.sequence)\n```")
        #expect(gridViews(in: drawn).count == 1)

        let unsupported = configuredContent("```mermaid\npie title Share\n  \"A\" : 1\n```")
        #expect(gridViews(in: unsupported).isEmpty)
        #expect(textViewStrings(in: unsupported).contains { $0.contains("pie title Share") })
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
