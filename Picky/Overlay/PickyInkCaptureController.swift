//
//  PickyInkCaptureController.swift
//  Picky
//
//  Captures suppressed, Picky-owned ink while a voice or text input mode is
//  active. The underlying app never receives mouse input during capture; every
//  left click becomes a click mark, and dragging extends it into a stroke.
//

import AppKit
import CoreGraphics
import Foundation
import QuartzCore

final class PickyInkCaptureController {
    /// How the controller receives mouse events. `.system` installs the shared
    /// suppressing session tap; `.simulated` arms sessions without one so tests
    /// can feed events through `handleMouseEvent` and never touch the desktop.
    enum EventSource {
        case system
        case simulated
    }

    var onStateChange: (PickyInkOverlayState) -> Void = { _ in }
    var shouldPassThroughMouseEvent: (_ point: CGPoint, _ source: PickyInkCaptureSource) -> Bool = { _, _ in false }

    var isActive: Bool { session != nil }

    private struct Session {
        let id: String
        let source: PickyInkCaptureSource
        let startedAt: Date
        var virtualCursor: CGPoint
        /// Ownership of the physical mouse gesture currently in flight. Decided
        /// at mouse-down and held to mouse-up so a drag never gets split
        /// between Picky ink and the app underneath.
        var gesture: PickyInkGesturePhase = .idle
        var activeStrokeOrigin: CGPoint?
        var activeStrokePoints: [CGPoint] = []
        /// Visible strokes retained from a failed text submission. They remain
        /// immutable while the retry appends fresh points to this session.
        let seededStrokes: [PickyInkCaptureStroke]
        var completedStrokes: [[CGPoint]] = []
        var didCrossThreshold = false
        var thresholdFeedbackPoint: CGPoint?
        var lastAcceptedPoint: CGPoint?
        /// Quartz location of the latest suppressed event, cleared again by any
        /// event that reaches the app. Swallowing hardware motion freezes the
        /// position macOS publishes (`NSEvent.mouseLocation`) at the press
        /// point while it keeps the motion internally, so a non-nil value means
        /// the published cursor lags the virtual one and must be warped there
        /// when the session ends.
        var pendingCursorWarpQuartzPoint: CGPoint?
    }

    private let minimumPointDistance: CGFloat
    private let strokeWidth: CGFloat
    private let strokeOpacity: Double
    private let eventSource: EventSource
    /// Moves the system cursor to a Quartz (top-left origin) global point.
    private let warpSystemCursor: (CGPoint) -> Void
    private var session: Session?
    private var eventTap: CFMachPort?
    private var eventTapRunLoopSource: CFRunLoopSource?
    /// Backstop that force-cancels a voice capture if a push-to-talk release is
    /// ever missed, so a wedged session can't suppress every mouse event
    /// indefinitely. Text capture is bounded by Quick Input panel dismissal.
    private var watchdogWorkItem: DispatchWorkItem?
    private let voiceSessionSafetyTimeout: TimeInterval = 120

    /// Sliding window of recent virtual-cursor positions painted as a fading
    /// blue ink trail behind the system pointer to signal "drawing mode".
    /// Filled only while the user is *not* actively dragging an ink stroke,
    /// so the trail never visually competes with the real ink they're drawing.
    private var cursorTrailPoints: [PickyInkCursorTrailPoint] = []
    /// Approx. lifetime in seconds for any single trail entry. The renderer
    /// uses it to compute fade; the controller uses it to drop expired entries
    /// during garbage-collection passes.
    private let trailLifetime: TimeInterval = 0.45
    /// Skip points that landed within this many AppKit points of the previous
    /// trail entry. Avoids spamming the array on every micro-jitter.
    private let trailMinPointDistance: CGFloat = 1.5


