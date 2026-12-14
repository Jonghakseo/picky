//
//  PickyMarkdownInlineTextView.swift
//  Picky
//
//  One-NSTextView wrapper that renders a contiguous run of inline markdown
//  blocks (heading/paragraph/bullet) as a single selectable text container.
//
//  Replaces the previous per-block SwiftUI `Text` + `.textSelection(.enabled)`
//  pattern, which on macOS 26.x trapped the main thread inside a single
//  mouseDown for several seconds — NSTextSelectionNavigation iterated every
//  selectable backing in the card while holding objc_sync locks (see
//  `Picky/Watchdog/PickyMainThreadWatchdog.swift:60-66`). Folding inline
//  blocks into one NSTextLayoutManager makes hit-test O(1) in the card and,
//  as a side-effect, lets selection sweep across heading/paragraph/bullet
//  without stopping at SwiftUI sibling boundaries.
//
//  Code blocks and tables stay outside this wrapper — they need a horizontal
//  ScrollView and custom column widths that NSTextView can't express
//  cheaply, and the per-block selection island they form today already
//  matches user expectation.
//

import AppKit
import SwiftUI

struct PickyMarkdownInlineTextView: NSViewRepresentable {
    /// Subset of `PickyReportMarkdownRenderer.Block` that this wrapper accepts.
    /// Code/table blocks go through their existing SwiftUI render paths.
    enum InlineBlock: Equatable {
        case heading(level: Int, text: String)
        case paragraph(String)
        case bullet(String)
    }

    /// Whose text colors a run of markdown is drawn with. The user's own messages have colors of their
    /// own (`DS.Colors.UserBubble`), so a theme can give the user's bubble a dark fill with light text
    /// while the agent's replies keep the general text colors.
    enum Voice: String, Sendable {
        case standard, user

        var text: NSColor { NSColor(self == .user ? DS.Colors.UserBubble.text : DS.Colors.textBody) }
        var strong: NSColor { NSColor(self == .user ? DS.Colors.UserBubble.textStrong : DS.Colors.textPrimary) }
        /// Bullet marks. The user's bubble draws them in its text color.
        var quiet: NSColor { NSColor(self == .user ? DS.Colors.UserBubble.text : DS.Colors.textSecondary) }
        var link: NSColor { NSColor(self == .user ? DS.Colors.UserBubble.link : DS.Colors.link) }
        var code: NSColor { NSColor(self == .user ? DS.Colors.UserBubble.code : DS.Colors.codeText) }
    }

    let blocks: [InlineBlock]
    /// When false, the text container hugs its widest line instead of
    /// stretching to the SwiftUI-allotted width. Used by the user bubble,
    /// which sizes the bubble to its own content.
    var fillsAvailableWidth: Bool = true
    /// Hug-fit cap when `fillsAvailableWidth` is false. The wrapper would
    /// otherwise inherit the SwiftUI parent's full width proposal as its
    /// hug-fit ceiling, and the user bubble's `.frame(maxWidth: cardWidth
    /// * 0.85)` would stretch the bubble to that whole 85% column even for
    /// short messages (see screenshot 2026-05-21 12:16:57). Pass the
    /// allowed bubble interior width here so wrapping and the reported
    /// ideal width both respect it.
    var hugContentMaxWidth: CGFloat?
    /// Appended to the NSTextView's right-click menu as "Open as Report"
    /// when non-nil. Mirrors the SwiftUI `.contextMenu` action the bubble
    /// view used to attach — that modifier no longer covers the text region
    /// once an NSTextView claims the click.
    var onOpenAsReport: (() -> Void)?
    var onCopyText: (() -> Void)?
    var onEditText: (() -> Void)?
    /// Reply to the message: nil quotes all of it, a string quotes the selected part.
    var onReply: ((String?) -> Void)?

