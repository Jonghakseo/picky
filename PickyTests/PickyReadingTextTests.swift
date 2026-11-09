//
//  PickyReadingTextTests.swift
//  PickyTests
//
//  A markdown text in the Hub, the report viewer, and the meeting card is one selectable text: selecting all
//  of it gives every block's words in reading order without markdown markup, and the report can still find
//  where each block sits to scroll its outline and search there.
//

import AppKit
import Testing
@testable import Picky

@MainActor
struct PickyReadingTextTests {
    private func view(_ blocks: [PickyReadingBlock], style: PickyReadingStyle) -> PickyReadingTextView {
        let view = PickyReadingTextView.make()
        let output = PickyReadingDocumentBuilder.build(blocks, style: style, scale: 1)
        view.textStorage?.setAttributedString(output.text)
        view.blockRanges = output.ranges
        view.setFrameSize(NSSize(width: 600, height: view.height(forWidth: 600)))
        return view
    }

    @Test func copyingTheWholeBodyKeepsEveryBlockInReadingOrder() throws {
        let markdown = """
        **판정: 우회 시도 의심**

        `graph.orbitlab.example`의 요청이 막혔습니다.

        | 시각 | 메서드 |
        |---|---|
        | 19:19:26 | GET |

        ```
        let answer = 42
        ```

        - 현재 피해는 없습니다.
        """
        var blocks = PickyReadingBlock.blocks(markdown: markdown)
        blocks += [.sectionLabel("결정"), .bullet("16일부터 합류한다."), .plainLines(["/Users/me/work"], monospaced: true)]
        let view = view(blocks, style: .hubReading)

        // The test host keeps the pasteboard off, so read what ⌘C would copy: the selected plain text.
        view.selectAll(nil)
        let selected = view.selectedRange()
        #expect(selected.location == 0 && selected.length == (view.string as NSString).length)
        let copied = (view.string as NSString).substring(with: selected)

        let expectedOrder = ["판정: 우회 시도 의심", "graph.orbitlab.example의 요청이 막혔습니다.", "시각", "메서드", "19:19:26", "GET",
                             "let answer = 42", "현재 피해는 없습니다.", "결정", "16일부터 합류한다.", "/Users/me/work"]
        var cursor = copied.startIndex
        for piece in expectedOrder {
            let found = try #require(copied.range(of: piece, range: cursor..<copied.endIndex), "\(piece) missing or out of order in \(copied)")
            cursor = found.upperBound
        }
        #expect(!copied.contains("**"))
        #expect(!copied.contains("|"))
        #expect(!copied.contains("`"))
    }

    @Test func reportBlocksKeepAPlaceInsideTheTextForTheOutlineAndSearch() throws {
        let presentations = PickyReportBlockPresentation.blocks(from: """
        # 영향 조사

        결론부터: 환경변수 패치만으로는 안 됩니다.

        ## 지금 구조

        | 구분 | 위치 |
        |---|---|
        | 필수 | url-util.ts |

        ## 외부 연동
        - 알림톡 템플릿 재검수
        """)
        let view = view(presentations.map { .markdown($0.block, id: $0.id) }, style: .report)

        let frames = view.blockFrames()
        let tops = try presentations.map { try #require(frames[$0.id], "no place for \($0.id)").minY }
        #expect(tops == tops.sorted())
        #expect(Set(tops).count == tops.count)
        #expect(try #require(tops.last) < view.height(forWidth: 600))
    }
}
