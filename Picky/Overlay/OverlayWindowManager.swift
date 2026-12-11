//
//  OverlayWindowManager.swift
//  Picky
//
//  Multi-display overlay window lifecycle.
//

import AppKit
import Combine
import SwiftUI

// Manager for overlay windows — creates one per screen so the cursor
// buddy seamlessly follows the cursor across multiple monitors.
@MainActor
class OverlayWindowManager {
    private struct AnnotationDismissPresentation: Equatable {
        let annotations: [PickyAgentAnnotation]
        let isPresented: Bool
    }

    private var overlayWindows: [OverlayWindow] = []
    private weak var currentCompanionManager: CompanionManager?
    private var screenParametersObserver: NSObjectProtocol?
    private var screenRecordingSettingObserver: NSObjectProtocol?
    private var annotationDismissObservation: AnyCancellable?
    private let annotationDismissPanelController = PickyAnnotationDismissPanelController()
    private let captureContextControlPanelController = PickyCaptureContextPanelController()
    private let agentAnnotationPanelController = PickyAgentAnnotationPanelController()
    private let appearanceFollower = PickyWindowAppearanceFollower()

    /// The reply card, the activity card, and the waiting dots are drawn in these windows with
    /// Picky's surface colors, so the windows take Picky's light or dark mode, not the system's.
    func followAppearance(of store: PickyAppearanceStore) {
        appearanceFollower.follow(store) { [weak self] in self?.overlayWindows ?? [] }
    }

    func showOverlay(onScreens screens: [NSScreen], companionManager: CompanionManager) {
        // Rebinding can happen after display reconstruction; discard any panel whose
        // button closure still references the previous manager before observing again.
        annotationDismissPanelController.dismiss()
        currentCompanionManager = companionManager
        companionManager.updateScreenContextFocusedDisplayID(
            screens.first(where: { $0.frame.contains(NSEvent.mouseLocation) })?.pickyDisplayID
        )
        startScreenParametersObserverIfNeeded()
        rebuildOverlayWindows(onScreens: screens, companionManager: companionManager)
        startAnnotationDismissObservation(companionManager)
        captureContextControlPanelController.bind(to: companionManager)
    }

    func hideOverlay() {
        stopScreenParametersObserver()
        stopAnnotationDismissObservation()
        annotationDismissPanelController.dismiss()
        captureContextControlPanelController.unbind()
        currentCompanionManager = nil
        removeOverlayWindows()
    }

    /// Fades out overlay windows over `duration` seconds, then removes them.
    func fadeOutAndHideOverlay(duration: TimeInterval = 0.4) {
        stopScreenParametersObserver()
        stopAnnotationDismissObservation()
        annotationDismissPanelController.dismiss()
        captureContextControlPanelController.unbind()
        agentAnnotationPanelController.fadeOutAndHide(duration: duration)
        currentCompanionManager = nil

        let windowsToFade = overlayWindows
        overlayWindows.removeAll()

        NSAnimationContext.runAnimationGroup({ context in
            context.duration = duration
            context.timingFunction = CAMediaTimingFunction(name: .easeIn)
            for window in windowsToFade {
                window.animator().alphaValue = 0
            }
        }, completionHandler: {
            for window in windowsToFade {
                window.orderOut(nil)
                window.contentView = nil
            }
        })
    }

    private func rebuildOverlayWindows(onScreens screens: [NSScreen], companionManager: CompanionManager) {
        removeOverlayWindows()

        // Create one overlay window per screen
        for screen in screens {
            let window = OverlayWindow(screen: screen)
            appearanceFollower.apply(to: window)

            let contentView = BlueCursorView(
                screenFrame: screen.frame,
                displayID: screen.pickyDisplayID ?? 0,
                companionManager: companionManager
            )

            let hostingView = NSHostingView(rootView: LocalizedHostingRoot { contentView })
            hostingView.frame = PickyOverlayGeometry.overlayContentFrame(for: screen.frame)
            window.contentView = hostingView

            overlayWindows.append(window)
            window.orderFrontRegardless()
        }
        agentAnnotationPanelController.show(onScreens: screens, companionManager: companionManager)
    }

    private func removeOverlayWindows() {
        agentAnnotationPanelController.hide()
        for window in overlayWindows {
            window.orderOut(nil)
            window.contentView = nil
        }
        overlayWindows.removeAll()
    }

    private func startAnnotationDismissObservation(_ companionManager: CompanionManager) {
        stopAnnotationDismissObservation()
        annotationDismissObservation = companionManager.$agentAnnotations
            .combineLatest(companionManager.$showsAgentAnnotationDismissControl)
            .map { annotations, isPresented in
                AnnotationDismissPresentation(annotations: annotations, isPresented: isPresented)
            }
            .removeDuplicates()
            .sink { [weak self, weak companionManager] presentation in
                guard let self, let companionManager else { return }
                self.annotationDismissPanelController.update(
                    annotations: presentation.annotations,
                    isPresented: presentation.isPresented,
                    screens: NSScreen.screens,
                    onDismiss: { [weak companionManager] in
                        companionManager?.dismissAgentAnnotations()
                    }
                )
            }
    }

    private func refreshAnnotationDismissPanels(for companionManager: CompanionManager) {
        annotationDismissPanelController.update(
            annotations: companionManager.agentAnnotations,
            isPresented: companionManager.showsAgentAnnotationDismissControl,
            screens: NSScreen.screens,
            onDismiss: { [weak companionManager] in
                companionManager?.dismissAgentAnnotations()
            }
        )
    }

    private func stopAnnotationDismissObservation() {
        annotationDismissObservation?.cancel()
        annotationDismissObservation = nil
    }

    private func startScreenParametersObserverIfNeeded() {
        guard screenParametersObserver == nil else { return }
        // Without Screen Recording permission macOS keeps an open `.none` window out of recordings
        // when the setting turns on, while a new window follows it; rebuild the overlay then.
        screenRecordingSettingObserver = NotificationCenter.default.addObserver(
            forName: .pickyOverlayScreenRecordingDidChange,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self, let companionManager = self.currentCompanionManager,
                      self.overlayWindows.contains(where: PickyOverlayScreenRecordingPolicy.needsRecreation) else { return }
                self.rebuildOverlayWindows(onScreens: NSScreen.screens, companionManager: companionManager)
                self.captureContextControlPanelController.refreshScreens(NSScreen.screens)
            }
        }
        screenParametersObserver = NotificationCenter.default.addObserver(
            forName: NSApplication.didChangeScreenParametersNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self, let companionManager = self.currentCompanionManager else { return }
                self.rebuildOverlayWindows(onScreens: NSScreen.screens, companionManager: companionManager)
                self.refreshAnnotationDismissPanels(for: companionManager)
                self.captureContextControlPanelController.refreshScreens(NSScreen.screens)
            }
        }
    }

    private func stopScreenParametersObserver() {
        if let screenParametersObserver {
            NotificationCenter.default.removeObserver(screenParametersObserver)
        }
        if let screenRecordingSettingObserver {
            NotificationCenter.default.removeObserver(screenRecordingSettingObserver)
        }
        screenParametersObserver = nil
        screenRecordingSettingObserver = nil
    }
}