    init(
        minimumPointDistance: CGFloat = 3,
        strokeWidth: CGFloat = 8,
        strokeOpacity: Double = 0.34,
        eventSource: EventSource = .system,
        warpSystemCursor: ((CGPoint) -> Void)? = nil
    ) {
        self.minimumPointDistance = minimumPointDistance
        self.strokeWidth = strokeWidth
        self.strokeOpacity = strokeOpacity
        self.eventSource = eventSource
        // Resolved here rather than as a default argument, which is evaluated
        // outside the main actor.
        self.warpSystemCursor = warpSystemCursor ?? Self.warpLiveSystemCursor(toQuartzPoint:)
    }

    deinit {
        watchdogWorkItem?.cancel()
        stopEventTap()
    }

    @discardableResult
    func begin(
        source: PickyInkCaptureSource,
        origin: CGPoint = NSEvent.mouseLocation,
        priorCapture: PickyInkCapture? = nil
    ) -> Bool {
        if isActive {
            _ = finish(warpSystemCursor: false)
        }
        let seededStrokes = (priorCapture?.strokes ?? []).filter { !$0.points.isEmpty }
        session = Session(
            id: "ink-\(UUID().uuidString)",
            source: source,
            startedAt: priorCapture?.startedAt ?? Date(),
            virtualCursor: origin,
            seededStrokes: seededStrokes
        )
        guard startEventTapIfNeeded() else {
            session = nil
            publishState()
            return false
        }
        scheduleWatchdogIfNeeded(for: source)
        publishState()
        return true
    }

    /// Pre-installs (or reuses) the shared suppressing event tap without arming
    /// a capture session. Called when Accessibility permission is granted so the
    /// first PTT / Quick Input draw doesn't leak its opening mouse-down while a
    /// fresh tap is still being created.
    @discardableResult
    func ensureEventTapInstalled() -> Bool {
        startEventTapIfNeeded()
    }

    /// Tears the shared tap down entirely (permission loss / app stop). Any
    /// in-flight capture is abandoned first.
    func teardownEventTap() {
        cancelWatchdog()
        let abandonedSession = session
        session = nil
        stopEventTap()
        if let abandonedSession {
            releaseFrozenCursor(of: abandonedSession)
        }
        publishState()
    }

    /// Ends the session and returns its ink. With `warpSystemCursor`, a system
    /// cursor frozen by suppressed motion is moved to where the virtual cursor
    /// ended before the inactive state is published, so everything that reads
    /// `NSEvent.mouseLocation` next (overlay, bubbles, screen context) already
    /// sees the release point instead of the press point.
    func finish(warpSystemCursor: Bool = false) -> PickyInkCapture? {
        guard let finishedSession = session else { return nil }
        session = nil
        cancelWatchdog()
        if warpSystemCursor {
            releaseFrozenCursor(of: finishedSession)
        }
        publishState()

        let strokes = capturedStrokes(for: finishedSession)
        guard !strokes.isEmpty else { return nil }
        return PickyInkCapture(
            id: finishedSession.id,
            source: finishedSession.source,
            startedAt: finishedSession.startedAt,
            endedAt: Date(),
            strokes: strokes
        )
    }

    /// Abandons the session without returning ink. The cursor is still
    /// released: a cancelled capture froze it exactly like a finished one, and
    /// leaving it would snap the pointer back to the press point until the
    /// next physical move.
    func cancel() {
        guard let cancelledSession = session else { return }
        session = nil
        cancelWatchdog()
        releaseFrozenCursor(of: cancelledSession)
        publishState()
    }

    private func releaseFrozenCursor(of endedSession: Session) {
        guard let point = endedSession.pendingCursorWarpQuartzPoint else { return }
        warpSystemCursor(point)
    }

