//
//  PickyUserBubbleSurfaceView.swift
//  Picky
//
//  AppKit-owned user bubble surface. The SwiftUI host may allocate the full
//  trailing bubble slot, but this view measures the markdown text internally
//  and draws only the trailing rounded rect that the content actually needs.
//

import AppKit
import SwiftUI

struct PickyUserBubbleSurfaceView: NSViewRepresentable {
    let markdown: String
    let header: PickyUserBubbleHeader?
    let originLabel: String?
    let isPiExtensionMessage: Bool
    let maxBubbleWidth: CGFloat
    let expansionTitle: String?
    let expansionSystemImageName: String?
    let onToggleExpansion: (() -> Void)?
    let onOpenAsReport: (() -> Void)?
    let onCopyText: (() -> Void)?
    let onEditText: (() -> Void)?
    var timestamp: PickyBubbleTimestamp? = nil
    /// Quotes the message in the composer: nil for all of it, a string for the selected part.
    var onReply: ((String?) -> Void)? = nil
    /// See `PickyAgentBubbleSurfaceView.appFontScale` — declaring the env
    /// dependency forces SwiftUI to call `updateNSView` whenever the global
    /// app font scale changes, which lets the underlying markdown view's
    /// `cachedFontScale` gate rebuild its block subviews at the new size.
    @Environment(\.pickyAppFontScale) private var appFontScale
    @Environment(\.pickyMarkdownLinkContext) private var linkContext

    func makeNSView(context: Context) -> PickyUserBubbleSurfaceNSView {
        PickyPerf.event("user_bubble_make_nsview")
        return PickyUserBubbleSurfaceNSView()
    }

    func updateNSView(_ view: PickyUserBubbleSurfaceNSView, context: Context) {
        PickyPerf.event("user_bubble_update_nsview")
        _ = appFontScale
        view.linkContext = linkContext
        view.configure(
            markdown: markdown,
            header: header,
            originLabel: originLabel,
            isPiExtensionMessage: isPiExtensionMessage,
            maxBubbleWidth: maxBubbleWidth,
            expansionTitle: expansionTitle,
            expansionSystemImageName: expansionSystemImageName,
            onToggleExpansion: onToggleExpansion,
            onOpenAsReport: onOpenAsReport,
            onCopyText: onCopyText,
            onEditText: onEditText,
            timestamp: timestamp,
            onReply: onReply
        )
    }

    func sizeThatFits(
        _ proposal: ProposedViewSize,
        nsView: PickyUserBubbleSurfaceNSView,
        context: Context
    ) -> CGSize? {
        let proposedWidth = proposal.width?.isFinite == true ? proposal.width! : maxBubbleWidth
        let width = min(maxBubbleWidth, proposedWidth)
        return nsView.measuredSize(forRootWidth: width)
    }
}

final class PickyUserBubbleSurfaceNSView: NSView, PickyThemeRefreshing {
    private enum Metrics {
        static let horizontalPadding: CGFloat = 10
        static let verticalPadding: CGFloat = 8
        static let labelSpacing: CGFloat = 4
        static let expansionSpacing: CGFloat = 7
        static let expansionButtonHeight: CGFloat = 22
        static let headerIconSize: CGFloat = 13
        static let headerItemSpacing: CGFloat = 6
        static let headerBodySpacing: CGFloat = 5
        static let maxBubbleWidthFallback: CGFloat = 320
        static let bubbleRadii = BubbleRadii(
            topLeft: PickyConversationBubbleLayout.bubbleRadius,
            topRight: PickyConversationBubbleLayout.bubbleRadius,
            bottomRight: PickyConversationBubbleLayout.bubbleAnchorRadius,
            bottomLeft: PickyConversationBubbleLayout.bubbleRadius
        )
    }

    private let markdownView = PickyBubbleMarkdownContentView()
    var linkContext: PickyMarkdownLinkContext {
        get { markdownView.linkContext }
        set { markdownView.linkContext = newValue }
    }
    private let originField = NSTextField(labelWithString: "")
    private let expansionButton = NSButton(title: "", target: nil, action: nil)
    private let skillIconView = NSImageView()
    private let skillNameField = NSTextField(labelWithString: "")
    private let skillMetaField = NSTextField(labelWithString: "")
    private let timestampAccessory = PickyBubbleTimestampAccessory()
    private var hoverTracker: PickyHoverTracker!
    private var isPointerInside: Bool { hoverTracker.isHovered }