    /// Global app font scale. Both declared so SwiftUI re-invokes
    /// `updateNSView` on ⌘+ / ⌘- and threaded into the cache key /
    /// attributed-string builder so the rebuilt NSTextView storage actually
    /// reflects the new scale.
    @Environment(\.pickyAppFontScale) private var appFontScale
    @Environment(\.pickyMarkdownLinkContext) private var linkContext

    /// Per-pair vertical rhythm. See `PickyMarkdownBlockSpacing` for why a
    /// single constant does not work. Values are multiplied by the live app
    /// font scale at build time so gaps grow together with the body text.
    static let spacingMetrics = PickyMarkdownBlockSpacing.bubble

    /// Gap between the inline text run and an adjacent table/code block view,
    /// applied by `PickyBubbleMarkdownContentView` rather than by a paragraph
    /// style. Exposed so both sides of that boundary agree.
    static let embeddedBlockSpacing: CGFloat = PickyMarkdownBlockSpacing.bubble.embedded

    static func spacingKind(for block: InlineBlock) -> PickyMarkdownBlockSpacing.Kind {
        switch block {
        case .heading: .heading
        case .paragraph: .paragraph
        case .bullet: .bullet
        }
    }

    /// Bullet body-column indent (matches the previous SwiftUI HStack with
    /// a 6pt spacer + the "•" glyph's natural width at body size). Scaled
    /// alongside the block spacing so larger bullet glyphs don't crash into
    /// the body text.
    fileprivate static let bulletLeaderIndent: CGFloat = 14

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeNSView(context: Context) -> SelfSizingMarkdownTextView {
        let view = SelfSizingMarkdownTextView()
        view.delegate = context.coordinator
        return view
    }

    func updateNSView(_ view: SelfSizingMarkdownTextView, context: Context) {
        context.coordinator.linkContext = linkContext
        let key = Self.cacheKey(blocks, scale: appFontScale)
        if context.coordinator.lastCacheKey != key {
            let attributed = Self.buildAttributedString(from: blocks, scale: appFontScale)
            view.textStorage?.setAttributedString(attributed)
            context.coordinator.lastCacheKey = key
            view.invalidateIntrinsicContentSize()
        }
        view.fillsAvailableWidth = fillsAvailableWidth
        view.hugContentMaxWidth = hugContentMaxWidth
        view.onOpenAsReport = onOpenAsReport
        view.onCopyText = onCopyText
        view.onEditText = onEditText
        view.onReply = onReply
    }

    /// Reports the layout-measured size for the SwiftUI parent's width
    /// proposal. We can't rely on `intrinsicContentSize` alone because
    /// SwiftUI's `.frame(maxWidth: X)` is a max bound on the *child's*
    /// ideal width — NSView reporting an ideal width wider than X still
    /// renders at the wider value, which is how the user bubble started
    /// spilling out of the card after the migration.
    ///
    /// By measuring inside the proposed width we let the conversation bubble
    /// layout cap actually clamp hug-fit content, while
    /// `fillsAvailableWidth = true` keeps the agent bubble stretching to the
    /// full available column.
    func sizeThatFits(
        _ proposal: ProposedViewSize,
        nsView: SelfSizingMarkdownTextView,
        context: Context
    ) -> CGSize? {
        let proposedWidth = proposal.width ?? .greatestFiniteMagnitude
        let proposedFinite = proposedWidth.isFinite ? proposedWidth : .greatestFiniteMagnitude

        if fillsAvailableWidth {
            // Stretch to the SwiftUI-allotted column (agent bubble case).
            let measured = nsView.measureUsedSize(forWidth: proposedFinite)
            return CGSize(width: proposedFinite, height: ceil(measured.height))
        }

        // Hug content. The cap is the explicit `hugContentMaxWidth` when
        // the caller passed one (user bubble path: bubble interior width);
        // otherwise fall back to whatever SwiftUI proposed. Layout once at
        // the cap so the measured width reflects post-wrap reality, then
        // report that width as the wrapper's ideal so the parent
        // `.frame(maxWidth:)` does not stretch the bubble background.
        let cap: CGFloat
        if let hugCap = hugContentMaxWidth, hugCap.isFinite, hugCap > 0 {
            cap = min(hugCap, proposedFinite)
        } else {
            cap = proposedFinite
        }
        let measured = nsView.measureUsedSize(forWidth: cap)
        let width = min(ceil(measured.width), cap)
        return CGSize(width: width, height: ceil(measured.height))
    }

