//
//  PickyCursorResponseBubbleView.swift
//  Picky
//
//  Cached layout + SwiftUI surface for the short response bubble that follows
//  the cursor. BlueCursorView itself re-renders at cursor/timeline cadence, so
//  markdown parsing and CoreText truncation live here and run only when the
//  response text changes.
//

import AppKit
import Combine
import SwiftUI

struct PickyCursorResponseBubbleLayout {
    struct Metrics: Equatable {
        static let maxLines: Int = 16
        static let cornerRadius: CGFloat = DS.CornerRadius.medium

        /// The 11pt bubble Picky shipped with wrapped at 302pt. Width and padding
        /// grow with the font so a line holds the same number of characters at
        /// every size and the wrap points do not move when the user changes it.
        private static let referenceFontSize: CGFloat = 11
        private static let referenceTextWidth: CGFloat = 302
        private static let referenceHorizontalPadding: CGFloat = 9
        private static let referenceVerticalPadding: CGFloat = 6
        /// Pickle message body size that `PickyMarkdownBlockSpacing.bubble` is tuned for.
        private static let pickleBodySize: CGFloat = 13

        let fontSize: CGFloat
        let maxTextWidth: CGFloat
        let horizontalPadding: CGFloat
        let verticalPadding: CGFloat
        /// Extra space between wrapped lines. SwiftUI on macOS 14 has no line-height
        /// multiple, so the Pickle message multiple is converted to the absolute gap
        /// it adds on top of the font's natural line height.
        let lineSpacing: CGFloat
        /// Gap between paragraphs, the Pickle message paragraph gap scaled to this size.
        /// Wrapped lines inside a paragraph are already `lineSpacing` apart, so the
        /// stack between two paragraphs adds both.
        let paragraphSpacing: CGFloat

        var font: NSFont { .systemFont(ofSize: fontSize, weight: .medium) }

        static func forTextSize(_ textSize: PickyCursorBubbleTextSize) -> Metrics {
            table[textSize] ?? Metrics(textSize: textSize)
        }

        private static let table: [PickyCursorBubbleTextSize: Metrics] = Dictionary(
            uniqueKeysWithValues: PickyCursorBubbleTextSize.allCases.map { ($0, Metrics(textSize: $0)) }
        )

        private init(textSize: PickyCursorBubbleTextSize) {
            let size = textSize.fontSize
            let scale = size / Self.referenceFontSize
            fontSize = size
            maxTextWidth = (Self.referenceTextWidth * scale).rounded()
            horizontalPadding = (Self.referenceHorizontalPadding * scale).rounded()
            verticalPadding = (Self.referenceVerticalPadding * scale).rounded()
            let naturalLineHeight = NSLayoutManager().defaultLineHeight(
                for: .systemFont(ofSize: size, weight: .medium)
            )
            lineSpacing = naturalLineHeight * (PickyMarkdownInlineTextView.bubbleLineHeightMultiple - 1)
            paragraphSpacing = PickyMarkdownBlockSpacing.bubble.paragraph * size / Self.pickleBodySize
        }
    }

    let sourceText: String
    let textSize: PickyCursorBubbleTextSize
    let metrics: Metrics
    /// Paragraphs split at blank lines, already cut to the shared 16-line budget.
    /// A blank line would otherwise render as a full empty line, twice the gap a
    /// Pickle message leaves between paragraphs.
    private(set) var paragraphs: [AttributedString]
    let textWidth: CGFloat
    /// Number of visual lines the truncated paragraphs wrap to at `textWidth`. Used by
    /// the cache to reject transient renders that are shorter than what is already shown.
    let lineCount: Int

