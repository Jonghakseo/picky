//
//  PickyHUDPanel.swift
//  Picky
//
//  AppKit panel adapters used by the HUD and its dock group list.
//

import AppKit

final class PickyHUDPanel: PickySecureSurfacePanel {
    /// The dock's window chrome and Space behavior belong to its AppKit adapter. Other HUD surfaces keep their own setup.
    convenience init(dockContentRect: NSRect) {
        self.init(contentRect: dockContentRect, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        // Below the menu bar (24) and macOS Dock (20), above ordinary and floating windows.
        level = NSWindow.Level(rawValue: 19)
        isOpaque = false
        backgroundColor = .clear
        hasShadow = false
        hidesOnDeactivate = false
        isExcludedFromWindowsMenu = true
        collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
    }

    override var canBecomeKey: Bool { !isDockMinimized }
    override var canBecomeMain: Bool { false }

    /// Retained layout space does not imply input ownership. Only reported
    /// visible chrome accepts pointer input, including while minimized.
    var isDockMinimized = false {
        didSet {
            guard oldValue != isDockMinimized else { return }
            if isDockMinimized {
                acceptsMouseMovedEventsBeforeMinimizing = acceptsMouseMovedEvents
                acceptsMouseMovedEvents = true
                resignFocusedControl()
                PickyHUDKeyboardLease.yield(from: self)
                if isKeyWindow { resignKey() }
            } else {
                acceptsMouseMovedEvents = acceptsMouseMovedEventsBeforeMinimizing
            }
            synchronizeDockPointerMonitoring()
        }
    }
    var visibleChromeFrames: [CGRect] = [] {
        didSet {
            updateDockPointer(NSEvent.mouseLocation)
            if visibleChromeFrames != oldValue { NotificationCenter.default.post(name: Self.chromeDidChange, object: self) }
        }
    }
    /// A notice card is opaque chrome with a transparent margin for its shadow, and its window grows and shrinks with its content
    /// (AppKit sizes it after it is shown). Its visible chrome is therefore the window's current frame less this margin on every
    /// side, read at the moment of each pointer decision instead of measured once: a rectangle measured at an earlier height
    /// leaves the buttons of a taller card outside it, and clicks fall through to the app below. Nil for the dock, which reports
    /// its own `visibleChromeFrames`.
    var visibleChromeInset: CGFloat? {
        didSet { updateDockPointer(NSEvent.mouseLocation) }
    }
    /// The frames, in the panel's top-left space, that take the pointer right now.
    var pointerChromeFrames: [CGRect] {
        guard let inset = visibleChromeInset else { return visibleChromeFrames }
        return [CGRect(
            x: inset, y: inset,
            width: max(0, frame.width - inset * 2), height: max(0, frame.height - inset * 2)
        )]
    }
    /// `visibleChromeFrames` without hover-only chrome (the resize tab): what a surface beside the dock attaches to.
    private(set) var anchorChromeFrames: [CGRect] = []
    /// Posted when the dock's visible chrome changed, so a surface attached to it (the meeting card) can follow.
    static let chromeDidChange = Notification.Name("PickyHUDPanel.chromeDidChange")
    /// Standalone surfaces (the archive undo toast) are opaque chrome edge to
    /// edge and never report `visibleChromeFrames`; they must not pass clicks
    /// through the way the dock's transparent layout reserve does.
    var ownsEntireFrameForPointer = false {
        didSet { updateDockPointer(NSEvent.mouseLocation) }
    }
    /// Global movement comes from a listen-only tap, never a global
    /// `NSEvent` mouse-moved monitor; see `PickyHUDPointerMovementTap`.
    private lazy var dockPointerTap = PickyHUDPointerMovementTap { [weak self] in
        self?.updateDockPointer(NSEvent.mouseLocation)
    }
    private var dockPointerLocalMonitor: Any?
    private var accessibilityGrantObserver: NSObjectProtocol?
    private var acceptsMouseMovedEventsBeforeMinimizing = false
    private var hasMinimizedPointerCapture = false
    private var hasExpandedPointerCapture = false

    isolated deinit {
        if let dockPointerLocalMonitor { NSEvent.removeMonitor(dockPointerLocalMonitor) }
        if let accessibilityGrantObserver { NotificationCenter.default.removeObserver(accessibilityGrantObserver) }
    }

    func minimizeDockInput() {
        anchorChromeFrames = []
        visibleChromeFrames = []
        isDockMinimized = true
    }

    func updateDockInput(isMinimized: Bool, visibleChromeFrames: [CGRect], anchorChromeFrames: [CGRect]? = nil) {
        isDockMinimized = isMinimized
        // Before the visible frames, whose change tells attached surfaces to re-anchor.
        self.anchorChromeFrames = anchorChromeFrames ?? visibleChromeFrames
        self.visibleChromeFrames = visibleChromeFrames
    }

    /// AppKit owns the entire press/drag sequence even if the pointer briefly
    /// leaves the restore control while the panel is repositioned or snaps edges.
    func setMinimizedPointerCapture(_ captured: Bool) {
        hasMinimizedPointerCapture = captured
        updateDockPointer(NSEvent.mouseLocation)
    }

    /// Keep the whole press/drag sequence with this panel, even when a drag
    /// moves outside the visible rail or card before mouse-up.
    func updateDockPointer(_ point: CGPoint) {
        let ignoredBefore = ignoresMouseEvents
        defer {
            if ignoredBefore != ignoresMouseEvents {
                PickyHUDFocusDiagnostics.record("pointer ownership: ignoresMouse=\(ignoresMouseEvents)", panels: [self])
            }
        }
        ignoresMouseEvents = !ownsEntireFrameForPointer
            && !hasExpandedPointerCapture
            && !hasMinimizedPointerCapture
            && !PickyHUDInkPassThroughPolicy.contains(
                point, swiftUIFrames: pointerChromeFrames, panelFrame: frame
            )
    }

    func updateMinimizedDockPointer(_ point: CGPoint) {
        updateDockPointer(point)
    }

    private func synchronizeDockPointerMonitoring() {
        updateDockPointer(NSEvent.mouseLocation)
        guard isVisible else {
            stopDockPointerMonitoring()
            return
        }
        guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return }
        // The tap waits for Accessibility (see `PickyHUDPointerMovementTap.start`). Until then the
        // local monitor below still tracks the pointer over Picky's own windows.
        if dockPointerTap.start() {
            stopWaitingForAccessibility()
        } else if accessibilityGrantObserver == nil {
            accessibilityGrantObserver = NotificationCenter.default.addObserver(
                forName: PickyPermissionMonitor.accessibilityGrantChanged,
                object: nil,
                queue: .main
            ) { [weak self] _ in
                MainActor.assumeIsolated { self?.synchronizeDockPointerMonitoring() }
            }
        }
        guard dockPointerLocalMonitor == nil else { return }
        let mask: NSEvent.EventTypeMask = [.mouseMoved, .leftMouseDragged, .rightMouseDragged, .otherMouseDragged]
        dockPointerLocalMonitor = NSEvent.addLocalMonitorForEvents(matching: mask, handler: { [weak self] event in
            self?.updateDockPointer(NSEvent.mouseLocation)
            return event
        })
    }

