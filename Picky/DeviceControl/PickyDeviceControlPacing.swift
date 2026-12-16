//
//  PickyDeviceControlPacing.swift
//  Picky
//
//  How a `picky device` input step waits for the mascot (docs/device-control-design.md 8.9, 8.12). The ring on the
//  element and the operated-window border appear before the input goes at every speed, so the user always sees
//  where Picky acts; the speed only decides how long the input waits for the mascot to land and press, and how fast
//  the mascot flies. The user picks it in Hub > Settings > Operate apps.
//

import Foundation

enum PickyDeviceControlActionSpeed: String, Codable, CaseIterable, Equatable, Sendable {
    /// The input goes after the mascot lands and presses, as every step did before speeds existed.
    case deliberate
    /// The input waits for a short flight within one window, never for a long one or for the press.
    case balanced
    /// The input goes at once; the mascot follows and presses when it lands.
    case fast

    static let standard: PickyDeviceControlActionSpeed = .balanced

    var titleKey: String {
        switch self {
        case .deliberate: "settings.deviceControl.actionSpeed.deliberate"
        case .balanced: "settings.deviceControl.actionSpeed.balanced"
        case .fast: "settings.deviceControl.actionSpeed.fast"
        }
    }

    var pacing: PickyDeviceControlPacing {
        switch self {
        case .deliberate:
            PickyDeviceControlPacing(
                flight: PickyPointerFlightPace(pointsPerSecond: 800, shortest: 0.2, longest: 1.4),
                landingWait: .milliseconds(1850),
                pressHold: .milliseconds(150)
            )
        case .balanced:
            // Most steps hop to a control of the same window, 0.2 to 0.5 s at 800 pt/s: those still land before the
            // input goes. A longer flight is cut to 0.8 s so the mascot reaches the element soon after the input.
            PickyDeviceControlPacing(
                flight: PickyPointerFlightPace(pointsPerSecond: 800, shortest: 0.2, longest: 0.8),
                landingWait: .milliseconds(500),
                pressHold: nil
            )
        case .fast:
            PickyDeviceControlPacing(
                flight: PickyPointerFlightPace(pointsPerSecond: 1600, shortest: 0.12, longest: 0.4),
                landingWait: .zero,
                pressHold: nil
            )
        }
    }
}

/// One speed's numbers. Every wait here starts when the presenter's `approach` is called.
struct PickyDeviceControlPacing: Equatable, Sendable {
    /// How fast the mascot flies to the element.
    var flight: PickyPointerFlightPace
    /// The longest the input waits for the mascot to land. Zero sends it at once.
    var landingWait: Duration
    /// How long the mascot stays pressed before the input goes; nil when the input does not wait for the press
    /// (the press then plays when the mascot lands, if its step is still running).
    var pressHold: Duration?
}

/// Lets an input step wait a bounded time for the mascot's landing without owning the flight: the flight settles
/// the gate when it lands or gives up, and a waiter that stops waiting first (its limit passed, or its task was
/// cancelled) leaves the flight going.
@MainActor
final class PickyDeviceControlLandingGate {
    private var landed: Bool?
    private var waiter: CheckedContinuation<Bool, Never>?

    func settle(landed: Bool) {
        guard self.landed == nil else { return }
        self.landed = landed
        resumeWaiter(landed)
    }

    /// True when the mascot landed within `limit`; false when it did not, gave up, or the calling task was cancelled.
    func wait(atMost limit: Duration, sleep: @escaping (Duration) async throws -> Void) async -> Bool {
        if let landed { return landed }
        guard limit > .zero, !Task.isCancelled else { return false }
        let timer = Task { @MainActor [weak self] in
            try? await sleep(limit)
            guard !Task.isCancelled else { return }
            self?.resumeWaiter(false)
        }
        defer { timer.cancel() }
        return await withTaskCancellationHandler {
            await withCheckedContinuation { (continuation: CheckedContinuation<Bool, Never>) in
                if let landed {
                    continuation.resume(returning: landed)
                } else {
                    waiter = continuation
                }
            }
        } onCancel: {
            Task { @MainActor [weak self] in self?.resumeWaiter(false) }
        }
    }

    private func resumeWaiter(_ value: Bool) {
        waiter?.resume(returning: value)
        waiter = nil
    }
}