    final class Coordinator: PickyMarkdownLinkTextViewDelegate {
        var lastCacheKey: String?
    }
}

// MARK: - NSAttributedString builder

extension PickyMarkdownInlineTextView {
    /// Public so unit tests can assert the produced string layout. The scale
    /// argument is forwarded into the rendered attributed string so a
    /// ⌘+ / ⌘- triggered rebuild produces fonts at the new size; if scale
    /// is omitted (call sites that predate the global app font scale, or
    /// previews), the live `PickyAppFontScaleStore.staticCGScale` is used.
    static func buildAttributedString(
        from blocks: [InlineBlock],
        scale: CGFloat? = nil,
        voice: Voice = .standard
    ) -> NSAttributedString {
        let effectiveScale = scale ?? PickyAppFontScaleStore.staticCGScale
        let key = cacheKey(blocks, scale: effectiveScale, voice: voice) as NSString
        if let cached = attributedCache.object(forKey: key) {
            return cached
        }
        // computeAttributedString reads `PickyHUDTypography.Size.*` which is
        // already derived from the live `PickyAppFontScaleStore.staticScale`,
        // so we don't need to thread the scale argument through; the
        // attributed string it returns is already sized at `effectiveScale`.
        let built = computeAttributedString(from: blocks, voice: voice)
        attributedCache.setObject(built, forKey: key, cost: built.length)
        return built
    }

    /// Joined per-block representation plus the live font scale. The scale
    /// component is critical — without it the NSCache would return a stale
    /// pre-scale attributed string when the user hits ⌘+ / ⌘- and the
    /// `updateNSView` rebuild would silently skip the new size.
    fileprivate static func cacheKey(_ blocks: [InlineBlock], scale: CGFloat, voice: Voice = .standard) -> String {
        let body = blocks.map { block in
            switch block {
            case .heading(let level, let text): return "h\(level)\u{1F}\(text)"
            case .paragraph(let text): return "p\u{1F}\(text)"
            case .bullet(let text): return "b\u{1F}\(text)"
            }
        }.joined(separator: "\n")
        return "\(body)\u{1E}s\(scale)\u{1E}\(voice.rawValue)"
    }

