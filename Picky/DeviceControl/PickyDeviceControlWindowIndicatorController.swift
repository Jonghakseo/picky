//
//  PickyDeviceControlWindowIndicatorController.swift
//  Picky
//
//  Keeps the operated-window mark on the right window (docs/device-control-design.md 8.11). Each mark is a
//  click-through panel ordered right above the target window, so windows covering the target cover the mark too
//  and the window server does the clipping. The controller follows the window's position, puts the panel back above
//  the target when the window order changes, hides the mark while the window moves, and in full screen shows it in
//  the window's Space. Measured in the 2026-10-31 PoC (tools/window-indicator-poc).
//

import AppKit
import ApplicationServices
import CoreGraphics
import SwiftUI

@MainActor
protocol PickyDeviceControlWindowIndicating: AnyObject {
    /// Marks the window as operated by `operatorInfo` until `endRun`. A native run marks each window it sends input to.
    func showForRun(windowID: Int, operatorInfo: PickyDeviceControlOperator)
    /// Marks the window for `duration`, extended by every call: `picky chrome` sends its commands one at a time.
    func show(windowID: Int, operatorInfo: PickyDeviceControlOperator, for duration: TimeInterval)
    /// The native run ended. With `waitingFor`, its marks switch to their waiting form for that long, until the
    /// caller's next run marks a window again or `endWaiting` (design 8.12); marks a run left waiting before and
    /// this run did not touch go. Without it, its marks and any waiting marks fade out. Timed marks stay until they
    /// expire.
    func endRun(waitingFor: TimeInterval?)
    /// The caller is done: waiting marks fade out. Timed marks stay until they expire.
    func endWaiting()
}

/// What the controller reads from the system; tests replace it.
struct PickyDeviceControlWindowIndicatorEnvironment {
    var isEnabled: @MainActor () -> Bool = { PickyRuntimeEnvironment.allowsUserEnvironmentEffects }
    /// The window's frame in CG global coordinates, or nil when it is not on screen (minimized, closed, another Space).
    var windowFrame: @MainActor (Int) -> CGRect? = { PickyDeviceControlWindowOccluders.frame(windowID: $0) }
    /// Frames of the normal windows above it (CG global coordinates).
    var covering: @MainActor (Int) -> [CGRect]? = { PickyDeviceControlWindowOccluders.framesAbove(windowID: $0) }
    /// Whether `panel` is the window right above `target` among the normal windows on screen.
    var isDirectlyAbove: @MainActor (_ panel: Int, _ target: Int) -> Bool = { PickyDeviceControlWindowOccluders.isDirectlyAbove(panel: $0, target: $1) }
    var displays: @MainActor () -> [PickyDeviceControlWindowIndicatorLayout.Display] = {
        NSScreen.screens.map { .init(frame: $0.frame, usable: $0.visibleFrame) }
    }
    var primaryHeight: @MainActor () -> CGFloat = { NSScreen.screens.first?.frame.height ?? 0 }
    var now: @MainActor () -> TimeInterval = { ProcessInfo.processInfo.systemUptime }
    var makePanel: @MainActor (PickyDeviceControlWindowIndicatorModel) -> any PickyDeviceControlWindowIndicatorPanelling = {
        PickyDeviceControlWindowIndicatorPanel(model: $0)
    }
    /// Calls `tick` every `interval` seconds until the returned closure is called.
    var startTimer: @MainActor (_ interval: TimeInterval, _ tick: @escaping @MainActor () -> Void) -> @MainActor () -> Void = { interval, tick in
        // `.common` mode keeps the mark following while Picky's own menus or drags track events.
        let timer = Timer(timeInterval: interval, repeats: true) { _ in
            MainActor.assumeIsolated { tick() }
        }
        RunLoop.main.add(timer, forMode: .common)
        return { timer.invalidate() }
    }
    /// Runs `work` once after `delay` seconds.
    var after: @MainActor (_ delay: TimeInterval, _ work: @escaping @MainActor () -> Void) -> Void = { delay, work in
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(delay))
            work()
        }
    }
    /// Calls `handler` whenever an app comes forward (a target that does so covers its mark); the returned closure stops it.
    var observeAppActivation: @MainActor (_ handler: @escaping @MainActor () -> Void) -> @MainActor () -> Void = { handler in
        let workspace = NSWorkspace.shared.notificationCenter
        let local = NotificationCenter.default
        let reorder: @Sendable (Notification) -> Void = { _ in MainActor.assumeIsolated { handler() } }
        let tokens = [
            (workspace, workspace.addObserver(forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main, using: reorder)),
            (local, local.addObserver(forName: NSApplication.didBecomeActiveNotification, object: nil, queue: .main, using: reorder)),
        ]
        return { for (center, token) in tokens { center.removeObserver(token) } }
    }
}

