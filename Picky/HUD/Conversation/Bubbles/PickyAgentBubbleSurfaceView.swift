//
//  PickyAgentBubbleSurfaceView.swift
//  Picky
//
//  AppKit-owned assistant bubble surface. SwiftUI may allocate the full
//  leading bubble slot, but this view measures markdown internally and draws
//  only the leading rounded rect that the content actually needs.
//

import AppKit
import Combine
import SwiftUI

struct PickyAgentBubbleSurfaceView: NSViewRepresentable {
    let markdown: String
    let maxBubbleWidth: CGFloat
    /// `0` disables per-code-block preview truncation. The latest agent
    /// response uses that so the HUD shows the whole LLM reply inline.
    let codeBlockMaxLines: Int
    let showsShortcutBadge: Bool
    let onOpenAsReport: (() -> Void)?
    let onCopyText: (() -> Void)?
    var timestamp: PickyBubbleTimestamp? = nil
    /// Where the report opens, which picks the open button's icon.
    var reportPanelSide: PickyReportSidePanelSide? = nil
    var reportDocumentID: String? = nil
    /// Mermaid sources the user switched to source text, owned by the bubble.
    var revealedDiagramSources: Set<String> = []
    var onToggleDiagramSource: ((String) -> Void)? = nil
    /// Quotes the reply in the composer: nil for all of it, a string for the selected part.
    var onReply: ((String?) -> Void)? = nil
    /// Declared so SwiftUI knows this representable depends on the global app
    /// font scale. Without this, when only the env value changes (no other
    /// input changes), SwiftUI short-circuits and never calls `updateNSView`,
    /// leaving the bubble at its old scale. The value itself is unused inside
    /// the body — the rebuild happens inside `PickyBubbleMarkdownContentView`
    /// via its own `cachedFontScale` gate.
    @Environment(\.pickyAppFontScale) private var appFontScale
    @Environment(\.pickyMarkdownLinkContext) private var linkContext

    func makeNSView(context: Context) -> PickyAgentBubbleSurfaceNSView {
        PickyPerf.event("agent_bubble_make_nsview")
        return PickyAgentBubbleSurfaceNSView()
    }

    func updateNSView(_ view: PickyAgentBubbleSurfaceNSView, context: Context) {
        PickyPerf.event("agent_bubble_update_nsview")
        _ = appFontScale
        view.linkContext = linkContext
        view.configure(
            markdown: markdown,
            maxBubbleWidth: maxBubbleWidth,
            codeBlockMaxLines: codeBlockMaxLines,
            showsShortcutBadge: showsShortcutBadge,
            onOpenAsReport: onOpenAsReport,
            onCopyText: onCopyText,
            timestamp: timestamp,
            reportPanelSide: reportPanelSide,
            reportDocumentID: reportDocumentID,
            revealedDiagramSources: revealedDiagramSources,
            onToggleDiagramSource: onToggleDiagramSource,
            onReply: onReply
        )
    }

    func sizeThatFits(
        _ proposal: ProposedViewSize,
        nsView: PickyAgentBubbleSurfaceNSView,
        context: Context
    ) -> CGSize? {
        let proposedWidth = proposal.width?.isFinite == true ? proposal.width! : maxBubbleWidth
        let width = min(maxBubbleWidth, proposedWidth)
        return nsView.measuredSize(forRootWidth: width)
    }
}

final class PickyAgentBubbleSurfaceNSView: NSView, PickyThemeRefreshing {
    private enum Metrics {
        static let horizontalPadding: CGFloat = 10
        static let verticalPadding: CGFloat = 8
        static let maxBubbleWidthFallback: CGFloat = 320
        static let bubbleRadii = AgentBubbleRadii(
            topLeft: PickyConversationBubbleLayout.bubbleRadius,
            topRight: PickyConversationBubbleLayout.bubbleRadius,
            bottomRight: PickyConversationBubbleLayout.bubbleRadius,
            bottomLeft: PickyConversationBubbleLayout.bubbleAnchorRadius
        )
        static let badgeWidth: CGFloat = 30
        static let badgeHeight: CGFloat = 17
        static let badgeInset: CGFloat = 6
        static let hoverIconSize: CGFloat = 22
        static let hoverIconInset: CGFloat = 5
        static let hoverIconCornerRadius: CGFloat = 6
    }

    private let markdownView = PickyBubbleMarkdownContentView()
    var linkContext: PickyMarkdownLinkContext {
        get { markdownView.linkContext }
        set { markdownView.linkContext = newValue }
    }
    private let hoverButton = NSButton(title: "", target: nil, action: nil)
    private let timestampAccessory = PickyBubbleTimestampAccessory()

