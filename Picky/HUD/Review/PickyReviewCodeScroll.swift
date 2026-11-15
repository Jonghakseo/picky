//
//  PickyReviewCodeScroll.swift
//  Picky
//
//  Sideways scrolling in the review viewers. The tables are exactly as wide
//  as their viewport and never scroll sideways, so file headers, gutters,
//  hunk rows, comments, and the editor stay where they are without any
//  redrawing. Only each line's code moves: it is drawn once into layers, and
//  a sideways scroll changes nothing but their position.
//

import AppKit

// MARK: - Position

/// The sideways position of a viewer's code, shared by every line.
@MainActor
final class PickyReviewCodeScroll {
    enum Axis {
        case horizontal
        case vertical
    }

    /// How far the code is scrolled, in whole points so text stays sharp.
    private(set) var offset: CGFloat = 0
    /// The widest line's code plus the inset after it.
    private(set) var contentWidth: CGFloat = 0
    /// One code area: the code column, or the code of one half side by side.
    private(set) var visibleWidth: CGFloat = 0
    /// Scrolling stops at the end of the widest line; there is no overscroll.
    var maximum: CGFloat { max(0, contentWidth - visibleWidth).rounded(.up) }
    /// The axis a trackpad gesture took when it began; its momentum keeps it.
    private var gestureAxis: Axis?
    private var observers: [(_ byUser: Bool) -> Void] = []

    /// Called after every change of `offset` or the extent, with whether the
    /// reviewer scrolled (rather than the viewer, to reveal a match or restore).
    func observe(_ observer: @escaping (_ byUser: Bool) -> Void) {
        observers.append(observer)
    }

    func setExtent(contentWidth: CGFloat, visibleWidth: CGFloat) {
        guard contentWidth != self.contentWidth || visibleWidth != self.visibleWidth else { return }
        self.contentWidth = contentWidth
        self.visibleWidth = visibleWidth
        apply(offset, byUser: false, always: true)
    }

    func setOffset(_ value: CGFloat) {
        apply(value, byUser: false)
    }

    /// Takes the sideways part of a scroll-wheel or trackpad event. Returns
    /// false for scrolls up and down, which belong to the scroll view.
    func handle(_ event: NSEvent) -> Bool {
        let dx = event.scrollingDeltaX
        let dy = event.scrollingDeltaY
        let dominant: Axis = abs(dx) > abs(dy) ? .horizontal : .vertical
        if event.phase.contains(.mayBegin) {
            // Fingers down, not moving yet: no gesture has an axis.
            gestureAxis = nil
        } else if event.phase.contains(.began) {
            gestureAxis = dx == 0 && dy == 0 ? nil : dominant
        } else if event.phase.isEmpty, event.momentumPhase.isEmpty {
            // A mouse wheel: every event stands on its own.
            gestureAxis = nil
        }
        // A sideways gesture keeps all of its events, the still ones that end it included.
        guard (gestureAxis ?? dominant) == .horizontal else { return false }
        guard dx != 0 else { return gestureAxis == .horizontal }
        let distance = event.hasPreciseScrollingDeltas ? dx : dx * PickyReviewMetrics.codeCharacterWidth * 3
        apply(offset - distance, byUser: true)
        return true
    }

    private func apply(_ value: CGFloat, byUser: Bool, always: Bool = false) {
        let clamped = min(max(0, value.rounded()), maximum)
        guard clamped != offset || always else { return }
        offset = clamped
        for observer in observers { observer(byUser) }
    }
}

/// A row that shows code. The viewer moves the code of every row on screen
/// when the offset changes, and sets it on every row it configures.
@MainActor
protocol PickyReviewCodeHosting: AnyObject {
    func setCodeOffset(_ offset: CGFloat)
}

// MARK: - One line of code

/// One line's code, clipped to its code area. The text is drawn once into
/// layers that a sideways scroll only moves. Very long lines are split into
/// tiles, so no layer grows past the size Core Animation can draw.
final class PickyReviewCodeView: NSView, PickyThemeRefreshing {
    struct Content: Equatable {
        var text = ""
        var spans: [PickyReviewSyntaxSpan]?
        var emphasis: PickyReviewLineGlyphs.Emphasis?
        var highlights = PickyReviewLineHighlights()
        /// The font the text is set in, so ⌘+ and ⌘- redraw the line.
        var font = PickyReviewFonts.code
        /// Where the line breaks when the viewer wraps long lines; nil keeps it on one line that scrolls sideways.
        var wrap: PickyReviewWrappedLine?
    }

    var content = Content() {
        didSet {
            guard content != oldValue else { return }
            if content.text != oldValue.text || content.font != oldValue.font || content.wrap != oldValue.wrap { layoutTiles() }
            tiles.forEach { $0.setNeedsDisplay() }
        }
    }

    static let tileWidth: CGFloat = 2_048
    /// Moves sideways; holds the tiles.
    private let strip = CALayer()
    private var tiles: [CALayer] = []
    private let painter = Painter()
    private var offset: CGFloat = 0
    private var textWidth: CGFloat = 0

    override var isFlipped: Bool { true }

