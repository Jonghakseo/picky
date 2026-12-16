//
//  PickyDeviceControlMascotBridge.swift
//  Picky
//
//  Connects the device control presenter to the mascot (design 8.5, plan section 5). The reducer
//  owns who holds the mascot: this bridge only sends it a device-control pointer request, waits
//  for the overlay to report that the mascot landed, and publishes the one-shot effects (press,
//  shake) the mascot plays. CompanionManager owns the one instance and gives it its event sink.
//

import Combine
import CoreGraphics
import Foundation

@MainActor
final class PickyDeviceControlMascotBridge: ObservableObject {
    enum Effect: Equatable {
        /// The mascot presses the element.
        case press
        /// The mascot shakes its head: the step did not work.
        case shake
    }

    /// One effect to play. `id` changes on every request, so asking for the same effect twice still plays twice.
    struct EffectRequest: Equatable {
        let id: Int
        let effect: Effect
    }

    typealias EventSink = @MainActor (PickyInteractionEvent, PickyInteractionCorrelation) -> Void

    @Published private(set) var effectRequest: EffectRequest?

    /// Wired by `CompanionManager` to `interactionCoordinator.accept`.
    var sink: EventSink?

    /// The pointer this bridge currently holds with the reducer.
    private(set) var pointerID: String?
    /// How fast the mascot flies for this bridge: the pace of the last `fly`, kept for the park that follows it.
    private var pace: PickyPointerFlightPace = PickyDeviceControlActionSpeed.standard.pacing.flight
    private var arrivalWaiters: [String: CheckedContinuation<Bool, Never>] = [:]
    private var pointerCount = 0
    private var effectCount = 0

    init(sink: EventSink? = nil) {
        self.sink = sink
    }

    func isHolding(pointerID id: String) -> Bool { pointerID == id }

    /// The pace the overlay flies `id` at; nil when this bridge does not hold that pointer.
    func flightPace(pointerID id: String) -> PickyPointerFlightPace? { isHolding(pointerID: id) ? pace : nil }

    /// Asks the mascot to fly to `location` (global AppKit coordinates) and resolves when the overlay reports
    /// the landing (true), when `timeout` passes first (false), or when the calling task is cancelled (false).
    /// Any pointer an agent was showing is replaced by this one.
    func fly(
        to location: CGPoint,
        displayFrame: CGRect,
        timeout: Duration,
        pace: PickyPointerFlightPace = PickyDeviceControlActionSpeed.standard.pacing.flight,
        sleep: @escaping (Duration) async throws -> Void = { try await Task.sleep(for: $0) }
    ) async -> Bool {
        self.pace = pace
        pointerCount += 1
        let id = "device-control-\(pointerCount)"
        pointerID = id
        var timeoutTask: Task<Void, Never>?
        let arrived = await withTaskCancellationHandler {
            await withCheckedContinuation { (continuation: CheckedContinuation<Bool, Never>) in
                arrivalWaiters[id] = continuation
                timeoutTask = Task { @MainActor [weak self] in
                    try? await sleep(timeout)
                    guard !Task.isCancelled else { return }
                    self?.settleArrival(id, arrived: false)
                }
                let target = PickyPointerTarget(
                    id: id,
                    source: .deviceControl,
                    screenLocation: location,
                    displayFrame: displayFrame,
                    bubbleText: "",
                    duration: 0,
                    returnsToCursor: false,
                    parksAtTarget: false
                )
                sink?(.pointerRequested(target), PickyInteractionCorrelation(pointerID: id, source: .pointer))
            }
        } onCancel: {
            Task { @MainActor [weak self] in self?.settleArrival(id, arrived: false) }
        }
        timeoutTask?.cancel()
        return arrived
    }

    /// Moves the mascot to its waiting spot between two runs of one caller (design 8.12) and keeps it there. It does
    /// not wait for the landing, and unlike `fly` it lets any other pointer take the mascot meanwhile.
    func park(at location: CGPoint, displayFrame: CGRect) {
        pointerCount += 1
        let id = "device-control-wait-\(pointerCount)"
        if let previous = pointerID { settleArrival(previous, arrived: false) }
        pointerID = id
        let target = PickyPointerTarget(
            id: id,
            source: .deviceControlWaiting,
            screenLocation: location,
            displayFrame: displayFrame,
            bubbleText: "",
            duration: 0,
            returnsToCursor: false,
            parksAtTarget: false
        )
        sink?(.pointerRequested(target), PickyInteractionCorrelation(pointerID: id, source: .pointer))
    }

    /// The overlay reports that the mascot landed on the device-control pointer.
    func arrived(pointerID id: String) {
        settleArrival(id, arrived: true)
    }

    func press() { publish(.press) }

    func shake() { publish(.shake) }

    /// The run ended: the mascot goes back to following the cursor. With `ifHolding`, only that pointer is
    /// released, so a late release cannot take the mascot from a run that started since.
    func release(ifHolding expected: String? = nil) {
        guard let id = pointerID, expected == nil || expected == id else { return }
        pointerID = nil
        settleArrival(id, arrived: false)
        sink?(.pointerCancelled(pointerID: id, reason: .unknown), PickyInteractionCorrelation(pointerID: id, source: .pointer))
    }

    private func settleArrival(_ id: String, arrived: Bool) {
        arrivalWaiters.removeValue(forKey: id)?.resume(returning: arrived)
    }

    private func publish(_ effect: Effect) {
        effectCount += 1
        effectRequest = EffectRequest(id: effectCount, effect: effect)
    }
}