    private static func computeAttributedString(from blocks: [InlineBlock], voice: Voice) -> NSAttributedString {
        let renderer = PickyReportMarkdownRenderer()
        let textPrimary = voice.strong
        let textBody = voice.text
        let textSecondary = voice.quiet
        let linkColor = voice.link
        let codeColor = voice.code
        let bodyFont = NSFont.systemFont(ofSize: PickyHUDTypography.Size.body, weight: .regular)
        let bulletLeaderFont = NSFont.systemFont(ofSize: PickyHUDTypography.Size.body, weight: .semibold)
        // Scale paragraph gaps with the live app font scale so the bubble's
        // vertical rhythm stays in proportion when the user pumps the body
        // size up. NSTextView's per-line leading already scales via the
        // font's natural metrics; paragraph-level spacing has to be applied
        // explicitly here.
        let scale = PickyAppFontScaleStore.staticCGScale
        let scaledBulletLeader = bulletLeaderIndent * scale

        let result = NSMutableAttributedString()
        var previousKind: PickyMarkdownBlockSpacing.Kind?
        for (index, block) in blocks.enumerated() {
            let kind = spacingKind(for: block)
            // Gaps live on the *following* block as `paragraphSpacingBefore`
            // rather than as trailing `paragraphSpacing`, because a heading
            // needs a large gap above and a small one below. Encoding both
            // from the leading edge keeps that asymmetry in one place.
            let spacingBefore = PickyMarkdownBlockSpacing.gap(
                from: previousKind,
                to: kind,
                metrics: spacingMetrics
            ) * scale
            let piece: NSAttributedString
            switch block {
            case .heading(let level, let text):
                piece = renderHeading(
                    text: text,
                    level: level,
                    renderer: renderer,
                    textColor: textPrimary,
                    emphasisColor: textPrimary,
                    linkColor: linkColor,
                    codeColor: codeColor,
                    spacingBefore: spacingBefore
                )
            case .paragraph(let text):
                piece = renderParagraph(
                    text: text,
                    renderer: renderer,
                    baseFont: bodyFont,
                    textColor: textBody,
                    emphasisColor: textPrimary,
                    linkColor: linkColor,
                    codeColor: codeColor,
                    spacingBefore: spacingBefore
                )
            case .bullet(let text):
                piece = renderBullet(
                    text: text,
                    renderer: renderer,
                    leaderFont: bulletLeaderFont,
                    leaderColor: textSecondary,
                    bodyFont: bodyFont,
                    textColor: textBody,
                    emphasisColor: textPrimary,
                    linkColor: linkColor,
                    codeColor: codeColor,
                    leaderIndent: scaledBulletLeader,
                    spacingBefore: spacingBefore
                )
            }
            if index > 0, result.length > 0 {
                // Single newline between blocks; the visual gap comes from the
                // next block's paragraphSpacingBefore. The separator has to
                // carry the *previous* paragraph's style because a newline
                // terminates the paragraph it trails, and an unattributed one
                // would drop that paragraph's indent/line-height. Inline-only
                // decorations are stripped so the break is not swallowed into
                // a trailing link or code run.
                var trailing = result.attributes(at: result.length - 1, effectiveRange: nil)
                trailing[.link] = nil
                trailing[.backgroundColor] = nil
                trailing[.strikethroughStyle] = nil
                result.append(NSAttributedString(string: "\n", attributes: trailing))
            }
            result.append(piece)
            previousKind = kind
        }
        return result
    }

    private static func renderHeading(
        text: String,
        level: Int,
        renderer: PickyReportMarkdownRenderer,
        textColor: NSColor,
        emphasisColor: NSColor,
        linkColor: NSColor,
        codeColor: NSColor,
        spacingBefore: CGFloat
    ) -> NSAttributedString {
        let size: CGFloat
        switch level {
        case 1: size = PickyHUDTypography.Size.heading1
        case 2: size = PickyHUDTypography.Size.heading2
        default: size = PickyHUDTypography.Size.heading3
        }
        let baseFont = NSFont.systemFont(ofSize: size, weight: .semibold)
        let attr = renderInline(
            text,
            baseFont: baseFont,
            baseColor: textColor,
            emphasisColor: emphasisColor,
            linkColor: linkColor,
                    codeColor: codeColor
        )
        applyParagraphStyle(to: attr, headIndent: 0, spacingBefore: spacingBefore)
        return attr
    }

    private static func renderParagraph(
        text: String,
        renderer: PickyReportMarkdownRenderer,
        baseFont: NSFont,
        textColor: NSColor,
        emphasisColor: NSColor,
        linkColor: NSColor,
        codeColor: NSColor,
        spacingBefore: CGFloat
    ) -> NSAttributedString {
        let attr = renderInline(
            text,
            baseFont: baseFont,
            baseColor: textColor,
            emphasisColor: emphasisColor,
            linkColor: linkColor,
                    codeColor: codeColor
        )
        applyParagraphStyle(to: attr, headIndent: 0, spacingBefore: spacingBefore)
        return attr
    }

