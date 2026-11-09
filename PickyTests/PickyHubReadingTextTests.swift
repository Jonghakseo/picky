//
//  PickyHubReadingTextTests.swift
//  PickyTests
//
//  The Hub's reading text (inbox body, meeting summary and decisions) is one selectable text: selecting
//  all of it and copying gives every block's words in reading order, without markdown markup.
//

import AppKit
import Testing
@testable import Picky

@MainActor
struct PickyHubReadingTextTests {
    @Test func copyingTheWholeBodyKeepsEveryBlockInReadingOrder() throws {
        let markdown = """
        **판정: 우회 시도 의심**

        `graph.orbitlab.example`의 요청이 막혔습니다.

        | 시각 | 메서드 |
        |---|---|
        | 19:19:26 | GET |

        - 현재 피해는 없습니다.
        할 일
        """
        let view = PickyHubReadingTextView.make()
        view.textStorage?.setAttributedString(PickyHubReadingDocument.attributedString(
            PickyHubReadingBlock.blocks(markdown: markdown, sectionLabel: "결정", bullets: ["16일부터 합류한다.", "번역 선택기는 미룬다."])
        ))

        // The test host keeps the pasteboard off, so read what ⌘C would copy: the selected plain text.
        view.selectAll(nil)
        let selected = view.selectedRange()
        #expect(selected.location == 0 && selected.length == (view.string as NSString).length)
        let copied = (view.string as NSString).substring(with: selected)

        let expectedOrder = ["판정: 우회 시도 의심", "graph.orbitlab.example의 요청이 막혔습니다.", "시각", "메서드", "19:19:26", "GET",
                             "현재 피해는 없습니다.", "결정", "16일부터 합류한다.", "번역 선택기는 미룬다."]
        var cursor = copied.startIndex
        for piece in expectedOrder {
            let found = try #require(copied.range(of: piece, range: cursor..<copied.endIndex), "\(piece) missing or out of order in \(copied)")
            cursor = found.upperBound
        }
        #expect(!copied.contains("**"))
        #expect(!copied.contains("|"))
        #expect(!copied.contains("`"))
    }
}