    private var maxBubbleWidth: CGFloat = Metrics.maxBubbleWidthFallback
    private var actionText: String?
    private var showsShortcutBadge = false
    private var onCopyText: (() -> Void)?
    private var onReply: ((String?) -> Void)?
    private var onOpenAsReport: (() -> Void)?
    private var reportSymbolName: String?
    private var reportHelp = ""
    private var reportDocumentID: String?
    /// True while the side panel shows this bubble's message. Observed here in
    /// AppKit so opening the panel restyles one button without re-rendering
    /// any SwiftUI bubble or changing a row's size.
    private var isReportActive = false {
        didSet {
            guard oldValue != isReportActive else { return }
            applyHoverButtonAppearance()
            needsLayout = true
        }
    }
    private var reportPanelCancellable: AnyCancellable?
    private var hoverTracker: PickyHoverTracker!
    private var isPointerInside: Bool { hoverTracker.isHovered }

    private(set) var lastBubbleRect: NSRect = .zero

    override var isFlipped: Bool { true }
    override var isOpaque: Bool { false }

    override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
        hoverTracker = PickyHoverTracker(view: self)
        hoverTracker.onChange = { [weak self] _ in self?.needsLayout = true }
        wantsLayer = true
        layerContentsRedrawPolicy = .onSetNeedsDisplay

        addSubview(markdownView)

        // The hover button is hidden (and so absent from the accessibility
        // tree) until the pointer enters. Expose "open as report" as a custom
        // action on the bubble so VoiceOver and Voice Control can reach it
        // without hovering. `configure` keeps the action list in sync.
        setAccessibilityElement(true)
        setAccessibilityRole(.group)

        hoverButton.isBordered = false
        hoverButton.bezelStyle = .regularSquare
        hoverButton.imagePosition = .imageOnly
        hoverButton.contentTintColor = NSColor(DS.Colors.textSecondary)
        hoverButton.target = self
        hoverButton.action = #selector(openAsReportClicked)
        hoverButton.isHidden = true
        hoverButton.wantsLayer = true
        hoverButton.layer?.cornerRadius = Metrics.hoverIconCornerRadius
        hoverButton.layer?.borderWidth = 0.5
        addSubview(hoverButton)

        timestampAccessory.install(in: self)