    private static func renderBullet(
        text: String,
        renderer: PickyReportMarkdownRenderer,
        leaderFont: NSFont,
        leaderColor: NSColor,
        bodyFont: NSFont,
        textColor: NSColor,
        emphasisColor: NSColor,
        linkColor: NSColor,
        codeColor: NSColor,
        leaderIndent: CGFloat,
        spacingBefore: CGFloat
    ) -> NSAttributedString {
        let leader = NSMutableAttributedString(
            string: "•\t",
            attributes: [
                .font: leaderFont,
                .foregroundColor: leaderColor
            ]
        )
        let body = renderInline(
            text,
            baseFont: bodyFont,
            baseColor: textColor,
            emphasisColor: emphasisColor,
            linkColor: linkColor,
                    codeColor: codeColor
        )
        leader.append(body)

        let style = NSMutableParagraphStyle()
        style.paragraphSpacingBefore = spacingBefore
        style.firstLineHeadIndent = 0
        style.headIndent = leaderIndent
        style.tabStops = [NSTextTab(textAlignment: .left, location: leaderIndent)]
        style.defaultTabInterval = leaderIndent
        style.lineHeightMultiple = bubbleLineHeightMultiple
        style.lineBreakStrategy = bubbleLineBreakStrategy
        leader.addAttribute(.paragraphStyle, value: style, range: NSRange(location: 0, length: leader.length))
        return leader
    }

    // MARK: - Helpers

    /// Parses `text` as inline-only markdown and walks the resulting
    /// `AttributedString.runs` once, projecting each run's typed attributes
    /// (`inlinePresentationIntent`, `link`) into concrete NSFont + NSColor
    /// values on top of `baseFont`/`baseColor`.
    ///
    /// We can't reuse `PickyReportMarkdownRenderer.inlineAttributedString` +
    /// `NSAttributedString(attributed:)` here because that conversion path
    /// keeps inline emphasis as the typed `inlinePresentationIntent`
    /// attribute rather than flattening it to `.font` runs, so a downstream
    /// `enumerateAttribute(.font, ...)` pass sees a single run and the bold
    /// inside `**bold**` would be lost. Reading the AttributedString runs
    /// directly is the only stable way to project intents into NSFont
    /// traits.
    private static func renderInline(
        _ text: String,
        baseFont: NSFont,
        baseColor: NSColor,
        emphasisColor: NSColor,
        linkColor: NSColor,
        codeColor: NSColor
    ) -> NSMutableAttributedString {
        let text = PickyMarkdownLineBreakTag.normalizedInline(text)
        let attributed: AttributedString
        let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        if let parsed = PickyInlineMarkdownSource.parsed(text, options: options) {
            attributed = parsed
        } else {
            attributed = AttributedString(text)
        }

        let result = NSMutableAttributedString()
        for run in attributed.runs {
            let substring = PickyInlineMarkdownSource.removingJoiners(String(attributed[run.range].characters))
            guard !substring.isEmpty else { continue }

            var traits = baseFont.fontDescriptor.symbolicTraits
            if let intent = run.inlinePresentationIntent {
                if intent.contains(.stronglyEmphasized) { traits.insert(.bold) }
                if intent.contains(.emphasized) { traits.insert(.italic) }
            }
            let descriptor = baseFont.fontDescriptor.withSymbolicTraits(traits)
            let font = NSFont(descriptor: descriptor, size: baseFont.pointSize) ?? baseFont

            let isEmphasized = run.inlinePresentationIntent?.contains(.stronglyEmphasized) == true
            var attrs: [NSAttributedString.Key: Any] = [
                .font: font,
                .foregroundColor: run.link != nil
                    ? linkColor
                    : (isEmphasized ? emphasisColor : baseColor)
            ]
            // Inline `code` spans were parsed all along — the run walk simply
            // never read the intent, so they rendered as ordinary prose and
            // lost their value as scan anchors. Monospace plus the code tint
            // separates identifiers from the sentence around them.
            //
            // Note: `.backgroundColor` paints the full line fragment, so a
            // rounded chip is not reachable through attributes alone; that
            // would need custom background drawing. The tint carries the
            // signal on its own, so we stop short of a band here.
            if run.inlinePresentationIntent?.contains(.code) == true, run.link == nil {
                attrs[.font] = NSFont.monospacedSystemFont(
                    ofSize: PickyHUDTypography.Size.supporting,
                    weight: isEmphasized ? .semibold : .regular
                )
                attrs[.foregroundColor] = codeColor
            }
            if run.inlinePresentationIntent?.contains(.strikethrough) == true {
                attrs[.strikethroughStyle] = NSUnderlineStyle.single.rawValue
            }
            if let link = run.link {
                attrs[.link] = systemOpenableLink(link)
            }
            result.append(NSAttributedString(string: substring, attributes: attrs))
        }
        return result
    }