/// The part of the mark's panel the controller drives, so tests can stand in for a real window.
@MainActor
protocol PickyDeviceControlWindowIndicatorPanelling: AnyObject {
    var windowNumber: Int { get }
    var isVisible: Bool { get }
    var frame: NSRect { get }
    var collectionBehavior: NSWindow.CollectionBehavior { get set }
    func setFrame(_ frameRect: NSRect, display displayFlag: Bool)
    func order(_ place: NSWindow.OrderingMode, relativeTo otherWindowNumber: Int)
    func orderFrontRegardless()
    func orderOut(_ sender: Any?)
}

final class PickyDeviceControlWindowIndicatorPanel: PickySecureSurfacePanel, PickyScreenRecordingOverlayWindow, PickyDeviceControlWindowIndicatorPanelling {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }

    /// The panel stays exactly where the layout puts it. It reaches 12 pt beyond the window it marks, so for a window
    /// right under the menu bar its top lies under the menu bar; once such a panel is on screen AppKit moves it down
    /// out of the menu bar, and the border and the tag then sit that far below the window (macOS 27.0, a Chrome window
    /// right under the menu bar, 2026-11-27). The part under the menu bar is covered by it, and the layout already
    /// draws that edge's border inside the window.
    override func constrainFrameRect(_ frameRect: NSRect, to screen: NSScreen?) -> NSRect { frameRect }

    static let normalBehavior: NSWindow.CollectionBehavior = [.transient, .ignoresCycle, .fullScreenAuxiliary]
    /// A full-screen window lives in its own Space, where a panel ordered relative to it does not appear.
    static let fullScreenBehavior: NSWindow.CollectionBehavior = [.canJoinAllSpaces, .transient, .ignoresCycle, .fullScreenAuxiliary]

    init(model: PickyDeviceControlWindowIndicatorModel) {
        super.init(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        isOpaque = false
        backgroundColor = .clear
        hasShadow = false
        ignoresMouseEvents = true
        hidesOnDeactivate = false
        isReleasedWhenClosed = false
        isExcludedFromWindowsMenu = true
        // Normal level, ordered right above the target: covering windows stay above the mark.
        level = .normal
        collectionBehavior = Self.normalBehavior
        // The panel spans the whole target window. With sharing on, Screenshot's window mode would pick this clear
        // panel instead of the window under it (the cursor overlay's reason too). Sharing follows
        // "Show overlay in screen recordings" (PickyOverlayScreenRecordingPolicy).
        sharingType = PickyOverlayScreenRecordingPolicy.currentSharingType
        let hosting = NSHostingView(rootView: LocalizedHostingRoot { PickyDeviceControlWindowIndicatorView(model: model) })
        hosting.sizingOptions = []
        contentView = hosting
    }
}

@MainActor
final class PickyDeviceControlWindowIndicatorController: PickyDeviceControlWindowIndicating {
    static let idleInterval: TimeInterval = 0.1
    static let movingInterval: TimeInterval = 1.0 / 30
    /// Re-inserting above a window that keeps failing (it moved to another Space) pauses this long.
    static let orderPause: TimeInterval = 2
    /// More than four failed re-insertions within this long (a check runs every third tick, about 3.3 a second) pause it.
    static let orderFailureWindow: TimeInterval = 2

