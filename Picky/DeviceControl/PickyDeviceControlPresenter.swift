//
//  PickyDeviceControlPresenter.swift
//  Picky
//
//  What the user sees while a device control run is active (design 8.5, plan section 5): the
//  cursor activity chip ("<app> operating"), the guide-mode target ring on the element an
//  input step acts on, and the mascot. The ring appears before the action is dispatched; the mascot
//  flies to the element, lands at the ring's bottom-right (the guide buddy anchor), and presses. How
//  long the action waits for the mascot is the user's action speed (`PickyDeviceControlPacing`): at
//  the slowest it goes after the press, at the fastest at once, with the mascot following.
//  A success spreads a ripple from the element, a failure shakes the mascot's head. The window an
//  input goes to, or the window showing the tab `picky chrome` acted on, carries a border and a tag
//  naming the operator (design 8.11). When a run completes, the marks, the chip, and the mascot stay in a
//  waiting form until the same caller's next run, so a caller sending one step at a time does not make them
//  vanish and reappear between steps (design 8.12).
//

import AppKit
import SwiftUI

/// The chip's content while a run is active, while its caller is about to send the next one, or for a moment after a
/// `picky chrome` command. It names the app and nothing else: step counts told the user nothing about what was going on.
struct PickyDeviceControlActivity: Equatable {
    var appName: String?
    /// Replaces "<app> operating" (a `picky chrome` command on a background tab).
    var label: String?
    /// The run ended and its caller is expected to send the next step (design 8.12).
    var isWaiting: Bool

    init(appName: String?, label: String? = nil, isWaiting: Bool = false) {
        self.appName = appName
        self.label = label
        self.isWaiting = isWaiting
    }