    /// Both HUD renderers hand these links to AppKit. Markdown parses absolute
    /// filesystem paths as scheme-less URLs, which LaunchServices cannot open.
    private static func systemOpenableLink(_ url: URL) -> URL {
        guard url.baseURL == nil,
              var components = URLComponents(url: url, resolvingAgainstBaseURL: false),
              components.scheme == nil,
              components.host == nil,
              components.path.hasPrefix("/") else { return url }
        // Preserve percent encoding, query and fragment. Relative paths and
        // network references need context we do not have, so leave them alone.
        components.scheme = "file"
        components.host = ""
        return components.url ?? url
    }

    private static func applyParagraphStyle(
        to attr: NSMutableAttributedString,
        headIndent: CGFloat,
        spacingBefore: CGFloat
    ) {
        let style = NSMutableParagraphStyle()
        style.paragraphSpacingBefore = spacingBefore
        style.firstLineHeadIndent = headIndent
        style.headIndent = headIndent
        style.lineHeightMultiple = bubbleLineHeightMultiple
        style.lineBreakStrategy = bubbleLineBreakStrategy
        attr.addAttribute(.paragraphStyle, value: style, range: NSRange(location: 0, length: attr.length))
    }

    /// Scales the natural NSLayoutManager line height for every bubble block.
    /// Hangul fills more of the em than Latin lowercase, so it needs extra
    /// leading to keep wrapped lines distinct. The 1.30x multiplier leaves
    /// more room between lines without changing font sizes or block gaps.
    /// The cursor reply bubble reads with the same rhythm (see
    /// `PickyCursorResponseBubbleLayout.Metrics`).
    static let bubbleLineHeightMultiple: CGFloat = PickyMarkdownRhythm.lineHeightMultiple

    /// Break Hangul at spaces, the way Korean is read, instead of between any
    /// two syllables ("한곳에/서"). `boundingRect` honors this strategy, so the
    /// measured height still matches what the text view draws.
    static let bubbleLineBreakStrategy: NSParagraphStyle.LineBreakStrategy = [.standard, .hangulWordPriority]

    private static let attributedCache: NSCache<NSString, NSAttributedString> = {
        let cache = NSCache<NSString, NSAttributedString>()
        cache.countLimit = 512
        cache.totalCostLimit = 1 * 1024 * 1024
        return cache
    }()
}

// MARK: - Self-sizing NSTextView

/// NSTextView subclass that reports its layout-driven height to SwiftUI via
/// `intrinsicContentSize`. Width comes from the SwiftUI layout (the SwiftUI
/// `.frame(maxWidth: .infinity)` on the wrapper); the text view keeps its
/// container width in sync with `frame.width` so wrapping recalculates when
/// the parent card resizes.
final class SelfSizingMarkdownTextView: NSTextView {
    var fillsAvailableWidth: Bool = true {
        didSet {
            guard fillsAvailableWidth != oldValue else { return }
            updateHorizontalSizingPriority()
            invalidateIntrinsicContentSize()
        }
    }

    var hugContentMaxWidth: CGFloat? {
        didSet {
            guard hugContentMaxWidth != oldValue else { return }
            invalidateIntrinsicContentSize()
        }
    }

    var onOpenAsReport: (() -> Void)?
    var onCopyText: (() -> Void)?
    var onEditText: (() -> Void)?
    var onReply: ((String?) -> Void)?

