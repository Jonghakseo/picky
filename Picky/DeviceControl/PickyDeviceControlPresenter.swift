//
//  PickyDeviceControlPresenter.swift
//  Picky
//
//  What the user sees while a device control run is active (design 8.5): the existing cursor
//  activity chip ("<app> operating", n/m) and the guide-mode target ring flashed on the element
//  an input step is about to act on. The mascot does not fly in this step.
//

import AppKit
import SwiftUI

/// The chip's content while a run is active.
struct PickyDeviceControlActivity: Equatable {
    var appName: String?
    var step: Int
    var total: Int

    var chipModel: PickyMainActivityChipModel {
        PickyMainActivityChipModel(
            category: .normal,
            label: appName.map { L10n.t("deviceControl.activity.operating", $0) } ?? L10n.t("deviceControl.activity.operatingGeneric"),
            detail: "\(step)/\(total)",
            isRunning: true
        )
    }
}

private final class PickyDeviceControlRingWindow: PickySecureSurfacePanel, PickyScreenCaptureExcludedWindow {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }

    init(frame: CGRect) {
        super.init(contentRect: frame, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        isOpaque = false
        backgroundColor = .clear
        level = .pickyCursorOverlay
        ignoresMouseEvents = true
        hasShadow = false
        hidesOnDeactivate = false
        isReleasedWhenClosed = false
        sharingType = .none
        collectionBehavior = [.canJoinAllSpaces, .stationary, .fullScreenAuxiliary]
        let hosting = NSHostingView(rootView: PickyGuideTargetRing())
        hosting.frame = CGRect(origin: .zero, size: frame.size)
        contentView = hosting
    }
}

@MainActor
final class PickyDeviceControlPresenter: PickyDeviceControlPresenting {
    static let ringDuration: Duration = .milliseconds(700)

    private let activity: PickyMainAgentActivityStore
    private var ringWindow: NSWindow?
    private var ringTask: Task<Void, Never>?

    init(activity: PickyMainAgentActivityStore) {
        self.activity = activity
    }

    func runStarted(appName: String?, totalSteps: Int) {
        activity.setDeviceControl(PickyDeviceControlActivity(appName: appName, step: 0, total: totalSteps))
    }

    func stepStarted(number: Int, total: Int, appName: String?) {
        let name = appName ?? activity.deviceControl?.appName
        activity.setDeviceControl(PickyDeviceControlActivity(appName: name, step: number, total: total))
    }

    func runEnded() {
        activity.setDeviceControl(nil)
        hideRing()
    }

    /// AX frames use global display coordinates with the origin at the top-left of the primary
    /// display; AppKit windows use the bottom-left origin.
    nonisolated static func appKitRect(forGlobalFrame frame: CGRect, primaryScreenHeight: CGFloat) -> CGRect {
        CGRect(x: frame.minX, y: primaryScreenHeight - frame.maxY, width: frame.width, height: frame.height)
    }

    func highlight(frame: CGRect) {
        guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects, frame.width > 0, frame.height > 0,
              let primary = NSScreen.screens.first else { return }
        hideRing()
        let target = Self.appKitRect(forGlobalFrame: frame, primaryScreenHeight: primary.frame.height)
        let window = PickyDeviceControlRingWindow(frame: PickyGuideTargetGeometry.ringRect(for: target))
        window.orderFrontRegardless()
        ringWindow = window
        ringTask = Task { @MainActor [weak self] in
            try? await Task.sleep(for: Self.ringDuration)
            guard !Task.isCancelled else { return }
            self?.hideRing()
        }
    }

    private func hideRing() {
        ringTask?.cancel()
        ringTask = nil
        ringWindow?.orderOut(nil)
        ringWindow = nil
    }
}