    private final class Entry {
        let windowID: Int
        let model: PickyDeviceControlWindowIndicatorModel
        let panel: any PickyDeviceControlWindowIndicatorPanelling
        /// A native run marks the window until it ends; a timed mark (`picky chrome`) lasts until `timedUntil`.
        /// The two are kept apart so neither undoes the other.
        var isRunMark: Bool
        var timedUntil: TimeInterval?
        /// A finished run's mark waiting for the caller's next run (design 8.12).
        var waitingUntil: TimeInterval? {
            didSet { if model.isWaiting != (waitingUntil != nil) { model.isWaiting = waitingUntil != nil } }
        }
        var motion = PickyDeviceControlWindowIndicatorMotion()
        var bounds: CGRect?
        var isOrdered = false
        var isFullScreen = false
        var orderFailures: [TimeInterval] = []
        var orderPausedUntil: TimeInterval = 0

        init(windowID: Int, operatorInfo: PickyDeviceControlOperator, isRunMark: Bool, timedUntil: TimeInterval?, makePanel: (PickyDeviceControlWindowIndicatorModel) -> any PickyDeviceControlWindowIndicatorPanelling) {
            self.windowID = windowID
            self.isRunMark = isRunMark
            self.timedUntil = timedUntil
            model = PickyDeviceControlWindowIndicatorModel(operatorInfo: operatorInfo)
            panel = makePanel(model)
        }

        func isExpired(at now: TimeInterval) -> Bool {
            !isRunMark && now >= max(timedUntil ?? 0, waitingUntil ?? 0)
        }

        /// Assigns only a change, so a hidden mark does not republish every tick.
        func setVisible(_ visible: Bool) {
            if model.isVisible != visible { model.isVisible = visible }
        }
    }

    private let environment: PickyDeviceControlWindowIndicatorEnvironment
    private var entries: [Int: Entry] = [:]
    private var cancelTimer: (@MainActor () -> Void)?
    private var timerInterval: TimeInterval = 0
    private var ticks = 0
    private var stopObserving: (@MainActor () -> Void)?

    init(environment: PickyDeviceControlWindowIndicatorEnvironment = PickyDeviceControlWindowIndicatorEnvironment()) {
        self.environment = environment
    }

    isolated deinit {
        cancelTimer?()
        stopObserving?()
        // No mark stays on screen when the controller goes away.
        for entry in entries.values { entry.panel.orderOut(nil) }
    }

    func showForRun(windowID: Int, operatorInfo: PickyDeviceControlOperator) {
        guard environment.isEnabled() else { return }
        if let entry = entries[windowID] {
            entry.isRunMark = true
            entry.waitingUntil = nil
            entry.model.operatorInfo = operatorInfo
            return
        }
        add(Entry(windowID: windowID, operatorInfo: operatorInfo, isRunMark: true, timedUntil: nil, makePanel: environment.makePanel))
    }

    func show(windowID: Int, operatorInfo: PickyDeviceControlOperator, for duration: TimeInterval) {
        guard environment.isEnabled() else { return }
        let until = environment.now() + duration
        if let entry = entries[windowID] {
            entry.timedUntil = max(entry.timedUntil ?? until, until)
            // While a run operates the window, its tag names the run's caller.
            if !entry.isRunMark { entry.model.operatorInfo = operatorInfo }
            return
        }
        add(Entry(windowID: windowID, operatorInfo: operatorInfo, isRunMark: false, timedUntil: until, makePanel: environment.makePanel))
    }

    func endRun(waitingFor duration: TimeInterval?) {
        let now = environment.now()
        for entry in Array(entries.values) {
            if entry.isRunMark, let duration {
                entry.waitingUntil = now + duration
            } else {
                entry.waitingUntil = nil
            }
            entry.isRunMark = false
            if entry.isExpired(at: now) { remove(entry) }
        }
    }

    func endWaiting() {
        let now = environment.now()
        for entry in Array(entries.values) where entry.waitingUntil != nil {
            entry.waitingUntil = nil
            if entry.isExpired(at: now) { remove(entry) }
        }
    }

    // MARK: - Entries

    private func add(_ entry: Entry) {
        entries[entry.windowID] = entry
        startObservingIfNeeded()
        update(entry)
        scheduleTimer()
    }

    /// Fades the mark, then takes the panel away.
    private func remove(_ entry: Entry) {
        entries[entry.windowID] = nil
        entry.setVisible(false)
        let panel = entry.panel
        environment.after(DS.Animation.fast + 0.05) { panel.orderOut(nil) }
        if entries.isEmpty { stop() }
    }

