//
//  PickyCursorShakeDetectorTests.swift
//  PickyTests
//

import CoreGraphics
import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyCursorShakeDetectorTests {
    private let frame: TimeInterval = 1.0 / 60.0

    /// Feeds a left-right shake (20 pt per frame, reversing every 6 frames)
    /// and returns the elapsed time of each trigger.
    private func shake(
        detector: inout PickyCursorShakeDetector,
        seconds: TimeInterval,
        step: CGFloat = 20,
        reactionUntil: (TimeInterval) -> TimeInterval = { _ in 0 }
    ) -> [TimeInterval] {
        var triggers: [TimeInterval] = []
        var x: CGFloat = 500
        let frames = Int(seconds / frame)
        for index in 0...frames {
            let now = Double(index) * frame
            if index > 0 { x += (index / 6).isMultiple(of: 2) ? step : -step }
            if detector.sample(location: CGPoint(x: x, y: 300), now: now, reactionUntil: reactionUntil(now)) {
                triggers.append(now)
            }
        }
        return triggers
    }

    @Test func sustainedShakeTriggersOnlyAfterTwoSeconds() {
        var detector = PickyCursorShakeDetector(minimumSampleInterval: frame, now: 0)
        let triggers = shake(detector: &detector, seconds: 2.5)

        #expect(triggers.count == 1)
        #expect((triggers.first ?? 0) >= PickyCursorShakeDetector.requiredDuration)
    }

    @Test func slowSideToSideMovementNeverTriggers() {
        var detector = PickyCursorShakeDetector(minimumSampleInterval: frame, now: 0)
        // 5 pt per frame is 300 pt/s, below the shake speed threshold.
        let triggers = shake(detector: &detector, seconds: 4, step: 5)

        #expect(triggers.isEmpty)
    }

    @Test func activeReactionSuppressesAnotherTrigger() {
        var detector = PickyCursorShakeDetector(minimumSampleInterval: frame, now: 0)
        let triggers = shake(detector: &detector, seconds: 2.5) { _ in .infinity }

        #expect(triggers.isEmpty)
    }

    @Test func idlePauseRestartsTheShakeWindow() {
        var detector = PickyCursorShakeDetector(minimumSampleInterval: frame, now: 0)
        #expect(shake(detector: &detector, seconds: 1.5).isEmpty)

        // The pointer rests; the next sample after the gap is not a shake sample.
        _ = detector.sample(location: CGPoint(x: 500, y: 300), now: 3, reactionUntil: 0)

        var continued = detector
        var x: CGFloat = 500
        var triggered = false
        for index in 1...60 {
            x += (index / 6).isMultiple(of: 2) ? 20 : -20
            triggered = triggered || continued.sample(
                location: CGPoint(x: x, y: 300),
                now: 3 + Double(index) * frame,
                reactionUntil: 0
            )
        }
        // One more second of shaking is not enough once the window restarted.
        #expect(!triggered)
    }
}
