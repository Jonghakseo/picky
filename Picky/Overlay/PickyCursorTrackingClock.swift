//
//  PickyCursorTrackingClock.swift
//  Picky
//
//  Frame clock and per-frame bookkeeping for the cursor overlay.
//
//  The overlay follows the pointer by sampling it once per display frame. A
//  plain `Timer.scheduledTimer` only fires in the default run loop mode, so the
//  overlay froze at the drag origin whenever Picky's main run loop entered
//  event tracking (window drags, scrolling, menus) and jumped after mouse-up.
//  This clock runs in `.common` modes and is aligned to the display refresh.
//

import AppKit
import Combine
import QuartzCore

@MainActor
final class PickyCursorTrackingClock {
    /// Matches the previous 60 Hz timer so ProMotion displays do not double
    /// the main-thread work; the follow spring interpolates between samples.
    static let preferredFramesPerSecond: Float = 60

    private var displayLink: CADisplayLink?
    private var fallbackTimer: Timer?
    private var onTick: (() -> Void)?

    var isRunning: Bool { displayLink != nil || fallbackTimer != nil }

    /// Starts ticking on `screen`'s refresh. Restarting replaces the handler.
    func start(on screen: NSScreen?, onTick: @escaping () -> Void) {
        stop()
        self.onTick = onTick
        if let screen {
            let link = screen.displayLink(target: PickyCursorTrackingClockProxy(clock: self), selector: #selector(PickyCursorTrackingClockProxy.tick(_:)))
            let fps = Self.preferredFramesPerSecond
            link.preferredFrameRateRange = CAFrameRateRange(minimum: fps / 2, maximum: fps, preferred: fps)
            link.add(to: .main, forMode: .common)
            displayLink = link
            return
        }
        // No matching screen (display just went away): keep the same cadence
        // with a common-mode timer until the overlay rebuilds for new screens.
        let timer = Timer(timeInterval: 1.0 / Double(Self.preferredFramesPerSecond), repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.fire() }
        }
        RunLoop.main.add(timer, forMode: .common)
        fallbackTimer = timer
    }

    func stop() {
        displayLink?.invalidate()
        displayLink = nil
        fallbackTimer?.invalidate()
        fallbackTimer = nil
        onTick = nil
    }

    fileprivate func fire() {
        onTick?()
    }

    isolated deinit {
        stop()
    }
}

/// The display link retains its target; this proxy keeps that from retaining
/// the clock so a missed `stop()` cannot keep the overlay ticking forever.
private final class PickyCursorTrackingClockProxy: NSObject {
    weak var clock: PickyCursorTrackingClock?

    init(clock: PickyCursorTrackingClock) {
        self.clock = clock
    }

    @objc func tick(_ link: CADisplayLink) {
        guard let clock else {
            link.invalidate()
            return
        }
        clock.fire()
    }
}

/// Detects a sustained side-to-side pointer shake. Pure value state so the
/// overlay can sample it every frame without writing SwiftUI `@State`.
struct PickyCursorShakeDetector {
    static let requiredDuration: TimeInterval = 2.0
    static let minimumSpeed: CGFloat = 720
    static let minimumDominantDelta: CGFloat = 5.5
    static let requiredDirectionChanges = 8
    static let activeGapTolerance: TimeInterval = 0.25
    static let minimumDirectionChangeInterval: TimeInterval = 0.08

    let minimumSampleInterval: TimeInterval

    private var windowStartAt: TimeInterval?
    private var lastSampleLocation: CGPoint?
    private var lastSampleAt: TimeInterval
    private var lastActiveAt: TimeInterval = 0
    private var lastDirection = 0
    private var lastDirectionChangeAt: TimeInterval = 0
    private var directionChanges = 0

    init(minimumSampleInterval: TimeInterval, now: TimeInterval) {
        self.minimumSampleInterval = minimumSampleInterval
        self.lastSampleAt = now
    }

    /// Feeds one pointer sample. Returns true when the shake should trigger;
    /// `reactionUntil` suppresses a new trigger while a reaction is showing.
    mutating func sample(location: CGPoint, now: TimeInterval, reactionUntil: TimeInterval) -> Bool {
        guard let previousLocation = lastSampleLocation else {
            lastSampleLocation = location
            lastSampleAt = now
            return false
        }
        defer {
            lastSampleLocation = location
            lastSampleAt = now
        }

        let dt = max(now - lastSampleAt, minimumSampleInterval)
        let dx = location.x - previousLocation.x
        let dy = location.y - previousLocation.y
        let dominantDelta = abs(dx) >= abs(dy) ? dx : dy
        let speed = hypot(dx, dy) / CGFloat(dt)
        let isActiveSample = speed >= Self.minimumSpeed && abs(dominantDelta) >= Self.minimumDominantDelta

        guard isActiveSample else {
            if let windowStartAt, now - max(lastActiveAt, windowStartAt) > Self.activeGapTolerance {
                reset(keepingLastSample: true, now: now)
            }
            return false
        }

        if windowStartAt == nil || now - lastActiveAt > Self.activeGapTolerance {
            windowStartAt = now
            directionChanges = 0
            lastDirection = 0
            lastDirectionChangeAt = 0
        }

        let direction = dominantDelta > 0 ? 1 : -1
        if lastDirection != 0,
           direction != lastDirection,
           now - lastDirectionChangeAt > Self.minimumDirectionChangeInterval {
            directionChanges += 1
            lastDirectionChangeAt = now
        }
        lastDirection = direction
        lastActiveAt = now

        guard let windowStartAt,
              now - windowStartAt >= Self.requiredDuration,
              directionChanges >= Self.requiredDirectionChanges,
              now >= reactionUntil else {
            return false
        }
        reset(keepingLastSample: true, now: now)
        return true
    }

    mutating func reset(keepingLastSample: Bool = false, now: TimeInterval) {
        windowStartAt = nil
        lastActiveAt = 0
        lastDirection = 0
        lastDirectionChangeAt = 0
        directionChanges = 0
        if !keepingLastSample {
            lastSampleLocation = nil
            lastSampleAt = now
        }
    }
}

/// Reference-held tracking state for one overlay view. Nothing here is
/// published: per-frame bookkeeping must not invalidate the overlay body.
@MainActor
final class PickyCursorTrackingModel: ObservableObject {
    let clock = PickyCursorTrackingClock()
    var shakeDetector = PickyCursorShakeDetector(
        minimumSampleInterval: 1.0 / Double(PickyCursorTrackingClock.preferredFramesPerSecond),
        now: ProcessInfo.processInfo.systemUptime
    )
}