    init() {
        let storage = NSTextStorage()
        let layoutManager = NSLayoutManager()
        let container = NSTextContainer(size: NSSize(width: 0, height: CGFloat.greatestFiniteMagnitude))
        container.lineFragmentPadding = 0
        container.widthTracksTextView = true
        container.heightTracksTextView = false
        layoutManager.addTextContainer(container)
        storage.addLayoutManager(layoutManager)

        super.init(frame: .zero, textContainer: container)

        isEditable = false
        isSelectable = true
        drawsBackground = false
        textContainerInset = .zero
        isVerticallyResizable = false
        isHorizontallyResizable = false
        autoresizingMask = []
        usesFontPanel = false
        usesRuler = false
        usesFindBar = false
        allowsUndo = false
        smartInsertDeleteEnabled = false
        updateHorizontalSizingPriority()
        // A link keeps the color its run was given. NSTextView lays `linkTextAttributes` over every
        // link as temporary attributes, and its own set starts with the system's link color, which
        // hid the run's color and no theme could change. This set adds the underline and the cursor only.
        linkTextAttributes = [.underlineStyle: NSUnderlineStyle.single.rawValue, .cursor: NSCursor.pointingHand]
        // Links come from the attributed string; don't let NSTextView add
        // ad-hoc data detectors which would conflict with our deep-link
        // dispatcher.
        isAutomaticLinkDetectionEnabled = false
        isAutomaticDataDetectionEnabled = false
        isAutomaticSpellingCorrectionEnabled = false
        isAutomaticQuoteSubstitutionEnabled = false
        isAutomaticDashSubstitutionEnabled = false
        isAutomaticTextReplacementEnabled = false
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not supported")
    }

    override var intrinsicContentSize: NSSize {
        // Fallback for hosts that don't call `sizeThatFits` (older AppKit
        // entry points / test environments). The representable's
        // `sizeThatFits` is the canonical sizing path; this keeps both
        // height and hug-mode width honest when SwiftUI falls back to
        // AppKit intrinsic sizing.
        guard let layoutManager, let textContainer else {
            return super.intrinsicContentSize
        }

        if !fillsAvailableWidth, let cap = intrinsicHugWidthCap {
            let measured = measureUsedSize(forWidth: cap)
            return NSSize(width: min(ceil(measured.width), cap), height: ceil(measured.height))
        }

        layoutManager.ensureLayout(for: textContainer)
        let used = layoutManager.usedRect(for: textContainer)
        return NSSize(width: NSView.noIntrinsicMetric, height: ceil(used.height))
    }

    override func setFrameSize(_ newSize: NSSize) {
        let widthChanged = newSize.width != frame.size.width
        super.setFrameSize(newSize)
        if widthChanged, let textContainer {
            textContainer.size = NSSize(width: newSize.width, height: CGFloat.greatestFiniteMagnitude)
            layoutManager?.ensureLayout(for: textContainer)
            invalidateIntrinsicContentSize()
        }
    }

    private var intrinsicHugWidthCap: CGFloat? {
        if let hugContentMaxWidth, hugContentMaxWidth.isFinite, hugContentMaxWidth > 0 {
            return hugContentMaxWidth
        }
        if frame.width.isFinite, frame.width > 0 {
            return frame.width
        }
        return nil
    }

    private func updateHorizontalSizingPriority() {
        let priority: NSLayoutConstraint.Priority = fillsAvailableWidth ? .defaultLow : .required
        setContentHuggingPriority(priority, for: .horizontal)
        setContentCompressionResistancePriority(priority, for: .horizontal)
    }