    var chipModel: PickyMainActivityChipModel {
        let text: String
        if let label {
            text = label
        } else if isWaiting {
            text = appName.map { L10n.t("deviceControl.activity.waiting", $0) } ?? L10n.t("deviceControl.activity.waitingGeneric")
        } else {
            text = appName.map { L10n.t("deviceControl.activity.operating", $0) } ?? L10n.t("deviceControl.activity.operatingGeneric")
        }
        return PickyMainActivityChipModel(
            category: .normal,
            label: text,
            detail: nil,
            isRunning: true,
            icon: appName.map { .app(name: $0, bundleID: nil) }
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
    /// The user's action speed, read when a run starts.
    var pacing: @MainActor () -> PickyDeviceControlPacing = { PickyDeviceControlActionSpeed.standard.pacing }
    /// The longest the mascot gets to land. A flight that has not landed by then is not pressed.
    var landingLimit: Duration = .seconds(2)
    /// How long the ring fades after a step (motion.slow family).
    var ringFade: Duration = .milliseconds(450)
    /// The ring is hidden at the latest this long after it appeared, in case the step never reports its end.
    var ringHoldLimit: Duration = .seconds(6)
    var sleep: (Duration) async throws -> Void = { try await Task.sleep(for: $0) }
    /// An app's windows on screen with their titles, front to back (`picky chrome` finds the tab's window by title).
    var titledWindows: @MainActor (String) -> [PickyDeviceControlTabWindowMatch.Window] = { PickyDeviceControlWindowOccluders.titledWindows(bundleID: $0) }
    /// How long a `picky chrome` command keeps its mark and chip; the next command extends it.
    var tabMarkDuration: Duration = .seconds(4)
    /// The longest the marks wait for a caller's next run (design 8.12). Its turn ending usually ends the wait sooner.
    var waitLimit: Duration = .seconds(12)
    /// Watches the user's own clicks and keys on these windows and calls back once; returns the call that stops it.
    var watchWindows: @MainActor (Set<Int>, @escaping @MainActor () -> Void) -> @MainActor () -> Void = {
        PickyDeviceControlInterventionMonitor.watchWindows($0, onInput: $1)
    }
}

@MainActor
final class PickyDeviceControlPresenter: PickyDeviceControlPresenting {
    private let activity: PickyMainAgentActivityStore
    private let mascot: PickyDeviceControlMascotBridge
    private let environment: PickyDeviceControlPresenterEnvironment
    private let indicator: PickyDeviceControlWindowIndicating?
    private let mainAgentName: @MainActor () -> String
    private let pickleTitle: @MainActor (String) -> String?

    /// A native run owns the chip while it lasts; a `picky chrome` command's chip waits for it to end.
    private var runIsActive = false
    private var tabChipTask: Task<Void, Never>?

    private var ring: PickyDeviceControlRingShowing?
    private var ringTask: Task<Void, Never>?
    private var ringIsFading = false
    /// The current step has shown a target (a ring, a mascot flight, or both).
    private var stepHasApproach = false
    /// A ripple or a shake is still playing, so the mascot should not leave yet.
    private var effectIsPlaying = false
    /// The current run's pacing (design 8.12).
    private lazy var pacing = environment.pacing()
    /// The mascot's flight to the current step's target, which may still be under way after the input went.
    private var flightTask: Task<Void, Never>?
    /// Counts approaches, so a flight landing late knows whether its step is still the current one.
    private var approachCount = 0

    /// Whose run is active, or whose marks wait for the next run: the caller's session, or one key for every
    /// caller outside Picky's sessions (they have no turn to end, so only the time limit and the user end their wait).
    private var callerKey: String?
    /// The windows the active run sent input to.
    private var runWindows: Set<Int> = []
    /// The app the chip names, kept from run to run of one caller.
    private var appName: String?
    /// Where the mascot waits between two runs, in AppKit coordinates, with its display: a little away from the last
    /// element it went to, or at the window point it flew to when that element was covered.
    private var waitingSpot: (point: CGPoint, display: CGRect)?
    /// Set while the marks wait for the caller's next run.
    private var waiting: Waiting?

    private struct Waiting {
        let windows: Set<Int>
        let timeout: Task<Void, Never>
        let stopWatching: @MainActor () -> Void
    }

    init(
        activity: PickyMainAgentActivityStore,
        mascot: PickyDeviceControlMascotBridge,
        indicator: PickyDeviceControlWindowIndicating? = nil,
        mainAgentName: @escaping @MainActor () -> String = { PickyMainAgentNamePolicy.defaultName },
        pickleTitle: @escaping @MainActor (String) -> String? = { _ in nil },
        environment: PickyDeviceControlPresenterEnvironment = PickyDeviceControlPresenterEnvironment()
    ) {
        self.activity = activity
        self.mascot = mascot
        self.indicator = indicator
        self.mainAgentName = mainAgentName
        self.pickleTitle = pickleTitle
        self.environment = environment
    }

    func runStarted(caller: PickyDeviceControlCaller) {
        let key = Self.key(for: caller)
        if let waiting {
            // The same caller goes on with the marks it left; another caller's marks are not this run's.
            endWaiting(keepingMarks: key == callerKey, waiting)
        }
        if key != callerKey {
            appName = nil
            waitingSpot = nil
        }
        callerKey = key
        runWindows = []
        runIsActive = true
        pacing = environment.pacing()
        tabChipTask?.cancel()
        tabChipTask = nil
        activity.setDeviceControl(PickyDeviceControlActivity(appName: appName))
    }

    func operating(windowID: Int, caller: PickyDeviceControlCaller) {
        runWindows.insert(windowID)
        indicator?.showForRun(windowID: windowID, operatorInfo: operatorInfo(for: caller))
    }

    private func operatorInfo(for caller: PickyDeviceControlCaller) -> PickyDeviceControlOperator {
        PickyDeviceControlOperator.from(caller, mainAgentName: mainAgentName(), pickleTitle: pickleTitle)
    }

    func tabOperated(bundleID: String, appName: String?, pageTitle: String, titleIsCut: Bool = false, caller: PickyDeviceControlCaller) {
        let seconds = environment.tabMarkDuration / .seconds(1)
        let match = PickyDeviceControlTabWindowMatch.match(pageTitle: pageTitle, isCut: titleIsCut, windows: environment.titledWindows(bundleID))
        if case .frontTab(let windowID) = match {
            indicator?.show(windowID: windowID, operatorInfo: operatorInfo(for: caller), for: seconds)
        }
        guard !runIsActive, waiting == nil else { return }
        let label = match == .backgroundTab ? L10n.t("deviceControl.activity.operatingOtherTab", appName ?? bundleID) : nil
        activity.setDeviceControl(PickyDeviceControlActivity(appName: appName, label: label))
        tabChipTask?.cancel()
        let sleep = environment.sleep
        let duration = environment.tabMarkDuration
        tabChipTask = Task { @MainActor [weak self] in
            try? await sleep(duration)
            guard !Task.isCancelled, let self, !self.runIsActive, self.waiting == nil else { return }
            self.activity.setDeviceControl(nil)
            self.tabChipTask = nil
        }
    }

    func stepStarted(appName: String?) {
        if let appName { self.appName = appName }
        activity.setDeviceControl(PickyDeviceControlActivity(appName: self.appName))
    }

    func runEnded(awaitsNextRun: Bool) {
        runIsActive = false
        stepHasApproach = false
        flightTask?.cancel()
        flightTask = nil
        if !ringIsFading { hideRing() }
        let windows = runWindows
        runWindows = []
        guard awaitsNextRun, !windows.isEmpty, environment.isEnabled() else {
            finishCaller()
            return
        }
        startWaiting(on: windows)
    }

    func callerTurnEnded(sessionID: String) {
        guard !runIsActive, callerKey == sessionID, waiting != nil else { return }
        finishCaller()
    }

    // MARK: - Waiting for the caller's next run (design 8.12)

    nonisolated static let externalCallerKey = "external"

    /// A subagent shares its parent session's key: it works inside that session's turn, whose end also ends its wait.
    private static func key(for caller: PickyDeviceControlCaller) -> String {
        for id in [caller.sessionId, caller.parentSessionId] {
            let session = id?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            if !session.isEmpty { return session }
        }
        return externalCallerKey
    }

    private func startWaiting(on windows: Set<Int>) {
        indicator?.endRun(waitingFor: environment.waitLimit / .seconds(1))
        activity.setDeviceControl(PickyDeviceControlActivity(appName: appName, isWaiting: true))
        parkMascotAfterEffects()
        let limit = environment.waitLimit
        let sleep = environment.sleep
        let timeout = Task { @MainActor [weak self] in
            try? await sleep(limit)
            guard !Task.isCancelled, let self, !self.runIsActive, self.waiting != nil else { return }
            self.finishCaller()
        }
        let stopWatching = environment.watchWindows(windows) { [weak self] in
            guard let self, !self.runIsActive, self.waiting != nil else { return }
            self.finishCaller()
        }
        waiting = Waiting(windows: windows, timeout: timeout, stopWatching: stopWatching)
    }

    /// Stops the wait's clock and watch. The marks stay when the same caller's next run takes them over.
    private func endWaiting(keepingMarks: Bool, _ current: Waiting) {
        current.timeout.cancel()
        current.stopWatching()
        waiting = nil
        if !keepingMarks { indicator?.endWaiting() }
    }

    /// Nothing more is coming from this caller: marks and chip go, and the mascot returns to the cursor.
    private func finishCaller() {
        if let waiting { endWaiting(keepingMarks: false, waiting) }
        indicator?.endRun(waitingFor: nil)
        activity.setDeviceControl(nil)
        callerKey = nil
        appName = nil
        waitingSpot = nil
        releaseMascotAfterEffects()
    }

    /// Lets the last ripple or shake play out before the mascot moves. Once it has, the effect counts as over, so a
    /// later move (the wait ending) does not wait for it again.
    private func afterEffects(_ work: @escaping @MainActor () -> Void) {
        guard effectIsPlaying else {
            work()
            return
        }
        let settle = environment.ringFade
        let sleep = environment.sleep
        Task { @MainActor [weak self] in
            try? await sleep(settle)
            self?.effectIsPlaying = false
            work()
        }
    }

    private func releaseMascotAfterEffects() {
        guard let pointerID = mascot.pointerID else { return }
        afterEffects { [mascot] in mascot.release(ifHolding: pointerID) }
    }

    /// The mascot waits a little away from the last element, so it does not sit on the next one, or at the window
    /// point it flew to, and stays there while letting any other pointer take it. With no spot (a `key` or `menu`
    /// step) it stays where it landed.
    private func parkMascotAfterEffects() {
        guard let pointerID = mascot.pointerID else { return }
        guard let waitingSpot else { return }
        afterEffects { [weak self, mascot] in
            guard let self, !self.runIsActive, self.waiting != nil, mascot.isHolding(pointerID: pointerID) else { return }
            mascot.park(at: waitingSpot.point, displayFrame: waitingSpot.display)
        }
    }

    /// AX frames use global display coordinates with the origin at the top-left of the primary
    /// display; AppKit windows use the bottom-left origin.
    nonisolated static func appKitRect(forGlobalFrame frame: CGRect, primaryScreenHeight: CGFloat) -> CGRect {
        CGRect(x: frame.minX, y: primaryScreenHeight - frame.maxY, width: frame.width, height: frame.height)
    }

    func approach(_ target: PickyDeviceControlMascotTarget) async {
        hideRing()
        flightTask?.cancel()
        flightTask = nil
        approachCount += 1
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
            waitingSpot = (PickyDeviceControlMascotPlacement.waitingAnchor(forAppKitElement: appKitFrame, in: display), display)
            landing = PickyGuideTargetGeometry.buddyAnchor(for: appKitFrame, in: display)
        case .windowPoint(let point):
            let appKitPoint = CGPoint(x: point.x, y: primaryHeight - point.y)
            display = Self.screen(containing: appKitPoint, in: screens)
            waitingSpot = (appKitPoint, display)
            landing = appKitPoint
        }
        // Reduce Motion: the ring alone marks the element, and the step goes ahead at once.
        guard !environment.reduceMotion() else { return }

        // The flight belongs to the presenter, not to the step: the input may go before the mascot lands, and the
        // mascot then keeps flying and presses on landing.
        let pacing = self.pacing
        let gate = PickyDeviceControlLandingGate()
        let approachID = approachCount
        let sleep = environment.sleep
        let limit = environment.landingLimit
        flightTask = Task { @MainActor [weak self, mascot] in
            // At Fast the step can end, and the run with it, before this task first runs: a flight sent then would
            // hold the mascot after its release.
            guard !Task.isCancelled else {
                gate.settle(landed: false)
                return
            }
            let landed = await mascot.fly(to: landing, displayFrame: display, timeout: limit, pace: pacing.flight, sleep: sleep)
            // A press after the step ended would point at an action already reported by its ripple or shake.
            guard landed, !Task.isCancelled, let self, self.approachCount == approachID, self.stepHasApproach else {
                gate.settle(landed: false)
                return
            }
            mascot.press()
            gate.settle(landed: true)
        }
        let landedInTime = await gate.wait(atMost: pacing.landingWait, sleep: sleep)
        guard landedInTime, let hold = pacing.pressHold, !Task.isCancelled else { return }
        try? await sleep(hold)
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