    init(sourceText: String, textSize: PickyCursorBubbleTextSize = .standard) {
        self.sourceText = sourceText
        self.textSize = textSize
        let metrics = Metrics.forTextSize(textSize)
        self.metrics = metrics
        let font = metrics.font
        let sources = Self.paragraphSources(of: sourceText)
        let measuredWidth = sources.map { source in
            PickyBubbleLayout.textWidth(
                for: PickyBubbleMarkdown.displayString(for: source),
                font: font,
                maxWidth: metrics.maxTextWidth
            )
        }.max() ?? 1
        textWidth = measuredWidth

        func lines(_ text: AttributedString) -> Int {
            PickyBubbleLayout.visualLineCount(text, font: font, lineSpacing: metrics.lineSpacing, width: measuredWidth)
        }
        func truncated(_ source: String, maxLines: Int) -> (text: AttributedString, wasCut: Bool) {
            let parsed = PickyBubbleMarkdown.attributedText(for: source)
            let text = PickyBubbleLayout.truncatedAttributedText(
                parsed,
                font: font,
                lineSpacing: metrics.lineSpacing,
                width: measuredWidth,
                maxLines: maxLines
            )
            return (text, text != parsed)
        }

        var kept: [AttributedString] = []
        var keptLineCounts: [Int] = []
        var usedLines = 0
        for (index, source) in sources.enumerated() {
            let remaining = Metrics.maxLines - usedLines
            if remaining <= 0, let lastLines = keptLineCounts.last {
                // The budget ran out exactly at a paragraph break. Re-cut the last kept
                // paragraph together with the next one so the bubble still ends in an
                // ellipsis instead of silently dropping the rest.
                kept[kept.count - 1] = truncated(sources[index - 1] + "\n" + source, maxLines: lastLines).text
                break
            }
            let paragraph = truncated(source, maxLines: remaining)
            let paragraphLines = lines(paragraph.text)
            kept.append(paragraph.text)
            keptLineCounts.append(paragraphLines)
            usedLines += paragraphLines
            if paragraph.wasCut { break }
        }
        paragraphs = kept
        lineCount = usedLines
    }

    /// Opacity of the text the voice is not reading, against the full white of the
    /// sentence it is reading. Color only, so the wrap points and the size do not move.
    static let unreadTextOpacity: Double = 0.6

    /// The same layout with every sentence but the one being read dimmed. Returns the
    /// layout unchanged when that sentence is not in the shown text or is all of it.
    func emphasizing(_ reading: PickyResponseReadingPosition?) -> PickyCursorResponseBubbleLayout {
        guard let reading,
              let ranges = PickyResponseReadingHighlight.ranges(
                  inParagraphs: paragraphs.map { String($0.characters) },
                  reading: reading
              ) else { return self }
        var copy = self
        let dimmed = Color.white.opacity(Self.unreadTextOpacity)
        for (index, range) in ranges.enumerated() {
            var paragraph = copy.paragraphs[index]
            guard let range else {
                paragraph.foregroundColor = dimmed
                copy.paragraphs[index] = paragraph
                continue
            }
            let characters = paragraph.characters
            let lower = characters.index(paragraph.startIndex, offsetBy: range.lowerBound)
            let upper = characters.index(paragraph.startIndex, offsetBy: range.upperBound)
            if paragraph.startIndex < lower { paragraph[paragraph.startIndex..<lower].foregroundColor = dimmed }
            if upper < paragraph.endIndex { paragraph[upper..<paragraph.endIndex].foregroundColor = dimmed }
            copy.paragraphs[index] = paragraph
        }
        return copy
    }

    /// Splits at lines that are empty or whitespace only. Text without a blank line
    /// stays one paragraph, so single newlines (list items, short line breaks) keep
    /// their place inside it.
    static func paragraphSources(of text: String) -> [String] {
        var result: [String] = []
        var current: [Substring] = []
        for line in text.split(separator: "\n", omittingEmptySubsequences: false) {
            if line.allSatisfy(\.isWhitespace) {
                if !current.isEmpty {
                    result.append(current.joined(separator: "\n"))
                    current = []
                }
            } else {
                current.append(line)
            }
        }
        if !current.isEmpty { result.append(current.joined(separator: "\n")) }
        return result.isEmpty ? [text] : result
    }
}

final class PickyCursorResponseBubbleLayoutCache: ObservableObject {
    @Published private var cachedLayout: PickyCursorResponseBubbleLayout?
    private var cachedContentIdentity: String?
    /// The last emphasized layout. The cursor view asks every frame while the voice stays
    /// on one sentence; plain storage, so reading it during a body evaluation is safe.
    private var emphasized: (reading: PickyResponseReadingPosition, sourceText: String, textSize: PickyCursorBubbleTextSize, layout: PickyCursorResponseBubbleLayout)?

    /// `layout(for:)` with the sentence the voice is reading set apart from the rest.
    func layout(
        for sourceText: String,
        contentIdentity: String? = nil,
        textSize: PickyCursorBubbleTextSize = .standard,
        reading: PickyResponseReadingPosition?
    ) -> PickyCursorResponseBubbleLayout? {
        guard let base = layout(for: sourceText, contentIdentity: contentIdentity, textSize: textSize) else { return nil }
        guard let reading else { return base }
        if let emphasized,
           emphasized.reading == reading,
           emphasized.sourceText == base.sourceText,
           emphasized.textSize == base.textSize {
            return emphasized.layout
        }
        let layout = base.emphasizing(reading)
        emphasized = (reading, base.sourceText, base.textSize, layout)
        return layout
    }

