//
//  PickyPermissionGuidePresenter.swift
//  Picky
//
//  The guide's windows: the panel on System Settings, and the card that flies to it and back.
//

import AppKit
import QuartzCore
import SwiftUI

@MainActor
final class PickyPermissionGuidePresenter: PickyPermissionGuidePresenting {
    private static let floatingInset: CGFloat = 40

    private var panel: PickyPermissionGuidePanel?
    private var model: PickyPermissionGuideModel?
    private weak var row: PickyPermissionRowAnchorView?
    private var rowPicture: NSImage?
    private let flight = PickyPermissionCardFlight()

    var visibleWindowNumber: Int? { panel?.isVisible == true ? panel?.windowNumber : nil }
    var panelSize: CGSize { panel?.frame.size ?? .zero }

    func prepare(_ permission: PickyGuidedPermission, model: PickyPermissionGuideModel) {
        flight.cancel()
        panel?.close()
        row = PickyPermissionRowAnchorView.visible(permission)
        rowPicture = row?.picture
        self.model = model
        panel = PickyPermissionGuidePanel(
            rootView: PickyPermissionGuideView(model: model).environment(\.pickyAppFontScale, row?.fontScale ?? 1),
            appearance: row?.window?.effectiveAppearance
        )
    }

    func present(at frame: @escaping () -> CGRect, completion: @escaping () -> Void) {
        let landed = { [weak self] in
            completion()
            self?.announce()
        }
        guard let panel, let content = panel.contentView, let origin = row?.screenFrame, let rowPicture else { return landed() }
        content.layoutSubtreeIfNeeded()
        flight.run(from: origin, picture: rowPicture, to: frame, landing: content.pickySnapshot(of: content.bounds), completion: landed)
    }

    func move(to frame: CGRect) { panel?.setFrameOrigin(frame.origin) }

    /// A normal-level window right on top of System Settings: another app that covers System
    /// Settings covers the panel too, and its sheets stay in front.
    func order(above windowNumber: Int) {
        panel?.level = .normal
        panel?.order(.above, relativeTo: windowNumber)
    }

    func hide() { panel?.orderOut(nil) }

    func float() {
        guard let panel else { return }
        // The detached message and its button change the height.
        panel.contentView?.layoutSubtreeIfNeeded()
        if let size = panel.contentView?.fittingSize { panel.setContentSize(size) }
        let screen = (row?.window?.screen ?? NSScreen.main)?.visibleFrame ?? .zero
        panel.level = .floating
        panel.setFrameOrigin(CGPoint(x: screen.midX - panel.frame.width / 2, y: screen.minY + Self.floatingInset))
        panel.orderFrontRegardless()
        announce()
    }

    func finish(returnsToPicky: Bool, onReturn: @escaping () -> Void) {
        flight.cancel()
        let origin = panel?.isVisible == true ? panel?.frame : nil
        let picture = panel?.contentView.flatMap { $0.pickySnapshot(of: $0.bounds) }
        panel?.close()
        panel = nil
        model = nil
        if returnsToPicky, let window = row?.window {
            NSApp.activate(ignoringOtherApps: true)
            window.makeKeyAndOrderFront(nil)
        }
        // The row is already back, in its new state, when the card fades out over it.
        onReturn()
        guard let origin, let picture, let row, row.screenFrame != nil else { return }
        flight.run(from: origin, picture: picture, to: { [weak row] in row?.screenFrame ?? origin }, landing: nil, completion: {})
    }

    /// The panel never takes focus, so VoiceOver would not notice it.
    private func announce() {
        guard let message = model?.message else { return }
        NSAccessibility.post(
            element: NSApp as Any, notification: .announcementRequested,
            userInfo: [.announcement: message, .priority: NSAccessibilityPriorityLevel.high.rawValue]
        )
    }
}

/// Moves a picture between two places on any displays. With separate Spaces a window shows on one
/// display only, so each display gets a click-through overlay and all of them draw the same card.
@MainActor
private final class PickyPermissionCardFlight: NSObject {
    private struct Overlay {
        let window: NSWindow
        let card = CALayer()
        let source = CALayer()
        let landing = CALayer()
    }

    private static let duration: CFTimeInterval = 0.7
    private var overlays: [Overlay] = []
    private var link: CADisplayLink?
    private var startedAt: CFTimeInterval = 0
    private var origin = CGRect.zero
    private var destination: () -> CGRect = { .zero }
    private var completion: () -> Void = {}
    private var fadesOut = false

    /// Without `landing` the card fades out over what is already at the destination.
    func run(from: CGRect, picture: NSImage, to: @escaping () -> CGRect, landing: NSImage?, completion: @escaping () -> Void) {
        cancel()
        guard !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion, !NSScreen.screens.isEmpty else { return completion() }
        origin = from
        destination = to
        fadesOut = landing == nil
        self.completion = completion
        overlays = NSScreen.screens.map { Self.overlay(on: $0, picture: picture, landing: landing) }
        startedAt = CACurrentMediaTime()
        render(0)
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
            render(1)
            completion()
            cancel()
            return
        }
        render(Self.spring(elapsed))
    }

    /// Slightly under-damped, settled within `duration`.
    private static func spring(_ time: Double) -> Double {
        let damping = 0.86, frequency = 2 * Double.pi / 0.5
        let damped = frequency * (1 - damping * damping).squareRoot()
        return 1 - exp(-damping * frequency * time) * (cos(damped * time) + damping * frequency / damped * sin(damped * time))
    }

    private func render(_ progress: CGFloat) {
        let target = destination()
        func mix(_ start: CGFloat, _ end: CGFloat) -> CGFloat { start + (end - start) * progress }
        let size = CGSize(width: mix(origin.width, target.width), height: mix(origin.height, target.height))
        let distance = hypot(target.midX - origin.midX, target.midY - origin.midY)
        let lift = sin(.pi * min(max(progress, 0), 1)) * min(60, distance * 0.12)
        let center = CGPoint(x: mix(origin.midX, target.midX), y: mix(origin.midY, target.midY) + lift)
        let blend = Float(min(max((progress - 0.35) / 0.4, 0), 1))
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        for overlay in overlays {
            let screen = overlay.window.frame.origin
            overlay.card.frame = CGRect(
                x: center.x - size.width / 2 - screen.x, y: center.y - size.height / 2 - screen.y, width: size.width, height: size.height
            )
            overlay.source.frame = overlay.card.bounds
            overlay.landing.frame = overlay.card.bounds
            overlay.landing.opacity = blend
            if fadesOut { overlay.card.opacity = 1 - blend }
        }
        CATransaction.commit()
    }

    private static func overlay(on screen: NSScreen, picture: NSImage, landing: NSImage?) -> Overlay {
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
        let overlay = Overlay(window: window)
        for (layer, image) in [(overlay.source, picture), (overlay.landing, landing)] {
            layer.contents = image?.layerContents(forContentsScale: screen.backingScaleFactor)
            layer.contentsGravity = .resize
            layer.cornerRadius = PickyHubTheme.Radius.card
            layer.masksToBounds = true
            overlay.card.addSublayer(layer)
        }
        overlay.card.shadowOpacity = 0.28
        overlay.card.shadowRadius = PickyHubTheme.Shadow.modalRadius / 2
        overlay.card.shadowOffset = CGSize(width: 0, height: -PickyHubTheme.Shadow.subtleY)
        view.layer?.addSublayer(overlay.card)
        return overlay
    }
}
