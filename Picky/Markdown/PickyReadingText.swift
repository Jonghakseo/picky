//
//  PickyReadingText.swift
//  Picky
//
//  Draws a `PickyReadingDocumentBuilder` text in one read-only NSTextView, sized to its content for SwiftUI.
//

import AppKit
import SwiftUI

struct PickyReadingText: NSViewRepresentable {
    let blocks: [PickyReadingBlock]
    let style: PickyReadingStyle
    /// Font scale; nil follows the app font scale (⌘+ / ⌘-). The report passes its own panel zoom times the app scale.
    var scale: CGFloat?
    /// Where each block named by `.markdown(_, id:)` sits, in this view's coordinates.
    var onBlockFrames: (([String: CGRect]) -> Void)?

    @Environment(\.pickyAppFontScale) private var appFontScale
    @Environment(\.pickyMarkdownLinkContext) private var linkContext

    init(blocks: [PickyReadingBlock], style: PickyReadingStyle, scale: CGFloat? = nil, onBlockFrames: (([String: CGRect]) -> Void)? = nil) {
        self.blocks = blocks
        self.style = style
        self.scale = scale
        self.onBlockFrames = onBlockFrames
    }

    var onReply: ((String?) -> Void)?

    init(markdown: String, style: PickyReadingStyle, onReply: ((String?) -> Void)? = nil) {
        self.init(blocks: PickyReadingBlock.blocks(markdown: markdown), style: style)
        self.onReply = onReply
    }

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeNSView(context: Context) -> PickyReadingTextView {
        let view = PickyReadingTextView.make()
        view.delegate = context.coordinator
        return view
    }

    func updateNSView(_ view: PickyReadingTextView, context: Context) {
        context.coordinator.linkContext = linkContext
        view.onBlockFrames = onBlockFrames
        view.onReply = onReply
        let key = Coordinator.Key(blocks: blocks, style: style, scale: scale ?? appFontScale)
        if context.coordinator.lastKey != key {
            context.coordinator.lastKey = key
            let output = PickyReadingDocumentBuilder.build(blocks, style: style, scale: key.scale)
            view.textStorage?.setAttributedString(output.text)
            view.blockRanges = output.ranges
            view.invalidateIntrinsicContentSize()
        }
        view.publishBlockFrames()
    }

    func sizeThatFits(_ proposal: ProposedViewSize, nsView: PickyReadingTextView, context: Context) -> CGSize? {
        let width = proposal.width.flatMap { $0.isFinite ? $0 : nil } ?? 600
        return CGSize(width: width, height: nsView.height(forWidth: width))
    }

    final class Coordinator: PickyMarkdownLinkTextViewDelegate {
        struct Key: Equatable {
            let blocks: [PickyReadingBlock]
            let style: PickyReadingStyle
            let scale: CGFloat
        }
        var lastKey: Key?
    }
}

final class PickyReadingTextView: NSTextView {
    var blockRanges: [(id: String, range: NSRange)] = []
    var onBlockFrames: (([String: CGRect]) -> Void)?
    private var lastBlockFrames: [String: CGRect] = [:]
    var onReply: ((String?) -> Void)?

    override func menu(for event: NSEvent) -> NSMenu? {
        let standard = super.menu(for: event)
        guard onReply != nil else { return standard }
        let menu = standard ?? NSMenu()
        if !menu.items.isEmpty { menu.addItem(.separator()) }
        menu.addItem(withTitle: L10n.t("hud.message.reply"), action: #selector(replyToMessage), keyEquivalent: "").target = self
        if selectedRange().length > 0 {
            menu.addItem(withTitle: L10n.t("hud.message.replyToSelection"), action: #selector(replyToSelection), keyEquivalent: "").target = self
        }
        return menu
    }

    @objc private func replyToMessage() { onReply?(nil) }

    @objc private func replyToSelection() {
        let range = selectedRange()
        guard range.length > 0, let text = Range(range, in: string) else { return }
        onReply?(String(string[text]))
    }

    /// TextKit 1, because `NSTextBlock` and `NSTextTable` draw code boxes and tables only there.
    static func make() -> PickyReadingTextView {
        let storage = NSTextStorage()
        let manager = PickyReadingLayoutManager()
        storage.addLayoutManager(manager)
        let container = NSTextContainer(size: NSSize(width: 600, height: CGFloat.greatestFiniteMagnitude))
        container.lineFragmentPadding = 0
        container.widthTracksTextView = false
        manager.addTextContainer(container)
        let view = PickyReadingTextView(frame: .zero, textContainer: container)
        view.isEditable = false
        view.isSelectable = true
        view.isRichText = true
        view.drawsBackground = false
        view.textContainerInset = .zero
        view.isVerticallyResizable = false
        view.isHorizontallyResizable = false
        // The cursor only: a link keeps the color the document gave its run (`PickyReadingStyle.linkColor`).
        view.linkTextAttributes = [.cursor: NSCursor.pointingHand]
        return view
    }

    /// Measures at `width`, then gives the container the view's own width back, so a measuring pass at
    /// another width never leaves the drawn text wider than the view.
    func height(forWidth width: CGFloat) -> CGFloat {
        guard let container = textContainer, let manager = layoutManager else { return 0 }
        container.size = NSSize(width: max(width, 1), height: .greatestFiniteMagnitude)
        manager.ensureLayout(for: container)
        let height = ceil(manager.usedRect(for: container).height)
        if frame.width > 0 { container.size = NSSize(width: frame.width, height: .greatestFiniteMagnitude) }
        return height
    }

    override func setFrameSize(_ newSize: NSSize) {
        super.setFrameSize(newSize)
        textContainer?.size = NSSize(width: max(newSize.width, 1), height: .greatestFiniteMagnitude)
        publishBlockFrames()
    }

    /// The rectangles of the named blocks at the current width, full width wide.
    func blockFrames() -> [String: CGRect] {
        guard let manager = layoutManager, let container = textContainer, frame.width > 0 else { return [:] }
        manager.ensureLayout(for: container)
        var frames: [String: CGRect] = [:]
        for (id, range) in blockRanges where range.length > 0 {
            let glyphs = manager.glyphRange(forCharacterRange: range, actualCharacterRange: nil)
            var rect = manager.boundingRect(forGlyphRange: glyphs, in: container)
            rect.origin.x = 0
            rect.size.width = frame.width
            frames[id] = rect.integral
        }
        return frames
    }

    /// Reports the block rectangles when they change, after this layout pass (SwiftUI state cannot change during it).
    func publishBlockFrames() {
        guard let onBlockFrames, frame.width > 0 else { return }
        let frames = blockFrames()
        guard frames != lastBlockFrames else { return }
        lastBlockFrames = frames
        DispatchQueue.main.async { onBlockFrames(frames) }
    }
}