    /// Layout the text at `width` and return the layout manager's used
    /// rect. Restores the previous container width afterwards so the next
    /// `setFrameSize` / `intrinsicContentSize` pass stays consistent with
    /// whatever SwiftUI ultimately chooses.
    func measureUsedSize(forWidth width: CGFloat) -> NSSize {
        guard let layoutManager, let textContainer else { return .zero }
        let previousWidth = textContainer.size.width
        textContainer.size = NSSize(width: width, height: .greatestFiniteMagnitude)
        layoutManager.ensureLayout(for: textContainer)
        let used = layoutManager.usedRect(for: textContainer).size
        if previousWidth != width {
            textContainer.size = NSSize(width: previousWidth, height: .greatestFiniteMagnitude)
            layoutManager.ensureLayout(for: textContainer)
        }
        return used
    }

    /// Measures a code block's natural text size without imposing a wrapping
    /// width. Its enclosing NSScrollView uses this document width for
    /// horizontal overflow while the bubble itself remains width-capped.
    func measureUnwrappedSize() -> NSSize {
        guard let layoutManager, let textContainer else { return .zero }
        let previousSize = textContainer.size
        let previousWidthTracking = textContainer.widthTracksTextView
        textContainer.widthTracksTextView = false
        textContainer.size = NSSize(
            width: CGFloat.greatestFiniteMagnitude,
            height: CGFloat.greatestFiniteMagnitude
        )
        layoutManager.ensureLayout(for: textContainer)
        let used = layoutManager.usedRect(for: textContainer).size
        textContainer.size = previousSize
        textContainer.widthTracksTextView = previousWidthTracking
        layoutManager.ensureLayout(for: textContainer)
        return used
    }

    /// Adds Picky-specific actions (today: "Open as Report") to the native
    /// NSTextView right-click menu so users keep Copy / Look Up / Translate
    /// / Speech / Services while gaining the report shortcut that used to
    /// live in the SwiftUI `.contextMenu`.
    override func menu(for event: NSEvent) -> NSMenu? {
        let menu = super.menu(for: event) ?? NSMenu()
        if onCopyText != nil || onEditText != nil || onOpenAsReport != nil || onReply != nil {
            menu.addItem(.separator())
        }
        if onReply != nil {
            let item = NSMenuItem(title: L10n.t("hud.message.reply"), action: #selector(replyClicked), keyEquivalent: "")
            item.target = self
            menu.addItem(item)
            if selectedReplyText != nil {
                let selection = NSMenuItem(title: L10n.t("hud.message.replyToSelection"), action: #selector(replyToSelectionClicked), keyEquivalent: "")
                selection.target = self
                menu.addItem(selection)
            }
        }
        if onCopyText != nil {
            let item = NSMenuItem(title: L10n.t("hud.extensionMessage.copy"), action: #selector(copyTextClicked), keyEquivalent: "")
            item.target = self
            menu.addItem(item)
        }
        if onEditText != nil {
            let item = NSMenuItem(title: L10n.t("hud.message.editInComposer"), action: #selector(editTextClicked), keyEquivalent: "")
            item.target = self
            menu.addItem(item)
        }
        if onOpenAsReport != nil {
            let item = NSMenuItem(
                title: L10n.t("hud.extensionMessage.openAsReport"),
                action: #selector(openAsReportClicked),
                keyEquivalent: ""
            )
            item.target = self
            menu.addItem(item)
        }
        return menu
    }

    @objc private func copyTextClicked() {
        onCopyText?()
    }

    @objc private func editTextClicked() {
        onEditText?()
    }

    /// The selected words, or nil when nothing but whitespace is selected.
    private var selectedReplyText: String? {
        let range = selectedRange()
        guard range.length > 0, let storage = textStorage, NSMaxRange(range) <= storage.length else { return nil }
        let text = storage.attributedSubstring(from: range).string
        return text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : text
    }

    @objc private func replyClicked() {
        onReply?(nil)
    }

    @objc private func replyToSelectionClicked() {
        guard let text = selectedReplyText else { return }
        onReply?(text)
    }

    @objc private func openAsReportClicked() {
        onOpenAsReport?()
    }

    override var focusRingType: NSFocusRingType {
        get { .none }
        set { _ = newValue }
    }
}