    private var maxBubbleWidth: CGFloat = Metrics.maxBubbleWidthFallback
    private var header: PickyUserBubbleHeader?
    private var hasBodyText = false
    private var originLabel: String?
    private var isPiExtensionMessage = false
    private var expansionTitle: String?
    private var onCopyText: (() -> Void)?
    private var onEditText: (() -> Void)?
    private var onReply: ((String?) -> Void)?
    private var onToggleExpansion: (() -> Void)?
    private var onOpenAsReport: (() -> Void)?

    private(set) var lastBubbleRect: NSRect = .zero

    override var isFlipped: Bool { true }
    override var isOpaque: Bool { false }

    override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
        markdownView.voice = .user
        hoverTracker = PickyHoverTracker(view: self)
        hoverTracker.onChange = { [weak self] _ in self?.needsLayout = true }
        wantsLayer = true
        layerContentsRedrawPolicy = .onSetNeedsDisplay

        addSubview(markdownView)

        configureLabel(originField)
        configureSkillHeaderViews()

        expansionButton.isBordered = false
        expansionButton.bezelStyle = .regularSquare
        expansionButton.imagePosition = .imageTrailing
        expansionButton.target = self
        expansionButton.action = #selector(toggleExpansionClicked)
        expansionButton.isHidden = true
        expansionButton.setButtonType(.momentaryChange)
        addSubview(expansionButton)
        timestampAccessory.install(in: self)
        timestampAccessory.installReply(in: self, action: #selector(replyClicked))
        applyExpansionButtonAppearance()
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

    override func viewDidChangeEffectiveAppearance() {
        super.viewDidChangeEffectiveAppearance()
        applyExpansionButtonAppearance()
    }

    func pickyThemeDidChange() {
        applyExpansionButtonAppearance()
    }

    private func applyExpansionButtonAppearance() {
        timestampAccessory.refreshReplyAppearance()
        effectiveAppearance.performAsCurrentDrawingAppearance {
            expansionButton.contentTintColor = NSColor(DS.Colors.UserBubble.text)
            expansionButton.attributedTitle = NSAttributedString(
                string: expansionButton.title,
                attributes: [
                    .font: NSFont.systemFont(ofSize: PickyHUDTypography.Size.supporting, weight: .medium),
                    .foregroundColor: NSColor(DS.Colors.UserBubble.text)
                ]
            )
        }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not supported")
    }

    func configure(
        markdown: String,
        header: PickyUserBubbleHeader?,
        originLabel: String?,
        isPiExtensionMessage: Bool,
        maxBubbleWidth: CGFloat,
        expansionTitle: String?,
        expansionSystemImageName: String?,
        onToggleExpansion: (() -> Void)?,
        onOpenAsReport: (() -> Void)?,
        onCopyText: (() -> Void)?,
        onEditText: (() -> Void)?,
        timestamp: PickyBubbleTimestamp? = nil,
        onReply: ((String?) -> Void)? = nil
    ) {
        timestampAccessory.configure(timestamp, canReply: onReply != nil, reservesPendingReply: true)
        markdownView.configure(
            markdown: markdown,
            onOpenAsReport: onOpenAsReport,
            onCopyText: { [weak self] in self?.copyTextClicked() },
            onEditText: { [weak self] in self?.editTextClicked() },
            onReply: onReply
        )

        self.header = header
        self.hasBodyText = !markdown.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        self.originLabel = originLabel
        self.isPiExtensionMessage = isPiExtensionMessage
        self.maxBubbleWidth = max(0, maxBubbleWidth)
        self.expansionTitle = expansionTitle
        self.onCopyText = onCopyText
        self.onEditText = onEditText
        self.onReply = onReply
        setAccessibilityElement(onReply != nil)
        setAccessibilityRole(.group)
        setAccessibilityCustomActions(onReply == nil ? [] : [
            NSAccessibilityCustomAction(name: L10n.t("hud.message.reply")) { [weak self] in
                guard let self, self.onReply != nil else { return false }
                self.replyClicked()
                return true
            }
        ])
        self.onToggleExpansion = onToggleExpansion
        self.onOpenAsReport = onOpenAsReport

        configureLabel(originField)
        configureSkillHeaderViews()
        configureExpansionButton(title: expansionTitle, systemImageName: expansionSystemImageName)
        setLabel(originField, text: originLabel)
        skillNameField.stringValue = header?.title ?? ""
        skillMetaField.stringValue = header?.kind.metaText ?? ""
        applyHeaderStyle(header?.kind)
        let hasSkillHeader = header != nil
        skillIconView.isHidden = !hasSkillHeader
        skillNameField.isHidden = !hasSkillHeader
        skillMetaField.isHidden = !hasSkillHeader
        markdownView.isHidden = !hasBodyText
        needsLayout = true
        needsDisplay = true
        invalidateIntrinsicContentSize()
    }

    override var intrinsicContentSize: NSSize {
        measuredSize(forRootWidth: maxBubbleWidth)
    }

    func measuredSize(forRootWidth rootWidth: CGFloat) -> NSSize {
        let rootWidth = max(0, rootWidth)
        let metrics = bubbleMetrics(rootWidth: rootWidth)
        return NSSize(width: rootWidth, height: ceil(timestampAccessory.topInset(bubbleHeight: metrics.bubbleHeight) + metrics.bubbleHeight))
    }

    override func layout() {
        super.layout()
        let metrics = bubbleMetrics(rootWidth: bounds.width)
        let bubbleX = max(0, bounds.width - metrics.bubbleWidth)
        let topInset = timestampAccessory.topInset(bubbleHeight: metrics.bubbleHeight)
        let bubbleRect = NSRect(x: bubbleX, y: topInset, width: metrics.bubbleWidth, height: metrics.bubbleHeight)
        lastBubbleRect = bubbleRect

        let textWidth = max(0, bubbleRect.width - 2 * Metrics.horizontalPadding)
        var y = bubbleRect.minY + Metrics.verticalPadding
        if header != nil {
            layoutSkillHeader(in: bubbleRect, y: &y, textWidth: textWidth)
            if hasBodyText { y += Metrics.headerBodySpacing }
        }
        markdownView.measurementWidth = metrics.measurementWidth
        markdownView.frame = NSRect(
            x: bubbleRect.minX + Metrics.horizontalPadding,
            y: y,
            width: textWidth,
            height: hasBodyText ? ceil(metrics.textHeight) : 0
        )
        y = markdownView.frame.maxY

        layoutLabel(originField, in: bubbleRect, y: &y, textWidth: textWidth)
        if header == nil {
            layoutExpansionButton(in: bubbleRect, y: &y, textWidth: textWidth)
        }
        timestampAccessory.layout(beside: bubbleRect, side: .user, isPointerInside: isPointerInside)
        needsDisplay = true
    }

    override func draw(_ dirtyRect: NSRect) {
        super.draw(dirtyRect)
        guard !lastBubbleRect.isEmpty else { return }
        bubbleFill.setFill()
        bubblePath(in: lastBubbleRect).fill()
    }

    /// Copy/edit availability is decided by the SwiftUI layer (callbacks are nil when the
    /// original message text is empty), not by the visible preview — a chip-only skill
    /// bubble has an empty body yet still carries a copyable original message.
    override func menu(for event: NSEvent) -> NSMenu? {
        let menu = NSMenu()
        if onCopyText != nil {
            let item = NSMenuItem(title: L10n.t("hud.extensionMessage.copy"), action: #selector(copyTextClicked), keyEquivalent: "")
            item.target = self
            menu.addItem(item)
        }
        if onReply != nil {
            let item = NSMenuItem(title: L10n.t("hud.message.reply"), action: #selector(replyClicked), keyEquivalent: "")
            item.target = self
            menu.addItem(item)
        }
        if onEditText != nil {
            let item = NSMenuItem(title: L10n.t("hud.message.editInComposer"), action: #selector(editTextClicked), keyEquivalent: "")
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
        if isPiExtensionMessage { return NSColor(DS.Colors.surface2.opacity(0.92)) }
        return NSColor(DS.Colors.UserBubble.background)
    }

    /// Measure the markdown content ONCE — at the bubble cap interior width —
    /// and derive both the content-hugging bubble width and the full bubble
    /// height (text + labels + expansion chrome) from that single
    /// `boundingRect`. The old split measured the text a second time at the
    /// narrower content-fit width just to read its height; that height is
    /// identical at both widths (`ceil` on the content width never re-wraps a
    /// line), so the second measure was pure thrash against the content view's
    /// per-width cache. Mirrors `PickyAgentBubbleSurfaceNSView.bubbleMetrics`.
    private func bubbleMetrics(rootWidth: CGFloat) -> (bubbleWidth: CGFloat, bubbleHeight: CGFloat, textHeight: CGFloat, measurementWidth: CGFloat) {
        let bubbleCap = max(0, min(maxBubbleWidth, rootWidth) - timestampAccessory.reservedWidth)
        let interiorCap = max(0, bubbleCap - 2 * Metrics.horizontalPadding)
        let hasSkillHeader = header != nil
        let textSize = hasBodyText ? measuredTextContentSize(forWidth: interiorCap) : .zero
        let labelWidth = labelWidth(originField)
        let expansionWidth = hasSkillHeader ? 0 : expansionButtonWidth()
        let headerWidth = hasSkillHeader ? skillHeaderNaturalWidth() : 0
        let contentWidth = min(interiorCap, ceil(max(textSize.width, labelWidth, expansionWidth, headerWidth)))
        let bubbleWidth = min(bubbleCap, contentWidth + 2 * Metrics.horizontalPadding)

        let textHeight = ceil(textSize.height)
        var bubbleHeight = Metrics.verticalPadding
        if hasSkillHeader {
            bubbleHeight += skillHeaderHeight()
            if hasBodyText { bubbleHeight += Metrics.headerBodySpacing + textHeight }
        } else {
            bubbleHeight += textHeight
        }
        if originLabel != nil {
            bubbleHeight += Metrics.labelSpacing + ceil(originField.fittingSize.height)
        }
        if expansionTitle != nil, !hasSkillHeader {
            bubbleHeight += Metrics.expansionSpacing + Metrics.expansionButtonHeight
        }
        bubbleHeight += Metrics.verticalPadding
        return (bubbleWidth, bubbleHeight, textHeight, interiorCap)
    }

    private func skillHeaderHeight() -> CGFloat {
        max(ceil(skillNameField.fittingSize.height), Metrics.headerIconSize)
    }

    /// Natural (untruncated) width of the chip header row; the name field is the
    /// only compressible member, so the header never forces the bubble past its
    /// cap — layout gives the name whatever width remains and lets it truncate.
    private func skillHeaderNaturalWidth() -> CGFloat {
        var width = Metrics.headerIconSize
            + Metrics.headerItemSpacing + ceil(skillNameField.fittingSize.width)
            + Metrics.headerItemSpacing + ceil(skillMetaField.fittingSize.width)
        if !expansionButton.isHidden {
            width += Metrics.headerItemSpacing + expansionButtonWidth()
        }
        return width
    }

    private func layoutSkillHeader(in bubbleRect: NSRect, y: inout CGFloat, textWidth: CGFloat) {
        let headerHeight = skillHeaderHeight()
        let leadingX = bubbleRect.minX + Metrics.horizontalPadding
        var trailingX = leadingX + textWidth

        if !expansionButton.isHidden {
            let buttonWidth = min(textWidth, expansionButtonWidth())
            expansionButton.frame = NSRect(
                x: trailingX - buttonWidth,
                y: y + (headerHeight - Metrics.expansionButtonHeight) / 2,
                width: buttonWidth,
                height: Metrics.expansionButtonHeight
            )
            trailingX = expansionButton.frame.minX - Metrics.headerItemSpacing
        }

        let metaWidth = ceil(skillMetaField.fittingSize.width)
        let metaHeight = ceil(skillMetaField.fittingSize.height)
        skillMetaField.frame = NSRect(
            x: max(leadingX, trailingX - metaWidth),
            y: y + (headerHeight - metaHeight) / 2,
            width: min(metaWidth, max(0, trailingX - leadingX)),
            height: metaHeight
        )
        trailingX = skillMetaField.frame.minX - Metrics.headerItemSpacing

        skillIconView.frame = NSRect(
            x: leadingX,
            y: y + (headerHeight - Metrics.headerIconSize) / 2,
            width: Metrics.headerIconSize,
            height: Metrics.headerIconSize
        )

        let nameX = skillIconView.frame.maxX + Metrics.headerItemSpacing
        let nameHeight = ceil(skillNameField.fittingSize.height)
        skillNameField.frame = NSRect(
            x: nameX,
            y: y + (headerHeight - nameHeight) / 2,
            width: max(0, trailingX - nameX),
            height: nameHeight
        )
        y += headerHeight
    }

    private func measuredTextContentSize(forWidth width: CGFloat) -> NSSize {
        markdownView.measuredSize(forWidth: width)
    }

    private func applyHeaderStyle(_ kind: PickyUserBubbleHeader.Kind?) {
        guard let kind else { return }
        skillIconView.image = NSImage(
            systemSymbolName: kind.symbolName,
            accessibilityDescription: kind.metaText
        )?.withSymbolConfiguration(NSImage.SymbolConfiguration(pointSize: 10, weight: .semibold))
        skillIconView.contentTintColor = NSColor(kind.iconColor)
        skillMetaField.textColor = NSColor(kind == .failedCommand ? DS.Colors.destructiveText : DS.Colors.UserBubble.textQuiet)
    }

    private func configureSkillHeaderViews() {
        skillIconView.imageScaling = .scaleProportionallyUpOrDown
        skillIconView.isHidden = true
        if skillIconView.superview == nil { addSubview(skillIconView) }

        skillNameField.font = NSFont.monospacedSystemFont(
            ofSize: PickyHUDTypography.Size.supporting,
            weight: .medium
        )
        skillNameField.textColor = NSColor(DS.Colors.UserBubble.textStrong)
        skillNameField.backgroundColor = .clear
        skillNameField.isBordered = false
        skillNameField.isEditable = false
        skillNameField.isSelectable = false
        skillNameField.lineBreakMode = .byTruncatingTail
        skillNameField.maximumNumberOfLines = 1
        skillNameField.isHidden = true
        if skillNameField.superview == nil { addSubview(skillNameField) }

        skillMetaField.font = NSFont.systemFont(ofSize: PickyHUDTypography.Size.minimumText, weight: .medium)
        skillMetaField.textColor = NSColor(DS.Colors.UserBubble.textQuiet)
        skillMetaField.backgroundColor = .clear
        skillMetaField.isBordered = false
        skillMetaField.isEditable = false
        skillMetaField.isSelectable = false
        skillMetaField.maximumNumberOfLines = 1
        skillMetaField.isHidden = true
        if skillMetaField.superview == nil { addSubview(skillMetaField) }
    }

    private func configureLabel(_ field: NSTextField) {
        field.font = NSFont.systemFont(ofSize: PickyHUDTypography.Size.minimumText, weight: .medium)
        field.textColor = NSColor(DS.Colors.UserBubble.textQuiet)
        field.backgroundColor = .clear
        field.isBordered = false
        field.isEditable = false
        field.isSelectable = false
        field.lineBreakMode = .byTruncatingTail
        field.maximumNumberOfLines = 1
        field.isHidden = true
        addSubview(field)
    }

    private func setLabel(_ field: NSTextField, text: String?) {
        field.stringValue = text ?? ""
        field.isHidden = text == nil
    }

    private func configureExpansionButton(title: String?, systemImageName: String?) {
        expansionButton.title = header == nil ? (title ?? "") : ""
        if let systemImageName {
            let symbolConfig = NSImage.SymbolConfiguration(pointSize: 10, weight: .medium)
            expansionButton.image = NSImage(systemSymbolName: systemImageName, accessibilityDescription: title)?
                .withSymbolConfiguration(symbolConfig)
        } else {
            expansionButton.image = nil
        }
        expansionButton.isHidden = title == nil || onToggleExpansion == nil
        expansionButton.toolTip = title
        applyExpansionButtonAppearance()
    }

    private func labelWidth(_ field: NSTextField) -> CGFloat {
        field.isHidden ? 0 : ceil(field.fittingSize.width)
    }

    private func expansionButtonWidth() -> CGFloat {
        expansionButton.isHidden ? 0 : ceil(expansionButton.fittingSize.width)
    }

    private func layoutLabel(_ field: NSTextField, in bubbleRect: NSRect, y: inout CGFloat, textWidth: CGFloat) {
        guard !field.isHidden else { return }
        y += Metrics.labelSpacing
        let height = ceil(field.fittingSize.height)
        field.frame = NSRect(
            x: bubbleRect.minX + Metrics.horizontalPadding,
            y: y,
            width: textWidth,
            height: height
        )
        y += height
    }

    private func layoutExpansionButton(in bubbleRect: NSRect, y: inout CGFloat, textWidth: CGFloat) {
        guard !expansionButton.isHidden else { return }
        y += Metrics.expansionSpacing
        let width = min(textWidth, max(52, expansionButtonWidth()))
        expansionButton.frame = NSRect(
            x: bubbleRect.minX + Metrics.horizontalPadding - 4,
            y: y,
            width: width,
            height: Metrics.expansionButtonHeight
        )
        y += Metrics.expansionButtonHeight
    }

    private func bubblePath(in rect: NSRect) -> NSBezierPath {
        let radii = Metrics.bubbleRadii.clamped(to: rect)
        let path = NSBezierPath()
        path.move(to: NSPoint(x: rect.minX + radii.topLeft, y: rect.minY))
        path.line(to: NSPoint(x: rect.maxX - radii.topRight, y: rect.minY))
        path.curve(
            to: NSPoint(x: rect.maxX, y: rect.minY + radii.topRight),
            controlPoint1: NSPoint(x: rect.maxX - radii.topRight * 0.45, y: rect.minY),
            controlPoint2: NSPoint(x: rect.maxX, y: rect.minY + radii.topRight * 0.45)
        )
        path.line(to: NSPoint(x: rect.maxX, y: rect.maxY - radii.bottomRight))
        path.curve(
            to: NSPoint(x: rect.maxX - radii.bottomRight, y: rect.maxY),
            controlPoint1: NSPoint(x: rect.maxX, y: rect.maxY - radii.bottomRight * 0.45),
            controlPoint2: NSPoint(x: rect.maxX - radii.bottomRight * 0.45, y: rect.maxY)
        )
        path.line(to: NSPoint(x: rect.minX + radii.bottomLeft, y: rect.maxY))
        path.curve(
            to: NSPoint(x: rect.minX, y: rect.maxY - radii.bottomLeft),
            controlPoint1: NSPoint(x: rect.minX + radii.bottomLeft * 0.45, y: rect.maxY),
            controlPoint2: NSPoint(x: rect.minX, y: rect.maxY - radii.bottomLeft * 0.45)
        )
        path.line(to: NSPoint(x: rect.minX, y: rect.minY + radii.topLeft))
        path.curve(
            to: NSPoint(x: rect.minX + radii.topLeft, y: rect.minY),
            controlPoint1: NSPoint(x: rect.minX, y: rect.minY + radii.topLeft * 0.45),
            controlPoint2: NSPoint(x: rect.minX + radii.topLeft * 0.45, y: rect.minY)
        )
        path.close()
        return path
    }

    @objc private func copyTextClicked() {
        onCopyText?()
    }

    @objc private func editTextClicked() {
        onEditText?()
    }

    @objc private func replyClicked() {
        onReply?(nil)
    }

    @objc private func openAsReportClicked() {
        onOpenAsReport?()
    }

    @objc private func toggleExpansionClicked() {
        onToggleExpansion?()
    }
}

private struct BubbleRadii {
    var topLeft: CGFloat
    var topRight: CGFloat
    var bottomRight: CGFloat
    var bottomLeft: CGFloat

    func clamped(to rect: NSRect) -> BubbleRadii {
        let limit = min(rect.width, rect.height) / 2
        return BubbleRadii(
            topLeft: min(topLeft, limit),
            topRight: min(topRight, limit),
            bottomRight: min(bottomRight, limit),
            bottomLeft: min(bottomLeft, limit)
        )
    }
}
