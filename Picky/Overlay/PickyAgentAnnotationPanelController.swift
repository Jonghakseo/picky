//
//  PickyAgentAnnotationPanelController.swift
//  Picky
//
//  Agent annotations (the main agent's on-screen drawings) in their own panels.
//
//  The cursor overlay (`OverlayWindow`) uses `sharingType = .none` by default (until
//  "Show overlay in recordings" is on, `PickyOverlayScreenRecordingPolicy`) so its transparent,
//  full-screen window cannot be picked by Screenshot's window mode and saved as a black
//  image. That also hid annotations from every screenshot and recording. These panels keep
//  the default sharing type and are sized to the drawn region only, so annotations show up
//  in user captures while the empty rest of the display is still not a window to pick.
//  They stay `PickyScreenCaptureExcludedWindow`, so Picky's own context capture, scene
//  monitor, and replace-text sampler keep excluding them by window ID.
//

import AppKit
import Combine
import SwiftUI

extension NSWindow.Level {
    /// One step below the cursor overlay: the mascot, bubbles, and the annotation dismiss
    /// control (all at `.pickyCursorOverlay`) stay above the drawings, as before the split.
    static let pickyAgentAnnotationOverlay = NSWindow.Level(rawValue: NSWindow.Level.pickyCursorOverlay.rawValue - 1)
}

/// Pure geometry between an annotation view's screen-local drawn bounds and its panel.
enum PickyAgentAnnotationPanelGeometry {
    /// Panel frame in global AppKit coordinates (bottom-left origin) for `localBounds`,
    /// given in the display's SwiftUI coordinates (top-left origin).
    static func panelFrame(localBounds: CGRect, screenFrame: CGRect) -> CGRect {
        CGRect(
            x: screenFrame.minX + localBounds.minX,
            y: screenFrame.maxY - localBounds.maxY,
            width: localBounds.width,
            height: localBounds.height
        )
    }

    /// Frame of the display-sized hosting view inside the panel's (non-flipped) content view,
    /// so every annotation lands on the same screen point it had in the full-screen overlay.
    static func hostingFrame(localBounds: CGRect, screenFrame: CGRect) -> CGRect {
        CGRect(
            x: -localBounds.minX,
            y: -(screenFrame.height - localBounds.maxY),
            width: screenFrame.width,
            height: screenFrame.height
        )
    }
}

private final class PickyAgentAnnotationPanel: PickySecureSurfacePanel, PickyScreenCaptureExcludedWindow {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

@MainActor
final class PickyAgentAnnotationPanelController {
    private struct ScreenPanel {
        let screenFrame: CGRect
        let panel: PickyAgentAnnotationPanel
        let hostingView: NSHostingView<LocalizedHostingRoot<PickyAgentAnnotationOverlayView>>
    }

    private var screenPanels: [ScreenPanel] = []
    private var annotations: [PickyAgentAnnotation] = []
    private var annotationsObservation: AnyCancellable?

    /// Builds one panel per display and follows `companionManager.agentAnnotations`.
    func show(onScreens screens: [NSScreen], companionManager: CompanionManager) {
        removePanels()
        screenPanels = screens.map(makeScreenPanel(on:))
        annotationsObservation = companionManager.$agentAnnotations
            .removeDuplicates()
            .sink { [weak self] annotations in
                self?.apply(annotations)
            }
    }

    func hide() {
        annotationsObservation?.cancel()
        annotationsObservation = nil
        removePanels()
        annotations = []
    }

    /// Fades the visible panels with the cursor overlay, then removes them.
    func fadeOutAndHide(duration: TimeInterval) {
        annotationsObservation?.cancel()
        annotationsObservation = nil
        let panelsToFade = screenPanels.map(\.panel).filter(\.isVisible)
        let panelsToClose = screenPanels.map(\.panel).filter { !$0.isVisible }
        screenPanels.removeAll()
        annotations = []
        for panel in panelsToClose {
            panel.orderOut(nil)
            panel.contentView = nil
        }
        guard !panelsToFade.isEmpty else { return }
        NSAnimationContext.runAnimationGroup({ context in
            context.duration = duration
            context.timingFunction = CAMediaTimingFunction(name: .easeIn)
            for panel in panelsToFade {
                panel.animator().alphaValue = 0
            }
        }, completionHandler: {
            for panel in panelsToFade {
                panel.orderOut(nil)
                panel.contentView = nil
            }
        })
    }

    private func apply(_ annotations: [PickyAgentAnnotation]) {
        self.annotations = annotations
        for screenPanel in screenPanels {
            layout(screenPanel)
        }
    }

    private func layout(_ screenPanel: ScreenPanel) {
        let view = PickyAgentAnnotationOverlayView(screenFrame: screenPanel.screenFrame, annotations: annotations)
        guard let localBounds = view.drawnBounds else {
            if screenPanel.panel.isVisible {
                screenPanel.panel.orderOut(nil)
            }
            return
        }
        screenPanel.hostingView.rootView = LocalizedHostingRoot { view }
        // Resize the panel first: its content view follows the window, and the hosting view
        // (no autoresizing mask) is then placed against the final content bounds.
        screenPanel.panel.setFrame(
            PickyAgentAnnotationPanelGeometry.panelFrame(localBounds: localBounds, screenFrame: screenPanel.screenFrame),
            display: false
        )
        screenPanel.hostingView.frame = PickyAgentAnnotationPanelGeometry.hostingFrame(
            localBounds: localBounds,
            screenFrame: screenPanel.screenFrame
        )
        if !screenPanel.panel.isVisible {
            screenPanel.panel.orderFrontRegardless()
        }
    }

    private func makeScreenPanel(on screen: NSScreen) -> ScreenPanel {
        let panel = PickyAgentAnnotationPanel(
            contentRect: screen.frame,
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: true
        )
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = false
        panel.level = .pickyAgentAnnotationOverlay
        panel.ignoresMouseEvents = true
        panel.hidesOnDeactivate = false
        panel.isExcludedFromWindowsMenu = true
        panel.isReleasedWhenClosed = false
        panel.collectionBehavior = [.canJoinAllSpaces, .stationary, .fullScreenAuxiliary]
        // `sharingType` stays at its default on purpose: annotations belong in user captures.

        let hostingView = NSHostingView(rootView: LocalizedHostingRoot {
            PickyAgentAnnotationOverlayView(screenFrame: screen.frame, annotations: [])
        })
        hostingView.sizingOptions = []
        let container = NSView(frame: NSRect(origin: .zero, size: screen.frame.size))
        container.addSubview(hostingView)
        panel.contentView = container
        return ScreenPanel(screenFrame: screen.frame, panel: panel, hostingView: hostingView)
    }

    private func removePanels() {
        for screenPanel in screenPanels {
            screenPanel.panel.orderOut(nil)
            screenPanel.panel.contentView = nil
        }
        screenPanels.removeAll()
    }
}
