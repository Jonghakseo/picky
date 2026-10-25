//
//  PickyDeviceControlPresenter.swift
//  Picky
//
//  What the user sees while a device control run is active (design 8.5, plan section 5): the
//  cursor activity chip ("<app> operating", n/m), the guide-mode target ring on the element an
//  input step acts on, and the mascot. The mascot flies to the element, lands at the ring's
//  bottom-right (the guide buddy anchor), presses, and the executor then dispatches the action.
//  A success spreads a ripple from the element, a failure shakes the mascot's head.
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

/// What the presenter reads from the outside world; tests replace it.
struct PickyDeviceControlPresenterEnvironment {
    /// False in unit tests and other places that must not draw on the user's screen.
    var isEnabled: @MainActor () -> Bool = { PickyRuntimeEnvironment.allowsUserEnvironmentEffects }
    /// Display frames in AppKit coordinates; the first is the primary display.
    var screenFrames: @MainActor () -> [CGRect] = { NSScreen.screens.map(\.frame) }
    /// Frames (AX coordinates) of the windows above a window; nil when that window is not on screen.
    var occluders: @MainActor (Int) -> [CGRect]? = { PickyDeviceControlWindowOccluders.framesAbove(windowID: $0) }
    var reduceMotion: @MainActor () -> Bool = { NSWorkspace.shared.accessibilityDisplayShouldReduceMotion }
    /// Draws the ring around an element (global AppKit coordinates); nil draws nothing.
    var makeRing: @MainActor (CGRect) -> PickyDeviceControlRingShowing? = { PickyDeviceControlRingController(around: $0) }
    /// `approach` never takes longer than this from its call, landing and press included.
    var approachBound: Duration = .seconds(2)
    /// How long the mascot stays pressed before the action is dispatched (motion.fast).
    var pressDuration: Duration = .milliseconds(150)
    /// How long the ring fades after a step (motion.slow family).
    var ringFade: Duration = .milliseconds(450)
    /// The ring is hidden at the latest this long after it appeared, in case the step never reports its end.
    var ringHoldLimit: Duration = .seconds(6)
    var sleep: (Duration) async throws -> Void = { try await Task.sleep(for: $0) }
}

@MainActor
final class PickyDeviceControlPresenter: PickyDeviceControlPresenting {
    private let activity: PickyMainAgentActivityStore
    private let mascot: PickyDeviceControlMascotBridge
    private let environment: PickyDeviceControlPresenterEnvironment

    private var ring: PickyDeviceControlRingShowing?
    private var ringTask: Task<Void, Never>?
    private var ringIsFading = false
    /// The current step has shown a target (a ring, a mascot flight, or both).
    private var stepHasApproach = false
    /// A ripple or a shake is still playing, so the mascot should not leave yet.
    private var effectIsPlaying = false

    init(
        activity: PickyMainAgentActivityStore,
        mascot: PickyDeviceControlMascotBridge,
        environment: PickyDeviceControlPresenterEnvironment = PickyDeviceControlPresenterEnvironment()
    ) {
        self.activity = activity
        self.mascot = mascot
        self.environment = environment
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
        stepHasApproach = false
        if !ringIsFading { hideRing() }
        guard let pointerID = mascot.pointerID else { return }
        guard effectIsPlaying else {
            mascot.release(ifHolding: pointerID)
            return
        }
        // Let the last ripple or shake play out before the mascot goes back to the cursor.
        let settle = environment.ringFade
        let sleep = environment.sleep
        Task { @MainActor [mascot] in
            try? await sleep(settle)
            mascot.release(ifHolding: pointerID)
        }
    }

    /// AX frames use global display coordinates with the origin at the top-left of the primary
    /// display; AppKit windows use the bottom-left origin.
    nonisolated static func appKitRect(forGlobalFrame frame: CGRect, primaryScreenHeight: CGFloat) -> CGRect {
        CGRect(x: frame.minX, y: primaryScreenHeight - frame.maxY, width: frame.width, height: frame.height)
    }

    func approach(_ target: PickyDeviceControlMascotTarget) async {
        hideRing()
        stepHasApproach = false
        effectIsPlaying = false
        guard environment.isEnabled(), !Task.isCancelled else { return }
        let screens = environment.screenFrames()
        guard let primaryHeight = screens.first?.height else { return }
        // AX coordinates and AppKit coordinates differ only by this flip, and the flip is its own inverse.
        let flip = { (rect: CGRect) in Self.appKitRect(forGlobalFrame: rect, primaryScreenHeight: primaryHeight) }
        var occluders: [CGRect] = []
        if let windowID = target.windowID {
            guard let above = environment.occluders(windowID) else { return }
            occluders = above
        }
        guard let anchor = PickyDeviceControlMascotPlacement.anchor(
            element: target.element, window: target.window, occluders: occluders, displays: screens.map(flip)
        ) else { return }

        stepHasApproach = true
        let landing: CGPoint
        let display: CGRect
        switch anchor {
        case .element(let frame):
            let appKitFrame = flip(frame)
            showRing(around: appKitFrame)
            display = Self.screen(containing: CGPoint(x: appKitFrame.midX, y: appKitFrame.midY), in: screens)
            landing = PickyGuideTargetGeometry.buddyAnchor(for: appKitFrame, in: display)
        case .windowPoint(let point):
            let appKitPoint = CGPoint(x: point.x, y: primaryHeight - point.y)
            display = Self.screen(containing: appKitPoint, in: screens)
            landing = appKitPoint
        }
        // Reduce Motion: the ring alone marks the element, and the step goes ahead at once.
        guard !environment.reduceMotion() else { return }

        let landed = await mascot.fly(
            to: landing, displayFrame: display,
            timeout: environment.approachBound - environment.pressDuration, sleep: environment.sleep
        )
        guard landed, !Task.isCancelled else { return }
        mascot.press()
        try? await environment.sleep(environment.pressDuration)
    }

    func stepEnded(succeeded: Bool) {
        guard stepHasApproach else { return }
        stepHasApproach = false
        if !environment.reduceMotion() {
            effectIsPlaying = true
            if succeeded { ring?.ripple() } else { mascot.shake() }
        }
        fadeRing()
    }

    private static func screen(containing point: CGPoint, in screens: [CGRect]) -> CGRect {
        screens.first { $0.contains(point) } ?? screens[0]
    }

    private func showRing(around appKitFrame: CGRect) {
        guard appKitFrame.width > 0, appKitFrame.height > 0 else { return }
        ring = environment.makeRing(appKitFrame)
        let limit = environment.ringHoldLimit
        let sleep = environment.sleep
        ringTask = Task { @MainActor [weak self] in
            try? await sleep(limit)
            guard !Task.isCancelled else { return }
            self?.hideRing()
        }
    }

    /// The ring fades and then goes; a new approach or the safety limit may take it away sooner.
    private func fadeRing() {
        guard let ring else { return }
        ringTask?.cancel()
        ringIsFading = true
        ring.fadeOut()
        let fade = environment.ringFade
        let sleep = environment.sleep
        ringTask = Task { @MainActor [weak self] in
            try? await sleep(fade)
            guard !Task.isCancelled else { return }
            self?.hideRing()
        }
    }

    private func hideRing() {
        ringTask?.cancel()
        ringTask = nil
        ringIsFading = false
        ring?.close()
        ring = nil
    }
}
