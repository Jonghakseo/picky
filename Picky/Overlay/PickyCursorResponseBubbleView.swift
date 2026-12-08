//
//  PickyCursorResponseBubbleView.swift
//  Picky
//
//  Cached layout + SwiftUI surface for the reply card that follows the cursor
//  (a blue bubble until 2026-12; "bubble" in names here means that card). BlueCursorView itself re-renders at cursor/timeline cadence, so
//  markdown parsing and CoreText truncation live here and run only when the
//  response text changes.
//

import AppKit
import Combine
import SwiftUI

struct PickyCursorResponseBubbleLayout {
    struct Metrics: Equatable {
        /// Lines the bubble shows at once. A longer reply shows a window of this many
        /// lines that follows the sentence being read.
        static let maxLines: Int = 8
        static let cornerRadius: CGFloat = DS.CornerRadius.panel

        /// The 11pt bubble Picky shipped with wrapped at 302pt. Width and padding
        /// grow with the font so a line holds the same number of characters at
        /// every size and the wrap points do not move when the user changes it.
        /// The padding is the card's: 12pt and 8pt at the standard 13pt size.
        private static let referenceFontSize: CGFloat = 11
        private static let referenceTextWidth: CGFloat = 302
        private static let referenceHorizontalPadding: CGFloat = 10
        private static let referenceVerticalPadding: CGFloat = 7
        /// The name line above the reply is this much smaller than the reply's text.
        private static let headerFontSizeStep: CGFloat = 2
        /// Pickle message body size that `PickyMarkdownBlockSpacing.bubble` is tuned for.
        private static let pickleBodySize: CGFloat = 13

        let fontSize: CGFloat
        let maxTextWidth: CGFloat
        let horizontalPadding: CGFloat
        let verticalPadding: CGFloat
        /// Size of the name line above the reply, and the gap under it.
        let headerFontSize: CGFloat
        let headerSpacing: CGFloat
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
            headerFontSize = size - Self.headerFontSizeStep
            headerSpacing = (verticalPadding / 2).rounded()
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
    /// The paragraphs on screen: the reply split at blank lines and cut to the lines
    /// `firstVisibleLine ..< firstVisibleLine + lineCount` of the whole reply. A blank
    /// line would otherwise render as a full empty line, twice the gap a Pickle message
    /// leaves between paragraphs. Text cut off below ends in an ellipsis.
    private(set) var paragraphs: [AttributedString]
    let textWidth: CGFloat
    /// Number of visual lines on screen, at most `Metrics.maxLines`. Used by the cache to
    /// reject transient renders that are shorter than what is already shown.
    private(set) var lineCount: Int
    /// Index, among the visual lines of the whole reply, of the first line on screen.
    private(set) var firstVisibleLine: Int
    /// The whole reply, one entry per paragraph, and where each of its visual lines starts.
    private let allParagraphs: [AttributedString]
    private let lineStarts: [[Int]]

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
        allParagraphs = sources.map { PickyBubbleMarkdown.attributedText(for: $0) }
        lineStarts = allParagraphs.map {
            PickyBubbleLayout.visualLineStartOffsets($0, font: font, lineSpacing: metrics.lineSpacing, width: measuredWidth)
        }
        firstVisibleLine = 0
        let visible = Self.visibleParagraphs(
            of: allParagraphs,
            lineStarts: lineStarts,
            firstLine: 0,
            reading: nil,
            metrics: metrics,
            width: measuredWidth
        )
        paragraphs = visible.paragraphs
        lineCount = visible.lineCount
    }

    /// The same reply showing the window that starts at `firstLine`, clamped so the
    /// window stays full while the reply has enough lines.
    func showing(fromLine firstLine: Int) -> PickyCursorResponseBubbleLayout {
        showing(fromLine: firstLine, reading: nil)
    }

    /// The same reply with the sentence being read in full white, the rest dimmed, and
    /// the window moved so that sentence is on screen: it sits on the second
    /// line, with one line of what was just read above it, until the reply's end pins
    /// the window. Color and window only, so the wrap points do not move. Returns the
    /// layout unchanged when that sentence is not in the reply or is all of it.
    func emphasizing(_ reading: PickyResponseReadingPosition?) -> PickyCursorResponseBubbleLayout {
        guard let reading,
              let ranges = PickyResponseReadingHighlight.ranges(
                  inParagraphs: allParagraphs.map { String($0.characters) },
                  reading: reading
              ),
              let firstParagraph = ranges.firstIndex(where: { $0 != nil }),
              let firstRange = ranges[firstParagraph] else { return self }
        let lineInParagraph = (lineStarts[firstParagraph].lastIndex { $0 <= firstRange.lowerBound }) ?? 0
        let sentenceLine = lineStarts[..<firstParagraph].reduce(0) { $0 + $1.count } + lineInParagraph
        return showing(fromLine: sentenceLine - 1, reading: ranges)
    }