    override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
        wantsLayer = true
        clipsToBounds = true
        layerContentsRedrawPolicy = .never
        painter.view = self
        strip.delegate = painter
        strip.anchorPoint = .zero
        layer?.addSublayer(strip)
        layoutTiles()
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not supported")
    }

    func setOffset(_ offset: CGFloat) {
        guard offset != self.offset else { return }
        self.offset = offset
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        strip.position = CGPoint(x: -offset, y: 0)
        CATransaction.commit()
    }

    override func layout() {
        super.layout()
        // Wrapped text fills the code area, which follows the viewer's width.
        if content.wrap != nil, textWidth != max(1, bounds.width) { layoutTiles() }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        strip.frame = CGRect(x: -offset, y: 0, width: textWidth, height: bounds.height)
        for tile in tiles { tile.frame.size.height = bounds.height }
        CATransaction.commit()
    }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        matchBackingScale()
    }

    override func viewDidChangeBackingProperties() {
        super.viewDidChangeBackingProperties()
        matchBackingScale()
    }

    private func matchBackingScale() {
        guard let scale = window?.backingScaleFactor else { return }
        for tile in tiles where tile.contentsScale != scale {
            tile.contentsScale = scale
            tile.setNeedsDisplay()
        }
    }

    override func viewDidChangeEffectiveAppearance() {
        super.viewDidChangeEffectiveAppearance()
        tiles.forEach { $0.setNeedsDisplay() }
    }

    /// The tiles are layers this view draws itself, so a redraw of the view does not repaint them.
    func pickyThemeDidChange() {
        tiles.forEach { $0.setNeedsDisplay() }
    }

    /// Code never takes clicks or hovers; the row's cell and the table do.
    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    private func layoutTiles() {
        // Past the last character: the sliver of a selected line break.
        textWidth = content.wrap == nil
            ? ceil(PickyReviewLineGlyphs.drawnWidth(content.text) + PickyReviewMetrics.codeCharacterWidth)
            : max(1, bounds.width)
        let count = max(1, Int((textWidth / Self.tileWidth).rounded(.up)))
        while tiles.count > count { tiles.removeLast().removeFromSuperlayer() }
        while tiles.count < count {
            let tile = CALayer()
            tile.delegate = painter
            tile.anchorPoint = .zero
            tile.needsDisplayOnBoundsChange = true
            tile.contentsScale = window?.backingScaleFactor ?? 2
            strip.addSublayer(tile)
            tiles.append(tile)
        }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        for (index, tile) in tiles.enumerated() {
            let minX = CGFloat(index) * Self.tileWidth
            tile.frame = CGRect(x: minX, y: 0, width: min(Self.tileWidth, textWidth - minX), height: bounds.height)
        }
        strip.frame = CGRect(x: -offset, y: 0, width: textWidth, height: bounds.height)
        CATransaction.commit()
    }

    fileprivate func paint(_ tile: CALayer, in context: CGContext) {
        // Core Animation hands over a context already flipped to top-down
        // when the layer's contents are flipped; flip it otherwise.
        if !tile.contentsAreFlipped() {
            context.translateBy(x: 0, y: tile.bounds.height)
            context.scaleBy(x: 1, y: -1)
        }
        context.translateBy(x: -tile.frame.minX, y: 0)
        NSGraphicsContext.saveGraphicsState()
        defer { NSGraphicsContext.restoreGraphicsState() }
        NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: true)
        // Layers draw outside AppKit's drawing pass; resolve DS colors for this view.
        effectiveAppearance.performAsCurrentDrawingAppearance {
            if let wrap = content.wrap {
                PickyReviewLineWrap.draw(content.text, wrap: wrap, spans: content.spans, emphasis: content.emphasis, highlights: content.highlights, x: 0, font: content.font)
                return
            }
            PickyReviewLineGlyphs.drawCode(
                content.text,
                spans: content.spans,
                emphasis: content.emphasis,
                highlights: content.highlights,
                at: NSPoint(x: 0, y: (tile.bounds.height - PickyReviewMetrics.lineBoxHeight(content.font)) / 2),
                rowHeight: tile.bounds.height
            )
        }
    }

    /// Draws the tiles and keeps Core Animation from animating them.
    private final class Painter: NSObject, CALayerDelegate {
        weak var view: PickyReviewCodeView?

        nonisolated func draw(_ layer: CALayer, in ctx: CGContext) {
            MainActor.assumeIsolated { view?.paint(layer, in: ctx) }
        }

        nonisolated func action(for layer: CALayer, forKey event: String) -> CAAction? {
            NSNull()
        }
    }
}

// MARK: - Viewport

/// A viewer: its scroll view, which scrolls only up and down, and a scroller
/// for the code under it. The scroller looks and behaves like the system's:
/// overlay scrollers appear while scrolling and fade, legacy ones take room
/// and stay.
final class PickyReviewCodeViewport: NSView {
    let scrollView: NSScrollView
    private let codeScroll: PickyReviewCodeScroll
    private let scroller = HoverScroller()
    private var fade: DispatchWorkItem?
    private var isPointerOverScroller = false

    override var isFlipped: Bool { true }

