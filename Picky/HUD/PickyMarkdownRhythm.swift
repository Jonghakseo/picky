//
//  PickyMarkdownRhythm.swift
//  Picky
//
//  The Pickle bubble's reading rhythm, the one users found easiest to read, as the source every other
//  long markdown surface scales from its own body size: the Hub conversation, the inbox, meeting notes,
//  the Messages panel, and the meeting card (`PickyReadingStyle`). The bubble reads `lineHeightMultiple`
//  through `PickyMarkdownInlineTextView.bubbleLineHeightMultiple`. Its type sizes stay literals in
//  `PickyHUDTypography` (the remote PWA token extractor reads them), and a test keeps them equal to
//  `bubbleBodySize` and `bubbleHeadingSizes`: change both together. `inlineCodeRatio` is the bubble's
//  measured 12/13 and is not read by the bubble.
//

import CoreGraphics

enum PickyMarkdownRhythm {
    /// Body size the bubble values below were tuned at.
    static let bubbleBodySize: CGFloat = 13

    /// Line height as a multiple of the font's natural line height. Hangul fills more of the em than Latin
    /// lowercase, so wrapped lines need this extra leading to stay distinct.
    static let lineHeightMultiple: CGFloat = 1.30

    /// Bubble heading ladder for levels 1, 2, and 3 and deeper, at `bubbleBodySize`.
    static let bubbleHeadingSizes: [CGFloat] = [17, 15.5, 14]

    /// Inline `code` size against the body: the bubble draws it at 12 pt in a 13 pt body.
    static let inlineCodeRatio: CGFloat = 12 / 13

    /// The bubble's heading ladder at another body size, rounded to the half point.
    static func headingSizes(forBody size: CGFloat) -> [CGFloat] {
        bubbleHeadingSizes.map { ($0 / bubbleBodySize * size * 2).rounded() / 2 }
    }

    /// The bubble's block gaps at another body size.
    static func blockSpacing(forBody size: CGFloat) -> PickyMarkdownBlockSpacing.Metrics {
        PickyMarkdownBlockSpacing.bubble.scaled(by: size / bubbleBodySize)
    }
}
