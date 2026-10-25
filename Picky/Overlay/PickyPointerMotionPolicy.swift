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
}