    init(scrollView: NSScrollView, codeScroll: PickyReviewCodeScroll) {
        self.scrollView = scrollView
        self.codeScroll = codeScroll
        super.init(frame: .zero)
        scrollView.hasHorizontalScroller = false
        scrollView.horizontalScrollElasticity = .none
        // Rows the table floats (the sticky file header) never paint past the viewer.
        scrollView.clipsToBounds = true
        clipsToBounds = true
        addSubview(scrollView)
        scroller.controlSize = .regular
        scroller.target = self
        scroller.action = #selector(scrollerMoved)
        scroller.setAccessibilityOrientation(.horizontal)
        scroller.onHoverChange = { [weak self] inside in self?.pointerOverScrollerChanged(inside) }
        addSubview(scroller)
        codeScroll.observe { [weak self] byUser in self?.codeScrollChanged(byUser: byUser) }
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(scrollerStyleChanged), name: NSScroller.preferredScrollerStyleDidChangeNotification, object: nil)
        center.addObserver(self, selector: #selector(liveScrollStarted), name: NSScrollView.willStartLiveScrollNotification, object: scrollView)
        updateScroller()
        // Overlay scrollers appear once the reviewer scrolls.
        if style == .overlay { scroller.alphaValue = 0 }
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not supported")
    }

    private var style: NSScroller.Style { NSScroller.preferredScrollerStyle }
    private var thickness: CGFloat { NSScroller.scrollerWidth(for: .regular, scrollerStyle: style) }
    /// Legacy scrollers sit under the code instead of over it.
    private var reservesRoom: Bool { style == .legacy && codeScroll.maximum > 0 }

    override func layout() {
        super.layout()
        let room = reservesRoom ? thickness : 0
        scrollView.frame = NSRect(x: 0, y: 0, width: bounds.width, height: max(0, bounds.height - room))
        scroller.frame = NSRect(x: 0, y: bounds.height - thickness, width: bounds.width, height: thickness)
    }

    /// An overlay scroller stays while the pointer is on it, like the system's.
    private func pointerOverScrollerChanged(_ inside: Bool) {
        isPointerOverScroller = inside
        if inside { show() } else { scheduleFade() }
    }

    private func codeScrollChanged(byUser: Bool) {
        let reserved = scrollView.frame.height < bounds.height
        updateScroller()
        if reserved != reservesRoom { needsLayout = true }
        if byUser { show() }
    }

    private func updateScroller() {
        let maximum = codeScroll.maximum
        scroller.scrollerStyle = style
        scroller.isHidden = maximum <= 0
        scroller.isEnabled = maximum > 0
        let total = codeScroll.visibleWidth + maximum
        scroller.knobProportion = total > 0 ? codeScroll.visibleWidth / total : 1
        scroller.doubleValue = maximum > 0 ? Double(codeScroll.offset / maximum) : 0
        if style == .legacy { scroller.alphaValue = 1 }
    }

    @objc private func scrollerMoved() {
        let page = codeScroll.visibleWidth * 0.9
        let line = PickyReviewMetrics.codeCharacterWidth * 3
        switch scroller.hitPart {
        case .knob, .knobSlot: codeScroll.setOffset(CGFloat(scroller.doubleValue) * codeScroll.maximum)
        case .decrementPage: codeScroll.setOffset(codeScroll.offset - page)
        case .incrementPage: codeScroll.setOffset(codeScroll.offset + page)
        case .decrementLine: codeScroll.setOffset(codeScroll.offset - line)
        case .incrementLine: codeScroll.setOffset(codeScroll.offset + line)
        default: break
        }
        show()
    }

    @objc private func scrollerStyleChanged() {
        updateScroller()
        needsLayout = true
        if style == .overlay { scheduleFade() }
    }

    /// Scrolling up and down shows that the code also scrolls sideways.
    @objc private func liveScrollStarted() {
        show()
    }

    private func show() {
        guard !scroller.isHidden else { return }
        fade?.cancel()
        scroller.alphaValue = 1
        scheduleFade()
    }

    private func scheduleFade() {
        guard style == .overlay else { return }
        fade?.cancel()
        let work = DispatchWorkItem { [weak self] in
            guard let self, !self.isPointerOverScroller else { return }
            NSAnimationContext.runAnimationGroup { context in
                context.duration = 0.25
                self.scroller.animator().alphaValue = 0
            }
        }
        fade = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.2, execute: work)
    }

    private final class HoverScroller: NSScroller {
        var onHoverChange: ((Bool) -> Void)?
        private var hoverArea: NSTrackingArea?

        override func updateTrackingAreas() {
            super.updateTrackingAreas()
            if let hoverArea { removeTrackingArea(hoverArea) }
            let area = NSTrackingArea(rect: .zero, options: [.mouseEnteredAndExited, .activeInKeyWindow, .inVisibleRect], owner: self)
            addTrackingArea(area)
            hoverArea = area
        }

        override func mouseEntered(with event: NSEvent) {
            super.mouseEntered(with: event)
            onHoverChange?(true)
        }

        override func mouseExited(with event: NSEvent) {
            super.mouseExited(with: event)
            onHoverChange?(false)
        }
    }
}
