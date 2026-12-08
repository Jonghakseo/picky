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
    /// The text the bubble shows in a given color, paragraph by paragraph.
    private func textShown(
        _ source: String,
        reading: PickyResponseReadingPosition?,
        in color: Color = PickyCursorResponseBubbleLayout.readingTextColor
    ) -> [String] {
        PickyCursorResponseBubbleLayout(sourceText: source).emphasizing(reading).paragraphs.map { paragraph in
            paragraph.runs
                .filter { $0.foregroundColor == color }
                .map { String(paragraph[$0.range].characters) }
                .joined()
        }
    }

    /// The text the bubble sets apart as being read, paragraph by paragraph.
    private func emphasizedText(_ source: String, reading: PickyResponseReadingPosition?) -> [String] {
        textShown(source, reading: reading)
    }

    @Test func onlyTheSentenceBeingReadIsColored() {
        let text = "첫 문장이에요. 둘째 문장이에요. 셋째 문장이에요."

        let emphasized = emphasizedText(
            text,
            reading: PickyResponseReadingPosition(current: "둘째 문장이에요.", upcoming: ["셋째 문장이에요."])
        )

        #expect(emphasized == ["둘째 문장이에요."])
        #expect(textShown(
            text,
            reading: PickyResponseReadingPosition(current: "둘째 문장이에요.", upcoming: ["셋째 문장이에요."]),
            in: PickyCursorResponseBubbleLayout.unreadTextColor
        ) == ["첫 문장이에요.  셋째 문장이에요."])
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
    /// Thirty one-line sentences in one paragraph, far past the bubble's line budget.
    private let longReply = (1...30).map { "\($0)번째로 확인한 내용을 한 줄 넘게 풀어서 설명하는 문장이에요." }.joined(separator: " ")
    private func sentence(_ number: Int) -> String { "\(number)번째로 확인한 내용을 한 줄 넘게 풀어서 설명하는 문장이에요." }
    /// The voice on sentence `number` with the rest of the reply queued behind it.
    private func reading(_ number: Int) -> PickyResponseReadingPosition {
        PickyResponseReadingPosition(current: sentence(number), upcoming: number < 30 ? (number + 1...30).map(sentence) : [])
    }

    private func coloredText(_ layout: PickyCursorResponseBubbleLayout) -> String {
        layout.paragraphs.flatMap { paragraph in
            paragraph.runs.filter { $0.foregroundColor == PickyCursorResponseBubbleLayout.readingTextColor }.map { String(paragraph[$0.range].characters) }
        }.joined()
    }

    // Regression: a long reply showed only its first lines, so the sentence being read
    // left the bubble and nothing marked where the voice was.
    @Test func windowFollowsTheSentenceBeingReadInALongReply() {
        let plain = PickyCursorResponseBubbleLayout(sourceText: longReply)
        #expect(plain.firstVisibleLine == 0)
        #expect(plain.lineCount == PickyCursorResponseBubbleLayout.Metrics.maxLines)

        for number in [1, 2, 12, 29, 30] {
            let layout = plain.emphasizing(reading(number))

            #expect(coloredText(layout).hasPrefix("\(number)번째로"), "sentence \(number)")
            #expect(layout.lineCount == PickyCursorResponseBubbleLayout.Metrics.maxLines)
            #expect(layout.textWidth == plain.textWidth)
        }
        let early = plain.emphasizing(reading(1))
        let middle = plain.emphasizing(reading(12))
        let last = plain.emphasizing(reading(30))
        #expect(early.firstVisibleLine == 0)
        #expect(middle.firstVisibleLine > 0)
        #expect(last.firstVisibleLine > middle.firstVisibleLine)
        // More below the window is signalled; the end of the reply is not.
        #expect(middle.paragraphs.last.map { String($0.characters).hasSuffix("\u{2026}") } == true)
        #expect(last.paragraphs.last.map { String($0.characters).hasSuffix("\u{2026}") } == false)
    }

    @Test func windowStaysWhereTheVoiceStoppedAndASilentReplyStartsAtItsFirstLine() {
        let cache = PickyCursorResponseBubbleLayoutCache()
        let reading = reading(20)

        let whileReading = cache.layout(for: longReply, reading: reading)
        let afterReading = cache.layout(for: longReply, reading: nil)

        #expect((whileReading?.firstVisibleLine ?? 0) > 0)
        #expect(afterReading?.firstVisibleLine == whileReading?.firstVisibleLine)
        #expect(afterReading.map(coloredText) == "")

        let silent = PickyCursorResponseBubbleLayoutCache().layout(for: longReply, reading: nil)
        #expect(silent?.firstVisibleLine == 0)
    }
}
