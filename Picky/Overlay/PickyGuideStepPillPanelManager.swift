//
//  PickyGuideStepPillPanelManager.swift
//  Picky
//
//  Hosts the guide pill (Done and Stop guide) in its own non-activating panel, separate from the
//  click-through cursor overlay, like `PickyMainCancelPillPanelManager`. The panel is excluded from
//  screen capture, so the follow-up screenshot never shows it.
//

import AppKit
import SwiftUI

private final class PickyGuideStepPillPanel: PickySecureSurfacePanel, PickyScreenRecordingOverlayWindow {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

/// Keeps the panel click-through except where SwiftUI renders the pill or its hint.
private final class PickyGuideStepPillHostingView: NSHostingView<LocalizedHostingRoot<PickyGuideStepPillView>> {
    private let hitRegion: () -> CGRect

    required init(rootView: LocalizedHostingRoot<PickyGuideStepPillView>) {
        self.hitRegion = { .null }
        super.init(rootView: rootView)
    }

    init(rootView: LocalizedHostingRoot<PickyGuideStepPillView>, hitRegion: @escaping () -> CGRect) {
        self.hitRegion = hitRegion
        super.init(rootView: rootView)
    }

    @MainActor required dynamic init?(coder: NSCoder) {
        nil
    }

    override func hitTest(_ point: NSPoint) -> NSView? {
        let region = hitRegion()
        // No rendered content yet: nothing to press.
        guard !region.isNull else { return nil }
        let appKitRegion = NSRect(
            x: region.minX,
            y: bounds.height - region.maxY,
            width: region.width,
            height: region.height
        )
        guard appKitRegion.contains(point) else { return nil }
        return super.hitTest(point)
    }
}

@MainActor
final class PickyGuideStepPillPanelManager {
    private static let panelSize = CGSize(width: 360, height: 90)

    private let viewModel = PickyGuideStepPillViewModel()
    private var panel: PickyGuideStepPillPanel?
    /// Invalidates an in-flight fade-out when the pill is shown again before it completes.
    private var dismissGeneration = 0

    var onDone: () -> Void = {}
    var onStop: () -> Void = {}
    /// The main cancel pill's visible content in global screen points, nil while that pill is hidden.
    var cancelPillContentFrame: () -> CGRect? = { nil }

    /// Whether `window` is this pill's panel, so click monitors can leave presses on it alone.
    func owns(_ window: NSWindow?) -> Bool {
        guard let window, let panel else { return false }
        return window === panel
    }

    /// Shows the pill for `presentation`, or hides it when nil (no guide is running).
    func update(_ presentation: PickyGuidePillPresentation?) {
        guard let presentation else {
            dismiss()
            return
        }
        if viewModel.presentation != presentation { viewModel.presentation = presentation }
        present()
    }

    /// Moves a visible pill, e.g. after the main cancel pill appeared or went away.
    func repositionIfVisible() {
        guard panel?.isVisible == true else { return }
        position()
    }

    func dismiss() {
        dismissGeneration += 1
        let generation = dismissGeneration
        guard let panel, panel.isVisible else {
            panel?.orderOut(nil)
            return
        }
        let complete: @Sendable () -> Void = { [weak self, weak panel] in
            Task { @MainActor [weak self, weak panel] in
                guard let self, self.dismissGeneration == generation else { return }
                panel?.orderOut(nil)
                panel?.alphaValue = 1
            }
        }
        if NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
            complete()
        } else {
            NSAnimationContext.runAnimationGroup({ context in
                context.duration = 0.2
                panel.animator().alphaValue = 0
            }, completionHandler: complete)
        }
    }

    private func present() {
        // Unit tests never put windows on the desktop.
        guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return }
        dismissGeneration += 1
        if PickyOverlayScreenRecordingPolicy.shouldReplaceHiddenPanel(panel) { panel?.contentView = nil; panel = nil }
        if panel == nil { createPanel() }
        position()
        guard let panel else { return }
        let wasHidden = !panel.isVisible
        if wasHidden, !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
            panel.alphaValue = 0
            panel.orderFrontRegardless()
            NSAnimationContext.runAnimationGroup { context in
                context.duration = 0.15
                panel.animator().alphaValue = 1
            }
        } else {
            panel.alphaValue = 1
            panel.orderFrontRegardless()
        }
    }

    private func createPanel() {
        let view = PickyGuideStepPillView(
            viewModel: viewModel,
            onDone: { [weak self] in self?.onDone() },
            onStop: { [weak self] in self?.onStop() }
        )
        let host = PickyGuideStepPillHostingView(
            rootView: LocalizedHostingRoot { view },
            hitRegion: { [weak viewModel] in viewModel?.visibleContentFrame ?? .null }
        )
        host.frame = NSRect(origin: .zero, size: Self.panelSize)

        let panel = PickyGuideStepPillPanel(
            contentRect: host.frame,
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        panel.isFloatingPanel = true
        panel.level = .pickyCursorOverlay
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = false
        panel.hidesOnDeactivate = false
        panel.isExcludedFromWindowsMenu = true
        panel.isReleasedWhenClosed = false
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
        panel.isMovableByWindowBackground = false
        panel.titleVisibility = .hidden
        panel.titlebarAppearsTransparent = true
        panel.sharingType = PickyOverlayScreenRecordingPolicy.currentSharingType
        panel.contentView = host
        self.panel = panel
    }

    private func position() {
        guard let panel else { return }
        let screen = NSScreen.screens.first(where: { $0.frame.contains(NSEvent.mouseLocation) }) ?? NSScreen.main
        guard let screen else { return }
        let frame = PickyGuideStepPillPolicy.panelFrame(
            panelSize: Self.panelSize,
            screenFrame: screen.frame,
            topInset: PickyMainCancelPillPanelManager.topInset,
            cancelPillContentFrame: cancelPillContentFrame()
        )
        if panel.frame != frame { panel.setFrame(frame, display: true) }
    }
}