    private func showing(fromLine firstLine: Int, reading: [Range<Int>?]?) -> PickyCursorResponseBubbleLayout {
        let totalLines = lineStarts.reduce(0) { $0 + $1.count }
        let clamped = min(max(firstLine, 0), max(totalLines - Metrics.maxLines, 0))
        var copy = self
        copy.firstVisibleLine = clamped
        let visible = Self.visibleParagraphs(
            of: allParagraphs,
            lineStarts: lineStarts,
            firstLine: clamped,
            reading: reading,
            metrics: metrics,
            width: textWidth
        )
        copy.paragraphs = visible.paragraphs
        copy.lineCount = visible.lineCount
        return copy
    }

    /// Cuts the reply to the `Metrics.maxLines` visual lines from `firstLine`. A paragraph
    /// that starts above the window loses its first lines; every cut is at a line start,
    /// so the remaining text wraps exactly as it did inside the whole paragraph.
    private static func visibleParagraphs(
        of allParagraphs: [AttributedString],
        lineStarts: [[Int]],
        firstLine: Int,
        reading: [Range<Int>?]?,
        metrics: Metrics,
        width: CGFloat
    ) -> (paragraphs: [AttributedString], lineCount: Int) {
        let totalLines = lineStarts.reduce(0) { $0 + $1.count }
        let windowEnd = firstLine + Metrics.maxLines
        func cut(_ text: AttributedString, toLines maxLines: Int) -> AttributedString {
            PickyBubbleLayout.truncatedAttributedText(
                text,
                font: metrics.font,
                lineSpacing: metrics.lineSpacing,
                width: width,
                maxLines: maxLines
            )
        }

        var visible: [AttributedString] = []
        var visibleLines = 0
        var paragraphFirstLine = 0
        for (index, paragraph) in allParagraphs.enumerated() {
            let starts = lineStarts[index]
            defer { paragraphFirstLine += starts.count }
            let lower = max(firstLine, paragraphFirstLine)
            let upper = min(windowEnd, paragraphFirstLine + starts.count)
            guard lower < upper else { continue }

            let sliceStart = starts[lower - paragraphFirstLine]
            let from = paragraph.characters.index(paragraph.startIndex, offsetBy: sliceStart)
            var slice = AttributedString(paragraph[from...])
            if upper < paragraphFirstLine + starts.count {
                slice = cut(slice, toLines: upper - lower)
            } else if upper == windowEnd, upper < totalLines, index + 1 < allParagraphs.count {
                // The window ends exactly at a paragraph break. Cut this paragraph together
                // with the next one so the bubble still ends in an ellipsis instead of
                // silently dropping the rest.
                slice = cut(slice + AttributedString("\n") + allParagraphs[index + 1], toLines: upper - lower)
            }
            if reading != nil {
                slice.foregroundColor = unreadTextColor
            }
            if let range = reading?[index] {
                let length = slice.characters.count
                let lowerOffset = min(max(range.lowerBound - sliceStart, 0), length)
                let upperOffset = min(max(range.upperBound - sliceStart, 0), length)
                if lowerOffset < upperOffset {
                    let start = slice.characters.index(slice.startIndex, offsetBy: lowerOffset)
                    let end = slice.characters.index(slice.startIndex, offsetBy: upperOffset)
                    slice[start..<end].foregroundColor = readingTextColor
                }
            }
            visible.append(slice)
            visibleLines += upper - lower
        }
        // Text CoreText lays out to no line at all (whitespace only) is shown as it is.
        return visible.isEmpty ? (allParagraphs, totalLines) : (visible, visibleLines)
    }

    /// The sentence being read aloud, and the rest of the reply set back around it. Theme colors that
    /// resolve when drawn, so a cached layout follows a theme or appearance change.
    static var readingTextColor: Color { DS.Colors.textPrimary }
    static var unreadTextColor: Color { DS.Colors.textSecondary }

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
    /// The last layout that followed the voice. The cursor view asks every frame while the
    /// voice stays on one sentence; plain storage, so reading it during a body evaluation
    /// is safe. `reading` is nil once the voice stopped and the window stays where it was.
    private var followed: (reading: PickyResponseReadingPosition?, sourceText: String, textSize: PickyCursorBubbleTextSize, layout: PickyCursorResponseBubbleLayout)?