        applyHoverButtonAppearance()
        reportPanelCancellable = PickyReportSidePanelState.shared.$presentedDocumentID
            .sink { [weak self] presentedID in
                guard let self else { return }
                self.isReportActive = presentedID != nil && presentedID == self.reportDocumentID
            }
    }

    /// Layer-backed colors and `contentTintColor` are snapshotted as CGColors
    /// or resolved NSColors when assigned outside a drawing pass, so the
    /// dynamic `Color(light:dark:)` tokens flatten to whichever appearance
    /// was current at init time. AppKit calls
    /// `viewDidChangeEffectiveAppearance()` whenever SwiftUI's
    /// `.preferredColorScheme(...)` (driven by `PickyAppearanceStore`) flips,
    /// so we re-resolve the dynamic tokens against the new effective
    /// appearance here. Mirrors `PickyTerminalOverlay`'s appearance refresh.
    override func viewDidChangeEffectiveAppearance() {
        super.viewDidChangeEffectiveAppearance()
        applyHoverButtonAppearance()
    }

    /// The same snapshots go stale when the theme changes under an unchanged appearance.
    func pickyThemeDidChange() {
        applyHoverButtonAppearance()
    }

    private func applyHoverButtonAppearance() {
        effectiveAppearance.performAsCurrentDrawingAppearance {
            if isReportActive {
                hoverButton.contentTintColor = NSColor(DS.Colors.accentText)
                hoverButton.layer?.backgroundColor = NSColor(DS.Colors.accentSubtle).cgColor
                hoverButton.layer?.borderColor = NSColor(DS.Colors.accentText).withAlphaComponent(0.35).cgColor
            } else {
                hoverButton.contentTintColor = NSColor(DS.Colors.textSecondary)
                hoverButton.layer?.backgroundColor = NSColor(DS.Colors.surface1).withAlphaComponent(0.78).cgColor
                hoverButton.layer?.borderColor = NSColor(DS.Colors.borderSubtle).withAlphaComponent(0.55).cgColor
            }
        }
        hoverButton.toolTip = isReportActive ? L10n.t("hud.report.sidePanel.close") : reportHelp
        hoverButton.setAccessibilityValue(isReportActive ? L10n.t("common.selected") : nil)
    }

    /// The open button is showing: on hover, or pinned while its report is in
    /// the side panel. Exposed for layout and tests.
    var isReportButtonVisible: Bool { !hoverButton.isHidden }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not supported")
    }

    func configure(
        markdown: String,
        maxBubbleWidth: CGFloat,
        codeBlockMaxLines: Int,
        showsShortcutBadge: Bool,
        onOpenAsReport: (() -> Void)?,
        onCopyText: (() -> Void)?,
        timestamp: PickyBubbleTimestamp? = nil,
        reportPanelSide: PickyReportSidePanelSide? = nil,
        reportDocumentID: String? = nil,
        revealedDiagramSources: Set<String> = [],
        onToggleDiagramSource: ((String) -> Void)? = nil,
        onReply: ((String?) -> Void)? = nil
    ) {
        timestampAccessory.configure(timestamp)
        let symbolName = PickyReportOpenSymbol.name(for: reportPanelSide)
        let help = L10n.t(PickyReportOpenSymbol.helpKey(for: reportPanelSide))
        if reportSymbolName != symbolName {
            reportSymbolName = symbolName
            let symbolConfig = NSImage.SymbolConfiguration(pointSize: 11, weight: .medium)
            hoverButton.image = NSImage(systemSymbolName: symbolName, accessibilityDescription: help)?
                .withSymbolConfiguration(symbolConfig)
        }
        reportHelp = help
        self.reportDocumentID = reportDocumentID
        let presentedID = PickyReportSidePanelState.shared.presentedDocumentID
        isReportActive = presentedID != nil && presentedID == reportDocumentID
        hoverButton.toolTip = isReportActive ? L10n.t("hud.report.sidePanel.close") : help
        markdownView.configure(
            markdown: markdown,
            codeBlockMaxLines: codeBlockMaxLines,
            onOpenAsReport: onOpenAsReport,
            onCopyText: { [weak self] in self?.copyTextClicked() },
            onEditText: nil,
            onReply: onReply,
            revealedDiagramSources: revealedDiagramSources,
            onToggleDiagramSource: onToggleDiagramSource
        )

        self.maxBubbleWidth = max(0, maxBubbleWidth)
        self.showsShortcutBadge = showsShortcutBadge
        self.actionText = markdown.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : markdown
        self.onCopyText = onCopyText
        self.onReply = onReply
        self.onOpenAsReport = onOpenAsReport

        updateAccessibilityActions()

        needsLayout = true
        needsDisplay = true
        invalidateIntrinsicContentSize()
    }

    private func updateAccessibilityActions() {
        guard onOpenAsReport != nil else {
            setAccessibilityCustomActions([])
            return
        }
        let action = NSAccessibilityCustomAction(name: L10n.t("hud.extensionMessage.openAsReport")) { [weak self] in
            guard let self, self.onOpenAsReport != nil else { return false }
            self.openAsReportClicked()
            return true
        }
        setAccessibilityCustomActions([action])
    }

    override var intrinsicContentSize: NSSize {
        measuredSize(forRootWidth: maxBubbleWidth)
    }

    func measuredSize(forRootWidth rootWidth: CGFloat) -> NSSize {
        let rootWidth = max(0, rootWidth)
        let metrics = bubbleMetrics(rootWidth: rootWidth)
        return NSSize(width: rootWidth, height: ceil(reportButtonTopInset(bubbleHeight: metrics.bubbleHeight) + metrics.bubbleHeight))
    }

    /// The open button sits on the time label beside the bubble. It needs a
    /// time column; bubbles without one keep the button in the top corner.
    private var stacksReportButtonOnTime: Bool {
        onOpenAsReport != nil && timestampAccessory.timestamp != nil
    }

    private func reportButtonTopInset(bubbleHeight: CGFloat) -> CGFloat {
        guard stacksReportButtonOnTime else { return 0 }
        return PickyBubbleReportButtonLayout.topInset(
            bubbleHeight: bubbleHeight,
            timeLabelHeight: timestampAccessory.labelHeight,
            timeLabelBottomInset: PickyBubbleTimestampAccessory.bottomInset
        )
    }

    override func layout() {
        super.layout()
        let metrics = bubbleMetrics(rootWidth: bounds.width)
        let topInset = reportButtonTopInset(bubbleHeight: metrics.bubbleHeight)
        let bubbleRect = NSRect(x: 0, y: topInset, width: metrics.bubbleWidth, height: metrics.bubbleHeight)
        lastBubbleRect = bubbleRect

        let textWidth = max(0, bubbleRect.width - 2 * Metrics.horizontalPadding)
        markdownView.measurementWidth = metrics.measurementWidth
        markdownView.frame = NSRect(
            x: bubbleRect.minX + Metrics.horizontalPadding,
            y: bubbleRect.minY + Metrics.verticalPadding,
            width: textWidth,
            height: ceil(metrics.textHeight)
        )

        timestampAccessory.layout(beside: bubbleRect, side: .agent, isPointerInside: isPointerInside)
        if stacksReportButtonOnTime, let timeFrame = timestampAccessory.labelFrame {
            hoverButton.frame = PickyBubbleReportButtonLayout.frame(timeLabelFrame: timeFrame)
        } else {
            hoverButton.frame = NSRect(
                x: bubbleRect.maxX - Metrics.hoverIconSize - Metrics.hoverIconInset,
                y: bubbleRect.minY + Metrics.hoverIconInset,
                width: Metrics.hoverIconSize,
                height: Metrics.hoverIconSize
            )
        }
        hoverButton.isHidden = !((isPointerInside || isReportActive) && onOpenAsReport != nil)
        needsDisplay = true
    }

    override func draw(_ dirtyRect: NSRect) {
        super.draw(dirtyRect)
        guard !lastBubbleRect.isEmpty else { return }
        let path = bubblePath(in: lastBubbleRect)
        bubbleFill.setFill()
        path.fill()
        bubbleStroke.setStroke()
        path.lineWidth = 0.7
        path.stroke()

        if showsShortcutBadge {
            drawShortcutBadge(in: lastBubbleRect)
        }
    }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        hoverTracker.viewGeometryDidChange()
    }

    override func mouseEntered(with event: NSEvent) {
        hoverTracker.mouseEntered(with: event)
    }

    override func mouseExited(with event: NSEvent) {
        hoverTracker.mouseExited(with: event)
    }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        if window == nil {
            hoverTracker.setHovered(false)
        } else {
            hoverTracker.viewDidMoveToWindow()
        }
    }

    override func menu(for event: NSEvent) -> NSMenu? {
        let menu = NSMenu()
        if actionText != nil, onCopyText != nil {
            let item = NSMenuItem(title: L10n.t("hud.extensionMessage.copy"), action: #selector(copyTextClicked), keyEquivalent: "")
            item.target = self
            menu.addItem(item)
        }
        if actionText != nil, onReply != nil {
            let item = NSMenuItem(title: L10n.t("hud.message.reply"), action: #selector(replyClicked), keyEquivalent: "")
            item.target = self
            menu.addItem(item)
        }
        if onOpenAsReport != nil {
            let item = NSMenuItem(title: L10n.t("hud.extensionMessage.openAsReport"), action: #selector(openAsReportClicked), keyEquivalent: "")
            item.target = self
            menu.addItem(item)
        }
        return menu.items.isEmpty ? nil : menu
    }

    private var bubbleFill: NSColor {
        NSColor(DS.Colors.AgentBubble.background)
    }

    private var bubbleStroke: NSColor {
        NSColor(DS.Colors.AgentBubble.border)
    }

    /// Measure the markdown content ONCE — at the bubble cap interior width —
    /// and derive both the content-hugging bubble width and the height from
    /// that single `boundingRect`. The old code measured a second time at the
    /// narrower content-fit width to get the height; narrowing the wrap width
    /// from the cap down to `ceil(textSize.width)` never re-wraps a line
    /// (`ceil` rounds up so the widest used line still fits), so the height is
    /// identical at both widths. The second measure was pure thrash against
    /// the content view's per-width cache — eliminating it halves the
    /// surface-initiated measurement count.
    private func bubbleMetrics(rootWidth: CGFloat) -> (bubbleWidth: CGFloat, bubbleHeight: CGFloat, textHeight: CGFloat, measurementWidth: CGFloat) {
        let bubbleCap = max(0, min(maxBubbleWidth, rootWidth) - timestampAccessory.reservedWidth)
        let interiorCap = max(0, bubbleCap - 2 * Metrics.horizontalPadding)
        let textSize = measuredTextContentSize(forWidth: interiorCap)
        let contentWidth = min(interiorCap, ceil(textSize.width))
        let bubbleWidth = min(bubbleCap, contentWidth + 2 * Metrics.horizontalPadding)
        let textHeight = ceil(textSize.height)
        let bubbleHeight = textHeight + 2 * Metrics.verticalPadding
        return (bubbleWidth, bubbleHeight, textHeight, interiorCap)
    }

    private func measuredTextContentSize(forWidth width: CGFloat) -> NSSize {
        markdownView.measuredSize(forWidth: width)
    }

    private func bubblePath(in rect: NSRect) -> NSBezierPath {
        let radii = Metrics.bubbleRadii.clamped(to: rect)
        let path = NSBezierPath()
        path.move(to: NSPoint(x: rect.minX + radii.topLeft, y: rect.minY))
        path.line(to: NSPoint(x: rect.maxX - radii.topRight, y: rect.minY))
        path.curve(to: NSPoint(x: rect.maxX, y: rect.minY + radii.topRight), controlPoint1: NSPoint(x: rect.maxX - radii.topRight * 0.45, y: rect.minY), controlPoint2: NSPoint(x: rect.maxX, y: rect.minY + radii.topRight * 0.45))
        path.line(to: NSPoint(x: rect.maxX, y: rect.maxY - radii.bottomRight))
        path.curve(to: NSPoint(x: rect.maxX - radii.bottomRight, y: rect.maxY), controlPoint1: NSPoint(x: rect.maxX, y: rect.maxY - radii.bottomRight * 0.45), controlPoint2: NSPoint(x: rect.maxX - radii.bottomRight * 0.45, y: rect.maxY))
        path.line(to: NSPoint(x: rect.minX + radii.bottomLeft, y: rect.maxY))
        path.curve(to: NSPoint(x: rect.minX, y: rect.maxY - radii.bottomLeft), controlPoint1: NSPoint(x: rect.minX + radii.bottomLeft * 0.45, y: rect.maxY), controlPoint2: NSPoint(x: rect.minX, y: rect.maxY - radii.bottomLeft * 0.45))
        path.line(to: NSPoint(x: rect.minX, y: rect.minY + radii.topLeft))
        path.curve(to: NSPoint(x: rect.minX + radii.topLeft, y: rect.minY), controlPoint1: NSPoint(x: rect.minX, y: rect.minY + radii.topLeft * 0.45), controlPoint2: NSPoint(x: rect.minX + radii.topLeft * 0.45, y: rect.minY))
        path.close()
        return path
    }

    private func drawShortcutBadge(in bubbleRect: NSRect) {
        let rect = NSRect(
            x: bubbleRect.maxX - Metrics.badgeWidth - Metrics.badgeInset,
            y: bubbleRect.maxY - Metrics.badgeHeight - Metrics.badgeInset,
            width: Metrics.badgeWidth,
            height: Metrics.badgeHeight
        )
        let path = NSBezierPath(roundedRect: rect, xRadius: rect.height / 2, yRadius: rect.height / 2)
        NSColor(DS.Colors.surface1.opacity(0.82)).setFill()
        path.fill()
        NSColor(DS.Colors.borderSubtle.opacity(0.55)).setStroke()
        path.lineWidth = 0.6
        path.stroke()
        let text = "⌘R"
        // Badge glyph is decorative, but still scales with the global app font
        // scale so users who pump the body text larger can still read the
        // shortcut hint. Floored to 9pt so the badge does not collapse below
        // legibility at the lower end of the 0.9...1.3 range.
        let badgeSize = max(9, 9 * PickyAppFontScaleStore.staticCGScale)
        let attributes: [NSAttributedString.Key: Any] = [
            .font: NSFont.systemFont(ofSize: badgeSize, weight: .semibold),
            .foregroundColor: NSColor(DS.Colors.textSecondary),
            .kern: 0.4
        ]
        // Manually center the glyph inside the pill — `draw(in:)` would
        // anchor the text to the top-left of `rect` and leave it visually
        // floating above the vertical midline because system glyphs have a
        // descender region that the box doesn't account for.
        let measured = NSString(string: text).size(withAttributes: attributes)
        let origin = NSPoint(
            x: rect.midX - measured.width / 2,
            y: rect.midY - measured.height / 2
        )
        NSAttributedString(string: text, attributes: attributes).draw(at: origin)
    }

    @objc private func copyTextClicked() {
        guard actionText != nil else { return }
        onCopyText?()
    }

    @objc private func replyClicked() {
        onReply?(nil)
    }

    @objc private func openAsReportClicked() {
        onOpenAsReport?()
    }
}

private struct AgentBubbleRadii {
    var topLeft: CGFloat
    var topRight: CGFloat
    var bottomRight: CGFloat
    var bottomLeft: CGFloat

    func clamped(to rect: NSRect) -> AgentBubbleRadii {
        let limit = min(rect.width, rect.height) / 2
        return AgentBubbleRadii(
            topLeft: min(topLeft, limit),
            topRight: min(topRight, limit),
            bottomRight: min(bottomRight, limit),
            bottomLeft: min(bottomLeft, limit)
        )
    }
}
