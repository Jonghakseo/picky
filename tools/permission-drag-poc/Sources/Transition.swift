import AppKit
import QuartzCore

/// Flies a card between the app window and System Settings. A window shows on one display only when
/// displays have separate Spaces, so every display gets its own click-through overlay and all of
/// them draw the same card in global coordinates.
@MainActor
final class CardTransition: NSObject {
    private struct Overlay {
        let window: NSWindow
        let card: CALayer
        let source: CALayer
        let destination: CALayer
    }

    private static let duration: CFTimeInterval = 0.7
    private var overlays: [Overlay] = []
    private var link: CADisplayLink?
    private var startedAt: CFTimeInterval = 0
    private var from = CGRect.zero
    private var to: () -> CGRect = { .zero }
    private var completion: () -> Void = {}

    /// `to` is read on every frame, so the card still lands if the settings window moves meanwhile.
    func run(from: CGRect, fromImage: NSImage, to: @escaping () -> CGRect, toImage: NSImage, completion: @escaping () -> Void) {
        cancel()
        guard !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion, !NSScreen.screens.isEmpty else { return completion() }
        self.from = from
        self.to = to
        self.completion = completion
        overlays = NSScreen.screens.map { Self.overlay(on: $0, source: fromImage, destination: toImage) }
        startedAt = CACurrentMediaTime()
        render(progress: 0)
        overlays.forEach { $0.window.orderFrontRegardless() }
        link = overlays[0].window.contentView?.displayLink(target: self, selector: #selector(tick))
        link?.add(to: .main, forMode: .common)
    }

    func cancel() {
        link?.invalidate()
        link = nil
        overlays.forEach { $0.window.close() }
        overlays = []
    }

    @objc private func tick() {
        let elapsed = CACurrentMediaTime() - startedAt
        guard elapsed < Self.duration else {
            let completion = completion
            render(progress: 1)
            completion()
            cancel()
            return
        }
        render(progress: Self.spring(elapsed))
    }

    /// A slightly under-damped spring, settled within `duration`.
    private static func spring(_ time: Double) -> Double {
        let damping = 0.86, frequency = 2 * Double.pi / 0.5
        let damped = frequency * (1 - damping * damping).squareRoot()
        return 1 - exp(-damping * frequency * time) * (cos(damped * time) + damping * frequency / damped * sin(damped * time))
    }

    private func render(progress: Double) {
        let target = to()
        let p = CGFloat(progress)
        let lift = sin(.pi * min(max(p, 0), 1)) * min(60, hypot(target.midX - from.midX, target.midY - from.midY) * 0.12)
        let size = CGSize(width: from.width + (target.width - from.width) * p, height: from.height + (target.height - from.height) * p)
        let center = CGPoint(x: from.midX + (target.midX - from.midX) * p, y: from.midY + (target.midY - from.midY) * p + lift)
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        for overlay in overlays {
            let origin = overlay.window.frame.origin
            overlay.card.frame = CGRect(
                x: center.x - size.width / 2 - origin.x, y: center.y - size.height / 2 - origin.y,
                width: size.width, height: size.height
            )
            overlay.source.frame = overlay.card.bounds
            overlay.destination.frame = overlay.card.bounds
            overlay.destination.opacity = Float(min(max((p - 0.35) / 0.4, 0), 1))
        }
        CATransaction.commit()
    }

    private static func overlay(on screen: NSScreen, source: NSImage, destination: NSImage) -> Overlay {
        let window = NSWindow(contentRect: screen.frame, styleMask: .borderless, backing: .buffered, defer: false)
        window.setFrame(screen.frame, display: false)
        window.isOpaque = false
        window.backgroundColor = .clear
        window.ignoresMouseEvents = true
        window.isReleasedWhenClosed = false
        window.level = .floating
        window.animationBehavior = .none
        window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
        let view = NSView(frame: CGRect(origin: .zero, size: screen.frame.size))
        view.wantsLayer = true
        window.contentView = view
        let card = CALayer()
        card.shadowOpacity = 0.3
        card.shadowRadius = 18
        card.shadowOffset = CGSize(width: 0, height: -6)
        let layers = [source, destination].map { image in
            let layer = CALayer()
            layer.contents = image.layerContents(forContentsScale: screen.backingScaleFactor)
            layer.contentsGravity = .resize
            layer.cornerRadius = 14
            layer.masksToBounds = true
            card.addSublayer(layer)
            return layer
        }
        view.layer?.addSublayer(card)
        return Overlay(window: window, card: card, source: layers[0], destination: layers[1])
    }
}
