//
//  PickyResponseReadingHighlightTests.swift
//  PickyTests
//

import Foundation
import SwiftUI
import Testing
@testable import Picky

@MainActor
struct PickyResponseReadingHighlightTests {
    /// The text the bubble leaves at full strength, paragraph by paragraph.
    private func emphasizedText(
        _ source: String,
        reading: PickyResponseReadingPosition?
    ) -> [String] {
        PickyCursorResponseBubbleLayout(sourceText: source).emphasizing(reading).paragraphs.map { paragraph in
            paragraph.runs
                .filter { $0.foregroundColor == nil }
                .map { String(paragraph[$0.range].characters) }
                .joined()
        }
    }

    @Test func onlyTheSentenceBeingReadStaysAtFullStrength() {
        let text = "첫 문장이에요. 둘째 문장이에요. 셋째 문장이에요."

        let emphasized = emphasizedText(
            text,
            reading: PickyResponseReadingPosition(current: "둘째 문장이에요.", upcoming: ["셋째 문장이에요."])
        )

        #expect(emphasized == ["둘째 문장이에요."])
    }

    // The final reply replaces the joined sentences with its own Markdown and line
    // breaks while the queued sentences are still being read.
    @Test func sentenceIsFoundInsideTheFinalReplysMarkdownAndParagraphs() {
        let text = "먼저 **설정**을 열어요.\n\n그다음 `모델`을 고르면 돼요."

        let first = emphasizedText(
            text,
            reading: PickyResponseReadingPosition(current: "먼저 **설정**을 열어요.", upcoming: ["그다음 `모델`을 고르면 돼요."])
        )
        let second = emphasizedText(text, reading: PickyResponseReadingPosition(current: "그다음 `모델`을 고르면 돼요."))

        #expect(first == ["먼저 설정을 열어요.", ""])
        #expect(second == ["", "그다음 모델을 고르면 돼요."])
    }

    @Test func repeatedSentenceIsToldApartByWhatIsQueuedAfterIt() {
        let text = "네. 확인했어요. 네. 끝났어요."

        let firstYes = emphasizedText(
            text,
            reading: PickyResponseReadingPosition(current: "네.", upcoming: ["확인했어요.", "네.", "끝났어요."])
        )
        let secondYes = emphasizedText(
            text,
            reading: PickyResponseReadingPosition(current: "네.", upcoming: ["끝났어요."])
        )

        #expect(firstYes == ["네."])
        #expect(secondYes == ["네."])
        let firstLayout = PickyCursorResponseBubbleLayout(sourceText: text)
            .emphasizing(PickyResponseReadingPosition(current: "네.", upcoming: ["확인했어요.", "네.", "끝났어요."]))
        let secondLayout = PickyCursorResponseBubbleLayout(sourceText: text)
            .emphasizing(PickyResponseReadingPosition(current: "네.", upcoming: ["끝났어요."]))
        #expect(firstLayout.paragraphs != secondLayout.paragraphs)
    }

    @Test func textStaysUnchangedWhenNothingSetsOneSentenceApart() {
        let text = "한 문장만 있어요."
        let plain = PickyCursorResponseBubbleLayout(sourceText: text).paragraphs

        // The whole bubble is the sentence being read.
        #expect(PickyCursorResponseBubbleLayout(sourceText: text)
            .emphasizing(PickyResponseReadingPosition(current: text)).paragraphs == plain)
        // The sentence is not in the shown text (cut off, or another reply).
        #expect(PickyCursorResponseBubbleLayout(sourceText: text)
            .emphasizing(PickyResponseReadingPosition(current: "다른 답변이에요.")).paragraphs == plain)
        #expect(PickyCursorResponseBubbleLayout(sourceText: text).emphasizing(nil).paragraphs == plain)
    }

    @Test func emphasisDoesNotChangeTheBubblesSize() {
        let text = "첫 문장이에요. 둘째 문장이에요. 셋째 문장이에요."
        let plain = PickyCursorResponseBubbleLayout(sourceText: text)

        let emphasized = plain.emphasizing(PickyResponseReadingPosition(current: "둘째 문장이에요."))

        #expect(emphasized.lineCount == plain.lineCount)
        #expect(emphasized.textWidth == plain.textWidth)
        #expect(emphasized.paragraphs.map { String($0.characters) } == plain.paragraphs.map { String($0.characters) })
    }
}
