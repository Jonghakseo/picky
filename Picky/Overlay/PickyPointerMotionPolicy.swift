//
//  PickyPointerMotionPolicy.swift
//  Picky
//
//  Reduce Motion decisions for the mascot's pointer flights, split out of BlueCursorView.
//

import Foundation

/// How long a mascot flight takes: distance over speed, clamped so a very short hop does not drag with the eased
/// curve and a long one does not take forever.
struct PickyPointerFlightPace: Equatable, Sendable {
    var pointsPerSecond: Double
    var shortest: TimeInterval
    var longest: TimeInterval

    /// Pointing and guide flights: short hops are quick, long flights more dramatic.
    static let standard = PickyPointerFlightPace(pointsPerSecond: 800, shortest: 0.35, longest: 1.4)
}

enum PickyPointerMotionPolicy {
    static func shouldAnimateTravel(reduceMotion: Bool) -> Bool { !reduceMotion }

    static func shouldAnimateMascot(reduceMotion: Bool, requested: Bool) -> Bool {
        requested && !reduceMotion
    }

    static func bubbleDismissalDelay(reduceMotion: Bool) -> TimeInterval {
        reduceMotion ? 0 : DS.Animation.fast
    }

    /// Seconds a flight of `distance` points takes. A device control run flies at the pace of the user's action
    /// speed (`PickyDeviceControlActionSpeed`, design 8.12); everything else at `standard`.
    static func flightDuration(distance: CGFloat, pace: PickyPointerFlightPace = .standard) -> TimeInterval {
        min(max(Double(distance) / pace.pointsPerSecond, pace.shortest), pace.longest)
    }
}