    /// Returns a layout for the current text. On a cache miss the layout is
    /// computed synchronously instead of returning nil, so the response bubble
    /// never blanks for the one frame between a text change and the async cache
    /// warm in `update(for:)`. That transient nil is what made the blue bubble
    /// flicker as narration sentences accumulated or swapped at visual boundaries.
    /// Computed inline without mutating `@Published` state so this stays safe to
    /// call during a SwiftUI body evaluation; `update(for:)` still warms the
    /// cache so steady-state renders reuse the stored layout.
    func layout(
        for sourceText: String,
        contentIdentity: String? = nil,
        textSize: PickyCursorBubbleTextSize = .standard
    ) -> PickyCursorResponseBubbleLayout? {
        guard !sourceText.isEmpty else { return nil }
        if let cachedLayout {
            if cachedContentIdentity == contentIdentity,
               cachedLayout.textSize == textSize,
               cachedLayout.sourceText == sourceText {
                return cachedLayout
            }
            let candidate = PickyCursorResponseBubbleLayout(sourceText: sourceText, textSize: textSize)
            guard cachedContentIdentity == contentIdentity,
                  cachedLayout.textSize == textSize else { return candidate }
            return stabilized(candidate, against: cachedLayout)
        }
        return PickyCursorResponseBubbleLayout(sourceText: sourceText, textSize: textSize)
    }

    func update(
        for sourceText: String,
        contentIdentity: String? = nil,
        textSize: PickyCursorBubbleTextSize = .standard
    ) {
        guard !sourceText.isEmpty else {
            clear()
            return
        }
        guard cachedContentIdentity != contentIdentity
                || cachedLayout?.textSize != textSize
                || cachedLayout?.sourceText != sourceText else { return }
        let candidate = PickyCursorResponseBubbleLayout(sourceText: sourceText, textSize: textSize)
        // Line counts are only comparable at the same size; a size change replaces the layout.
        if let current = cachedLayout,
           cachedContentIdentity == contentIdentity,
           current.textSize == textSize {
            cachedLayout = stabilized(candidate, against: current)
        } else {
            cachedLayout = candidate
        }
        cachedContentIdentity = contentIdentity
    }

    /// Within one content identity the response is append-only, so a candidate that wraps to
    /// fewer visual lines than the layout already on screen is a transient regression: a
    /// TTS/narration state race briefly hands back a shorter text variant (streamed vs
    /// spoken/narration text differ in whitespace, so a plain prefix check misses it). A new
    /// reply or visual narration segment has a different identity and bypasses this stabilization.
    private func stabilized(
        _ candidate: PickyCursorResponseBubbleLayout,
        against current: PickyCursorResponseBubbleLayout
    ) -> PickyCursorResponseBubbleLayout {
        candidate.lineCount < current.lineCount ? current : candidate
    }

    func clear() {
        emphasized = nil
        guard cachedLayout != nil else { return }
        cachedLayout = nil
        cachedContentIdentity = nil
    }
}

struct PickyCursorResponseBubbleView: View {
    let layout: PickyCursorResponseBubbleLayout

    var body: some View {
        let metrics = layout.metrics
        let shape = RoundedRectangle(cornerRadius: PickyCursorResponseBubbleLayout.Metrics.cornerRadius, style: .continuous)
        VStack(alignment: .leading, spacing: metrics.lineSpacing + metrics.paragraphSpacing) {
            ForEach(Array(layout.paragraphs.enumerated()), id: \.offset) { _, paragraph in
                Text(paragraph)
                    .lineSpacing(metrics.lineSpacing)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .font(.system(size: metrics.fontSize, weight: .medium)) // design-token-exception: user-chosen reply text size step drives the bubble layout metrics
        .foregroundColor(.white)
        .multilineTextAlignment(.leading)
        .frame(width: layout.textWidth, alignment: .leading)
        .fixedSize(horizontal: false, vertical: true)
        .padding(.horizontal, metrics.horizontalPadding)
        .padding(.vertical, metrics.verticalPadding)
        .background(
            shape
                .fill(DS.Colors.overlayCursorBlue)
                .shadow(color: Color.black.opacity(0.28), radius: 12, x: 0, y: 4)
                .shadow(color: DS.Colors.overlayCursorBlue.opacity(0.48), radius: 8, x: 0, y: 0)
        )
        .overlay(shape.stroke(Color.white.opacity(0.38), lineWidth: 0.8))
    }
}