    private func stop() {
        cancelTimer?()
        cancelTimer = nil
        timerInterval = 0
        stopObserving?()
        stopObserving = nil
    }

    // MARK: - Tracking

    private func scheduleTimer() {
        let interval = entries.values.contains(where: { $0.motion.isMoving }) ? Self.movingInterval : Self.idleInterval
        guard cancelTimer == nil || interval != timerInterval else { return }
        cancelTimer?()
        timerInterval = interval
        cancelTimer = environment.startTimer(interval) { [weak self] in self?.tick() }
    }

    private func tick() {
        ticks += 1
        let now = environment.now()
        for entry in Array(entries.values) {
            if entry.isExpired(at: now) {
                remove(entry)
                continue
            }
            update(entry)
        }
        if !entries.isEmpty { scheduleTimer() }
    }

    private func update(_ entry: Entry) {
        guard let frame = environment.windowFrame(entry.windowID) else {
            // Off screen: the next sighting lays out at once and orders in again, which also joins the current Space.
            if entry.isOrdered || entry.panel.isVisible { entry.panel.orderOut(nil) }
            entry.isOrdered = false
            entry.setVisible(false)
            entry.motion.reset()
            return
        }
        switch entry.motion.observe(frame, at: environment.now()) {
        case .show(let bounds):
            layOut(entry, bounds: bounds)
        case .hide:
            entry.setVisible(false)
        case .none:
            // Windows above can change while the target stays put: re-lay the tag out now and then.
            if !entry.motion.isMoving, ticks % 3 == 0, let bounds = entry.bounds { layOut(entry, bounds: bounds) }
        }
        if !entry.isOrdered {
            orderIn(entry)
        } else if !entry.motion.isMoving, ticks % 3 == 0 {
            keepOrder(entry)
        }
    }

    private func layOut(_ entry: Entry, bounds: CGRect) {
        entry.bounds = bounds
        let result = PickyDeviceControlWindowIndicatorLayout.layout(
            window: bounds,
            covering: environment.covering(entry.windowID) ?? [],
            displays: environment.displays(),
            primaryHeight: environment.primaryHeight()
        )
        if result.isFullScreen != entry.isFullScreen {
            entry.isFullScreen = result.isFullScreen
            entry.panel.collectionBehavior = result.isFullScreen
                ? PickyDeviceControlWindowIndicatorPanel.fullScreenBehavior
                : PickyDeviceControlWindowIndicatorPanel.normalBehavior
            entry.isOrdered = false
        }
        if entry.panel.frame != result.panelFrame { entry.panel.setFrame(result.panelFrame, display: true) }
        if entry.model.layout != result { entry.model.layout = result }
        entry.setVisible(!result.isHidden)
    }

    // MARK: - Window order

    private func orderIn(_ entry: Entry) {
        guard environment.windowFrame(entry.windowID) != nil else { return }
        if entry.isFullScreen {
            entry.panel.orderFrontRegardless()
        } else {
            entry.panel.order(.above, relativeTo: entry.windowID)
        }
        entry.isOrdered = true
    }

    /// The target comes forward when its app is activated, and then covers the mark. Puts the panel back right above
    /// it; when that keeps failing, as for a window in another Space, waits a while instead of trying every tick.
    private func keepOrder(_ entry: Entry) {
        guard !entry.isFullScreen else { return }
        let now = environment.now()
        guard now >= entry.orderPausedUntil, !environment.isDirectlyAbove(entry.panel.windowNumber, entry.windowID) else { return }
        entry.orderFailures = entry.orderFailures.filter { now - $0 < Self.orderFailureWindow } + [now]
        if entry.orderFailures.count > 4 {
            entry.orderFailures = []
            entry.orderPausedUntil = now + Self.orderPause
            return
        }
        entry.panel.order(.above, relativeTo: entry.windowID)
    }

    private func reorderAll() {
        for entry in entries.values where entry.isOrdered && !entry.isFullScreen {
            entry.panel.order(.above, relativeTo: entry.windowID)
        }
    }

    private func startObservingIfNeeded() {
        guard stopObserving == nil else { return }
        stopObserving = environment.observeAppActivation { [weak self] in self?.reorderAll() }
    }
}