    /// `layout(for:)` with the sentence the voice is reading set apart and on screen. When
    /// the voice stops, the same reply keeps the window it had instead of jumping back to
    /// its first line; a reply nobody read aloud shows from its first line.
    func layout(
        for sourceText: String,
        contentIdentity: String? = nil,
        textSize: PickyCursorBubbleTextSize = .standard,
        reading: PickyResponseReadingPosition?
    ) -> PickyCursorResponseBubbleLayout? {
        guard let base = layout(for: sourceText, contentIdentity: contentIdentity, textSize: textSize) else { return nil }
        if let followed, followed.sourceText == base.sourceText, followed.textSize == base.textSize {
            if followed.reading == reading { return followed.layout }
            if reading == nil {
                let layout = base.showing(fromLine: followed.layout.firstVisibleLine)
                self.followed = (nil, base.sourceText, base.textSize, layout)
                return layout
            }
        }
        guard let reading else { return base }
        let layout = base.emphasizing(reading)
        followed = (reading, base.sourceText, base.textSize, layout)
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
        followed = nil
        guard cachedLayout != nil else { return }
        cachedLayout = nil
        cachedContentIdentity = nil
    }
}

/// The reply beside the pointer: who is speaking, then the reply, on the surface Quick Input uses.
struct PickyCursorResponseBubbleView: View {
    let layout: PickyCursorResponseBubbleLayout
    /// The main agent's name as the user set it.
    var agentName: String = PickyMainAgentNamePolicy.defaultName
    /// The reply is being read aloud.
    var isReadAloud = false
    var palette: PickyCursorResponseBubblePalette = .cursor

    var body: some View {
        let metrics = layout.metrics
        VStack(alignment: .leading, spacing: metrics.headerSpacing) {
            header
            VStack(alignment: .leading, spacing: metrics.lineSpacing + metrics.paragraphSpacing) {
                ForEach(Array(layout.paragraphs.enumerated()), id: \.offset) { _, paragraph in
                    Text(paragraph)
                        .lineSpacing(metrics.lineSpacing)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .font(.system(size: metrics.fontSize, weight: .medium)) // design-token-exception: user-chosen reply text size step drives the bubble layout metrics
            .foregroundColor(palette.text)
            .multilineTextAlignment(.leading)
            .frame(width: layout.textWidth, alignment: .leading)
            .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, metrics.horizontalPadding)
        .padding(.vertical, metrics.verticalPadding)
        .pickyFloatingChromeSurface(
            RoundedRectangle(cornerRadius: PickyCursorResponseBubbleLayout.Metrics.cornerRadius, style: .continuous),
            fill: palette.fill,
            border: palette.border
        )
    }

    private var header: some View {
        let metrics = layout.metrics
        return HStack(spacing: DS.Spacing.space1) {
            PickyThemeGlyph(slot: .cursorNormal, tint: palette.mark)
                .frame(width: metrics.headerFontSize, height: metrics.headerFontSize)
            Text(verbatim: agentName)
                .foregroundStyle(palette.name)
                .lineLimit(1)
            // Always laid out: a reply of a few letters would otherwise change width when the voice starts and stops.
            Image(systemName: "speaker.wave.2.fill")
                .foregroundStyle(palette.speaker)
                .opacity(isReadAloud ? 1 : 0)
        }
        .font(.system(size: metrics.headerFontSize, weight: .semibold)) // design-token-exception: follows the user-chosen reply text size, two points under it
        .accessibilityHidden(true)
    }
}

/// The colors the reply card is drawn with. Beside the pointer it is the floating chrome surface. The preview in the
/// Hub's settings draws the same card with the Hub's colors: the Hub window draws `hub.*` colors only, so a theme
/// that restyles the dock leaves it alone. The reading highlight is not part of it; the preview never reads aloud.
struct PickyCursorResponseBubblePalette {
    let fill: Color
    let border: Color
    let text: Color
    let name: Color
    let mark: Color
    let speaker: Color

    static var cursor: Self {
        Self(
            fill: DS.Colors.surface1,
            border: DS.Colors.borderSubtle.opacity(PickyFloatingChromeSurface.borderOpacity),
            text: DS.Colors.textPrimary, name: DS.Colors.textSecondary, mark: DS.Colors.accentText, speaker: DS.Colors.textTertiary
        )
    }

    static var hub: Self {
        Self(
            fill: PickyHubTheme.Colors.canvas,
            border: PickyHubTheme.Colors.border.opacity(PickyFloatingChromeSurface.borderOpacity),
            text: PickyHubTheme.Colors.textPrimary, name: PickyHubTheme.Colors.textSecondary,
            mark: PickyHubTheme.Colors.action, speaker: PickyHubTheme.Colors.textTertiary
        )
    }
}
