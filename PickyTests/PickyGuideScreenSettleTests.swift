import Foundation
import Testing
@testable import Picky

/// When the guide's follow-up capture runs after a click (docs/device-control-design.md 8.1).
struct PickyGuideScreenSettleTests {
    private let still = PickyAnnotationSceneDifferenceMetrics(globalChangedFraction: 0, globalMeanDifference: 0, roiChangedFraction: nil, roiMeanDifference: nil)
    private let moved = PickyAnnotationSceneDifferenceMetrics(globalChangedFraction: 0.2, globalMeanDifference: 12, roiChangedFraction: nil, roiMeanDifference: nil)

    /// Feeds samples every 0.3 s; `changes(t)` says whether the screen moved since the previous sample,
    /// `differsFromClick(t)` whether it differs from the screen at the click. Returns when it settled.
    private func settleTime(changes: (Double) -> Bool, differsFromClick: (Double) -> Bool) -> Double? {
        var tracker = PickyGuideScreenSettleTracker()
        for sample in 1...40 {
            // Whole-millisecond steps keep the arithmetic exact.
            let t = Double(sample) * (PickyGuideScreenSettleTracker.sampleInterval * 1000).rounded() / 1000
            let ready = tracker.observe(
                elapsed: t,
                fromBaseline: differsFromClick(t) ? moved : still,
                fromPrevious: changes(t) ? moved : still
            )
            if ready { return t }
        }
        return nil
    }

    @Test func waitsForAPageThatLoadsForTwoSecondsInsteadOfCapturingTheOldScreen() throws {
        // The click starts a load at 0.3 s that keeps repainting until 2.1 s.
        let settled = try #require(settleTime(changes: { $0 <= 2.1 }, differsFromClick: { $0 >= 0.3 }))
        #expect(settled >= 2.1 + PickyGuideScreenSettleTracker.stableDuration - 0.001)
        #expect(settled < PickyGuideScreenSettleTracker.maximumWait)
    }

    @Test func aQuickChangeIsCapturedAfterTheMinimumWait() throws {
        // A menu opens at once and stays still.
        let settled = try #require(settleTime(changes: { $0 <= 0.3 }, differsFromClick: { $0 >= 0.3 }))
        #expect(settled >= PickyGuideScreenSettleTracker.minimumWait)
        #expect(settled <= 1.5)
    }

    @Test func aClickWithNoVisibleEffectStillWaitsForALateLoad() throws {
        // Nothing changes at all: wait out the grace in case a load starts late.
        let settled = try #require(settleTime(changes: { _ in false }, differsFromClick: { _ in false }))
        #expect(settled >= PickyGuideScreenSettleTracker.noChangeGrace)
        #expect(settled < PickyGuideScreenSettleTracker.maximumWait)
    }

    @Test func aScreenThatNeverStopsMovingIsCapturedAtTheMaximumWait() throws {
        let settled = try #require(settleTime(changes: { _ in true }, differsFromClick: { _ in true }))
        #expect(abs(settled - PickyGuideScreenSettleTracker.maximumWait) < 0.31)
    }
}
