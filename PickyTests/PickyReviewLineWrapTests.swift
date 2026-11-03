//
//  PickyReviewLineWrapTests.swift
//  PickyTests
//
//  Where the review viewers break a long line when wrapping is on.
//

import AppKit
import Testing
@testable import Picky

@MainActor
struct PickyReviewLineWrapTests {
    @Test func aShortLineStaysOnOneVisualLine() {
        let wrap = PickyReviewLineWrap.layout("let total = 1", width: 400)
        #expect(wrap.rowCount == 1)
    }

    @Test func aLongLineBreaksAtSpacesIntoPiecesThatFitAndKeepItsIndentation() {
        let text = "        " + (1...40).map { "word\($0)" }.joined(separator: " ")
        let width: CGFloat = PickyReviewMetrics.codeCharacterWidth * 50
        let wrap = PickyReviewLineWrap.layout(text, width: width)
        let pieces = wrap.fragments.map { (text as NSString).substring(with: $0) }

        #expect(wrap.rowCount > 1)
        #expect(pieces.joined() == text, "every character shows exactly once")
        for (index, piece) in pieces.enumerated() {
            let available = index == 0 ? width : width - wrap.indent
            #expect(PickyReviewLineGlyphs.drawnWidth(piece.trimmingCharacters(in: .whitespaces)) <= available)
            if index > 0 { #expect(!piece.hasPrefix(" ") && pieces[index - 1].hasSuffix(" "), "breaks after a space: \(piece)") }
        }
        #expect(wrap.indent == PickyReviewLineGlyphs.drawnWidth("        "))
    }

    @Test func aWordLongerThanTheWidthBreaksInsideIt() {
        let text = String(repeating: "x", count: 200)
        let wrap = PickyReviewLineWrap.layout(text, width: PickyReviewMetrics.codeCharacterWidth * 50)
        #expect(wrap.rowCount == 4)
    }
}