    /// Moves the live system cursor without posting an event, then
    /// re-associates mouse and cursor so the motion right after the warp is
    /// not swallowed by the post-warp suppression interval. Both calls apply
    /// synchronously, unlike posting a positioned `mouseMoved`.
    nonisolated static func warpLiveSystemCursor(toQuartzPoint point: CGPoint) {
        guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return }
        CGWarpMouseCursorPosition(point)
        CGAssociateMouseAndMouseCursorPosition(1)
    }

    private func scheduleWatchdogIfNeeded(for source: PickyInkCaptureSource) {
        cancelWatchdog()
        guard source == .voice else { return }
        let workItem = DispatchWorkItem { [weak self] in
            guard let self, self.isActive else { return }
            print("⚠️ Picky ink: voice capture exceeded safety ceiling; force-cancelling")
            self.cancel()
        }
        watchdogWorkItem = workItem
        DispatchQueue.main.asyncAfter(deadline: .now() + voiceSessionSafetyTimeout, execute: workItem)
    }

    private func cancelWatchdog() {
        watchdogWorkItem?.cancel()
        watchdogWorkItem = nil
    }

    private func startEventTapIfNeeded() -> Bool {
        if eventSource == .simulated { return true }
        guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return false }
        guard eventTap == nil else { return true }
        let eventTypes: [CGEventType] = [
            .mouseMoved,
            .leftMouseDown,
            .leftMouseUp,
            .leftMouseDragged,
            .rightMouseDown,
            .rightMouseUp,
            .rightMouseDragged,
            .otherMouseDown,
            .otherMouseUp,
            .otherMouseDragged,
            .scrollWheel
        ]
        let eventMask = eventTypes.reduce(CGEventMask(0)) { mask, eventType in
            mask | (CGEventMask(1) << eventType.rawValue)
        }

        let callback: CGEventTapCallBack = { _, eventType, event, userInfo in
            guard let userInfo else { return Unmanaged.passUnretained(event) }
            let controller = Unmanaged<PickyInkCaptureController>
                .fromOpaque(userInfo)
                .takeUnretainedValue()
            return controller.handleEventTap(eventType: eventType, event: event)
        }

        guard let tap = CGEvent.tapCreate(
            tap: .cgSessionEventTap,
            place: .headInsertEventTap,
            options: .defaultTap,
            eventsOfInterest: eventMask,
            callback: callback,
            userInfo: Unmanaged.passUnretained(self).toOpaque()
        ) else {
            print("⚠️ Picky ink: couldn't create mouse event tap")
            return false
        }

        guard let source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0) else {
            CFMachPortInvalidate(tap)
            print("⚠️ Picky ink: couldn't create event tap run loop source")
            return false
        }

        eventTap = tap
        eventTapRunLoopSource = source
        CFRunLoopAddSource(CFRunLoopGetMain(), source, .commonModes)
        CGEvent.tapEnable(tap: tap, enable: true)
        return true
    }

    private func stopEventTap() {
        if let eventTapRunLoopSource {
            CFRunLoopRemoveSource(CFRunLoopGetMain(), eventTapRunLoopSource, .commonModes)
            self.eventTapRunLoopSource = nil
        }
        if let eventTap {
            CFMachPortInvalidate(eventTap)
            self.eventTap = nil
        }
    }

    private func handleEventTap(eventType: CGEventType, event: CGEvent) -> Unmanaged<CGEvent>? {
        if eventType == .tapDisabledByTimeout || eventType == .tapDisabledByUserInput {
            if let eventTap {
                CGEvent.tapEnable(tap: eventTap, enable: true)
            }
            handleTapInterruption()
            return nil
        }

        // Fast path: no capture armed — the app underneath owns every event.
        // Keeps the always-installed tap cheap while ink is idle.
        guard session != nil else { return Unmanaged.passUnretained(event) }

        let quartzPoint = event.location
        let point = appKitPoint(forQuartzPoint: quartzPoint) ?? NSEvent.mouseLocation
        switch handleMouseEvent(eventType: eventType, quartzPoint: quartzPoint, appKitPoint: point) {
        case .passThrough:
            return Unmanaged.passUnretained(event)
        case .suppress:
            return nil
        }
    }

    /// Applies one mouse event to the armed session and says whether the app
    /// underneath should receive it. Internal so tests can drive a
    /// `.simulated` controller without a live tap.
    @discardableResult
    func handleMouseEvent(
        eventType: CGEventType,
        quartzPoint: CGPoint,
        appKitPoint point: CGPoint
    ) -> PickyInkGestureAction {
        guard var currentSession = session else { return .passThrough }
        let input = Self.gestureInput(for: eventType)
        let overPassThrough = shouldPassThroughMouseEvent(point, currentSession.source)
        let decision = PickyInkGesturePolicy.decide(
            phase: currentSession.gesture,
            input: input,
            isOverPassThroughRegion: overPassThrough
        )
        currentSession.gesture = decision.phase
        switch decision.action {
        case .passThrough:
            currentSession.pendingCursorWarpQuartzPoint = nil
        case .suppress:
            currentSession.pendingCursorWarpQuartzPoint = quartzPoint
        }
        session = currentSession

        switch decision.strokeCommand {
        case .begin:
            beginPotentialStroke(at: point)
        case .update:
            updatePotentialStroke(to: point)
        case .finish:
            finishPotentialStroke(at: point)
        case nil:
            moveVirtualCursor(to: point)
        }

        return decision.action
    }

    private static func gestureInput(for eventType: CGEventType) -> PickyInkGestureInput {
        switch eventType {
        case .leftMouseDown: return .leftDown
        case .leftMouseDragged: return .leftDragged
        case .leftMouseUp: return .leftUp
        case .mouseMoved: return .moved
        default: return .other
        }
    }

    /// The tap was disabled (timeout or secure input) and is being re-enabled.
    /// Internal so tests can drive a `.simulated` controller through it.
    func handleTapInterruption() {
        // While the tap was off, motion reached the app and macOS published the
        // cursor itself; a warp point recorded before would now pull the
        // pointer back to where it was.
        if var current = session {
            current.pendingCursorWarpQuartzPoint = nil
            session = current
        }
        // The suppression window was interrupted; abandon any in-flight
        // gesture so a half-captured drag can neither leak nor draw a stray
        // stroke once the tap comes back.
        invalidateActiveGesture()
    }

    private func invalidateActiveGesture() {
        guard var current = session else { return }
        current.gesture = .invalid
        current.activeStrokeOrigin = nil
        current.activeStrokePoints = []
        current.lastAcceptedPoint = nil
        current.didCrossThreshold = false
        current.thresholdFeedbackPoint = nil
        session = current
        publishState()
    }

    private func appKitPoint(forQuartzPoint quartzPoint: CGPoint) -> CGPoint? {
        for screen in NSScreen.screens {
            guard let displayID = screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? CGDirectDisplayID else {
                continue
            }
            let quartzBounds = CGDisplayBounds(displayID)
            guard quartzBounds.insetBy(dx: -1, dy: -1).contains(quartzPoint) else { continue }
            let localX = quartzPoint.x - quartzBounds.origin.x
            let localYFromTop = quartzPoint.y - quartzBounds.origin.y
            return CGPoint(
                x: screen.frame.origin.x + localX,
                y: screen.frame.origin.y + screen.frame.height - localYFromTop
            )
        }
        return nil
    }

    private func moveVirtualCursor(to point: CGPoint) {
        guard var current = session else { return }
        current.virtualCursor = point
        if current.activeStrokeOrigin == nil {
            appendCursorTrailPoint(point)
        }
        session = current
        publishState()
    }

    private func beginPotentialStroke(at point: CGPoint) {
        guard var current = session else { return }
        current.virtualCursor = point
        current.activeStrokeOrigin = point
        // A mouse-down is already a mark: a click stays a single-point mark,
        // and dragging extends it into a freehand stroke.
        current.activeStrokePoints = [point]
        current.lastAcceptedPoint = point
        current.didCrossThreshold = true
        current.thresholdFeedbackPoint = point
        // Don't let the trail bleed into the real stroke about to be drawn.
        cursorTrailPoints.removeAll(keepingCapacity: true)
        session = current
        publishState()
    }

    private func updatePotentialStroke(to point: CGPoint) {
        guard var current = session else { return }
        current.virtualCursor = point
        guard current.activeStrokeOrigin != nil else {
            session = current
            publishState()
            return
        }

        if let lastAcceptedPoint = current.lastAcceptedPoint {
            let distance = hypot(point.x - lastAcceptedPoint.x, point.y - lastAcceptedPoint.y)
            guard distance >= minimumPointDistance else {
                session = current
                publishState()
                return
            }
        }
        current.activeStrokePoints.append(point)
        current.lastAcceptedPoint = point
        session = current
        publishState()
    }

    private func finishPotentialStroke(at point: CGPoint) {
        guard var current = session else { return }
        current.virtualCursor = point
        if let lastAcceptedPoint = current.lastAcceptedPoint,
           hypot(point.x - lastAcceptedPoint.x, point.y - lastAcceptedPoint.y) >= minimumPointDistance {
            current.activeStrokePoints.append(point)
        }

        if !current.activeStrokePoints.isEmpty {
            current.completedStrokes.append(current.activeStrokePoints)
        }
        current.activeStrokeOrigin = nil
        current.activeStrokePoints = []
        current.lastAcceptedPoint = nil
        current.didCrossThreshold = false
        current.thresholdFeedbackPoint = nil
        session = current
        publishState()
    }

    private func publishState() {
        guard let session else {
            cursorTrailPoints.removeAll(keepingCapacity: false)
            onStateChange(.inactive)
            return
        }
        let strokes = capturedStrokes(for: session).map { stroke in
            PickyInkOverlayStroke(
                id: stroke.id,
                points: stroke.points.map { CGPoint(x: $0.x, y: $0.y) },
                strokeWidth: CGFloat(stroke.strokeWidth),
                opacity: stroke.opacity
            )
        }
        // Hide the trail entirely while the user is mid-stroke — the real
        // ink is being drawn at the same coordinates and would clash.
        let trail = session.activeStrokeOrigin == nil ? cursorTrailPoints : []
        onStateChange(PickyInkOverlayState(
            isActive: true,
            source: session.source,
            virtualCursorGlobalPoint: session.virtualCursor,
            strokes: strokes,
            didCrossThreshold: session.didCrossThreshold,
            thresholdFeedbackGlobalPoint: session.thresholdFeedbackPoint,
            cursorTrailPoints: trail
        ))
    }

    private func appendCursorTrailPoint(_ point: CGPoint) {
        let now = CACurrentMediaTime()
        if let last = cursorTrailPoints.last,
           hypot(point.x - last.point.x, point.y - last.point.y) < trailMinPointDistance {
            return
        }
        cursorTrailPoints.append(
            PickyInkCursorTrailPoint(id: UUID(), point: point, capturedAt: now)
        )
        // GC: drop entries past their lifetime so the array doesn't grow
        // unbounded if the user idles the mouse for a long time.
        let cutoff = now - trailLifetime
        if let firstFresh = cursorTrailPoints.firstIndex(where: { $0.capturedAt >= cutoff }), firstFresh > 0 {
            cursorTrailPoints.removeFirst(firstFresh)
        }
    }

    private func capturedStrokes(for session: Session) -> [PickyInkCaptureStroke] {
        let appendedPointLists = capturedStrokePointLists(for: session)
        let appendedStrokes = appendedPointLists.enumerated().map { index, points in
            PickyInkCaptureStroke(
                id: "\(session.id)-stroke-\(session.seededStrokes.count + index + 1)",
                source: session.source,
                points: points.map(PickyCGPoint.init),
                strokeWidth: Double(strokeWidth),
                opacity: strokeOpacity
            )
        }
        return session.seededStrokes + appendedStrokes
    }

    private func capturedStrokePointLists(for session: Session) -> [[CGPoint]] {
        var pointLists = session.completedStrokes.filter { !$0.isEmpty }
        if !session.activeStrokePoints.isEmpty {
            pointLists.append(session.activeStrokePoints)
        }
        return pointLists
    }
}
