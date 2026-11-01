//
//  PickyPointerMotionPolicy.swift
//  Picky
//
//  Reduce Motion decisions for the mascot's pointer flights, split out of BlueCursorView.
//

import Foundation

enum PickyPointerMotionPolicy {
    static func shouldAnimateTravel(reduceMotion: Bool) -> Bool { !reduceMotion }

    static func shouldAnimateMascot(reduceMotion: Bool, requested: Bool) -> Bool {
        requested && !reduceMotion
    }

    static func bubbleDismissalDelay(reduceMotion: Bool) -> TimeInterval {
        reduceMotion ? 0 : DS.Animation.fast
    }

    /// Seconds a flight of `distance` points takes: short hops are quick, long flights more dramatic, clamped so
    /// a very short hop does not drag with the eased curve. A device control run hops from element to element of one
    /// window, often a row apart, and waits for each landing before it acts, so its floor is lower (design 8.12).
    static func flightDuration(distance: CGFloat, isDeviceControl: Bool) -> TimeInterval {
        let floor: TimeInterval = isDeviceControl ? 0.2 : 0.35
        return min(max(Double(distance) / 800.0, floor), 1.4)
    }
}
