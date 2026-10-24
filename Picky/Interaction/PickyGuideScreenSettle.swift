//
//  PickyGuideScreenSettle.swift
//  Picky
//
//  When a guide step's follow-up capture may run (docs/device-control-design.md 8.1).
//  A click often starts a page load, a sheet, or an animation that takes a second or
//  more, so capturing right after the click shows the screen the user just left. The
//  tracker waits until the screen has changed and then stopped changing, within bounds.
//

import Foundation

/// Decides, sample by sample, whether the screen has settled after a guide click. Pure:
/// the caller supplies the difference of each fingerprint sample against the screen at
/// the click (`fromBaseline`) and against the previous sample (`fromPrevious`).
struct PickyGuideScreenSettleTracker: Equatable {
    /// Never capture sooner than this; most clicks react within it.
    static let minimumWait: TimeInterval = 1.0
    /// Capture by then whatever the screen does (a playing video never settles).
    static let maximumWait: TimeInterval = 4.0
    /// How long the screen must stay still to count as settled.
    static let stableDuration: TimeInterval = 0.8
    /// With no visible change at all, still wait this long: a load may start late.
    static let noChangeGrace: TimeInterval = 2.0
    /// Time between fingerprint samples.
    static let sampleInterval: TimeInterval = 0.3

    /// A sample differs from the click-time screen this much: the click did something.
    static let changedFraction = 0.004
    static let changedMeanDifference = 0.8
    /// Consecutive samples differ less than this: nothing is moving.
    static let quietFraction = 0.002
    static let quietMeanDifference = 0.4

    private(set) var sawChange = false
    private var stableSince: TimeInterval?
    private var lastElapsed: TimeInterval = 0

    /// Feeds one sample taken `elapsed` seconds after the click. Returns true once the
    /// follow-up capture should run.
    mutating func observe(
        elapsed: TimeInterval,
        fromBaseline: PickyAnnotationSceneDifferenceMetrics,
        fromPrevious: PickyAnnotationSceneDifferenceMetrics
    ) -> Bool {
        defer { lastElapsed = elapsed }
        if fromBaseline.globalChangedFraction >= Self.changedFraction
            || fromBaseline.globalMeanDifference >= Self.changedMeanDifference {
            sawChange = true
        }
        let isQuiet = fromPrevious.globalChangedFraction < Self.quietFraction
            && fromPrevious.globalMeanDifference < Self.quietMeanDifference
        if isQuiet {
            // Still since the previous sample, so the quiet stretch began there.
            if stableSince == nil { stableSince = lastElapsed }
        } else {
            stableSince = nil
        }
        if elapsed >= Self.maximumWait { return true }
        guard elapsed >= Self.minimumWait, let stableSince else { return false }
        let stableFor = elapsed - stableSince
        guard stableFor >= Self.stableDuration else { return false }
        return sawChange || elapsed >= Self.noChangeGrace
    }
}