    private func stopWaitingForAccessibility() {
        if let accessibilityGrantObserver { NotificationCenter.default.removeObserver(accessibilityGrantObserver) }
        accessibilityGrantObserver = nil
    }

    private func stopDockPointerMonitoring() {
        stopWaitingForAccessibility()
        dockPointerTap.stop()
        if let dockPointerLocalMonitor { NSEvent.removeMonitor(dockPointerLocalMonitor) }
        dockPointerLocalMonitor = nil
    }

    override func setFrame(_ frameRect: NSRect, display flag: Bool) {
        super.setFrame(frameRect, display: flag)
        updateDockPointer(NSEvent.mouseLocation)
    }

    /// Bridges AppKit's window-close command into the display-local SwiftUI
    /// card state. The HUD panel itself stays alive because it also owns the dock.
    var onCloseRequested: (() -> Void)?

    override func performClose(_ sender: Any?) {
        guard !isDockMinimized else { return }
        guard let onCloseRequested else {
            super.performClose(sender)
            return
        }
        onCloseRequested()
    }

    /// Claim the key-equivalent path explicitly. Immediately after a
    /// nonactivating panel becomes key, AppKit may route the first Cmd+W here
    /// instead of through the SwiftUI-installed local keyDown monitor.
    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        guard !isDockMinimized else { return false }
        if handlePickyCloseWindowShortcut(event) { return true }
        return super.performKeyEquivalent(with: event)
    }

    /// Input intent is scoped to one panel. SwiftUI may briefly leave a panel
    /// as its own responder while preserving the mounted native input view;
    /// restore only this responder on the next key event, never when the panel
    /// becomes key, so a click can still choose a different control first.
    private weak var lastNativeInputResponder: NSView?

    /// Records native input only after AppKit accepted it as this panel's
    /// first responder. This also captures terminal focus because SwiftTerm's
    /// responder override is not open for subclassing.
    override func makeFirstResponder(_ responder: NSResponder?) -> Bool {
        let result = super.makeFirstResponder(responder)
        if result,
           let responder = responder as? NSView,
           responder.window === self,
           responder is PickyIMENSTextView || responder is PickySwiftTermView {
            lastNativeInputResponder = responder
        }
        return result
    }

    /// Restores the panel's remembered native input only from an unintentional
    /// panel/window fallback. Any real current responder is user intent and
    /// must remain untouched.
    @discardableResult
    func restoreRememberedNativeInputResponderIfNeeded() -> Bool {
        guard isFirstResponderFallback else { return false }
        guard let responder = lastNativeInputResponder else { return false }
        guard responder.window === self, responder.acceptsFirstResponder else {
            if responder.window !== self {
                lastNativeInputResponder = nil
            }
            return false
        }
        return makeFirstResponder(responder)
    }

    /// AppKit keeps a "key" mark in the window itself and skips `becomeKey` for a window that carries it.
    /// `isKeyWindow` is that mark together with an active app, so a marked panel in an inactive app reads as
    /// not key and no `makeKey()` changes that: clicks reach the panel, the composer never gets the caret,
    /// and only switching apps and back helped (2026-11-18; `docs/known-issues/hud-stale-key-mark.md`).
    /// `resignKey()` clears the mark, so one more `makeKey()` after it takes the keyboard again.
    override func makeKey() {
        super.makeKey()
        guard canBecomeKey, !isKeyWindow else { return }
        resignKey()
        super.makeKey()
        PickyHUDFocusDiagnostics.note("panel key repair: recovered=\(isKeyWindow)", panels: [self])
    }

    override func becomeKey() {
        PickyHUDKeyboardLease.panelBecameKey()
        super.becomeKey()
        guard isKeyWindow else {
            // AppKit sets its mark here even when the WindowServer refused the key focus, which it does while
            // Picky is already the front process and AppKit has not handled that activation yet. Left alone
            // this is the stale mark `makeKey()` repairs, so take it back at once.
            resignKey()
            PickyHUDFocusDiagnostics.note("panel key refused", panels: [self])
            return
        }
        PickyHUDFocusDiagnostics.record("panel became key", panels: [self])
    }

    override func resignKey() {
        super.resignKey()
        PickyHUDFocusDiagnostics.record("panel resigned key", panels: [self])
    }

    override func sendEvent(_ event: NSEvent) {
        if PickyHUDFocusDiagnostics.isArmed {
            switch event.type {
            case .leftMouseDown, .rightMouseDown: PickyHUDFocusDiagnostics.record("panel mouse down", panels: [self])
            case .keyDown: PickyHUDFocusDiagnostics.record("panel key down", panels: [self])
            default: break
            }
        }
        if !isDockMinimized && handlePickyCloseWindowShortcut(event) { return }
        if !isDockMinimized && (event.type == .leftMouseDown || event.type == .rightMouseDown) {
            hasExpandedPointerCapture = true
            PickyPerf.event("hud_panel_mouse_down")
            PickyPerf.interval("hud_panel_make_key") { makeKey() }
            if !clickHitsFocusedControl(event) {
                resignFocusedControl()
            }
        }
        if !isDockMinimized && event.type == .keyDown {
            restoreRememberedNativeInputResponderIfNeeded()
            if let terminal = focusedTerminalView,
               terminal.handleMacLineEditingShortcut(event) {
                return
            }
        }
        super.sendEvent(event)
        if event.type == .leftMouseUp || event.type == .rightMouseUp {
            hasExpandedPointerCapture = false
            updateDockPointer(NSEvent.mouseLocation)
        }
    }

    var isFirstResponderFallback: Bool {
        PickyHUDKeyboardShortcutPolicy.isPanelFirstResponderFallback(firstResponder, panel: self)
    }

    private var focusedTerminalView: PickySwiftTermView? {
        var currentView = firstResponder as? NSView
        while let view = currentView {
            if let terminal = view as? PickySwiftTermView { return terminal }
            currentView = view.superview
        }
        return nil
    }

    /// Re-clicking the already-focused control (e.g. the composer NSTextView)
    /// must not pre-emptively resign first responder. Doing so races with the
    /// composer's async SwiftUI focus binding: the resign queues an
    /// `isFocused = false` update, AppKit then re-focuses the text view via
    /// the click's natural hit-test, but the coordinator's guard suppresses
    /// the corrective `isFocused = true` dispatch (state still reads true),
    /// leaving the stale `false` to win and flip focus off on the second
    /// click. Outside-focused-control clicks still resign so the
    /// "clear focus before collapse" contract holds.
    func clickHitsFocusedControl(_ event: NSEvent) -> Bool {
        guard let focused = firstResponder as? NSView, focused.window === self else {
            return false
        }
        let pointInFocused = focused.convert(event.locationInWindow, from: nil)
        return focused.bounds.contains(pointInFocused)
    }

    @discardableResult
    func resignFocusedControl() -> Bool {
        guard firstResponder != nil else {
            lastNativeInputResponder = nil
            return false
        }
        let didResign = makeFirstResponder(nil)
        if didResign {
            lastNativeInputResponder = nil
        }
        return didResign
    }

    /// The overlay manager owns the observable projection; this panel only
    /// reports AppKit's post-ordering visibility so secure-surface suppression
    /// and restoration follow the real `NSPanel` state.
    var onActualVisibilityChanged: ((Bool) -> Void)?

    override func orderOut(_ sender: Any?) {
        super.orderOut(sender)
        reportActualVisibility()
    }

    override func orderFrontRegardless() {
        super.orderFrontRegardless()
        reportActualVisibility()
    }

    override func orderOutForSecureSurfaceSuppression() {
        super.orderOutForSecureSurfaceSuppression()
        reportActualVisibility()
    }

    private func reportActualVisibility() {
        synchronizeDockPointerMonitoring()
        onActualVisibilityChanged?(isVisible)
    }
}

