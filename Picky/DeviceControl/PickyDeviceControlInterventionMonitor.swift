//
//  PickyDeviceControlInterventionMonitor.swift
//  Picky
//
//  Detects that the user took the target back while a run is active (docs/device-control-plan.md
//  7, item 9). Sources: global `leftMouseDown` and `keyDown` monitors, each event classified as
//  hardware or synthetic from its CGEvent source fields (`PickyDeviceControlInterventionPolicy.Origin`).
//  An app coming to the front is not a signal: Picky may operate the app in front, and an app can
//  raise itself. Never `mouseMoved`: a global monitor with that mask breaks hover for every Picky
//  window while Picky is inactive (AGENTS.md).
//

import AppKit

@MainActor
final class PickyDeviceControlInterventionMonitor: PickyDeviceControlIntervening {
    private(set) var interruption: PickyDeviceControlInterruption?

    private var watch = PickyDeviceControlInterventionPolicy.Watch()
    private var globalMonitor: Any?

    func begin() {
        end()
        interruption = nil
        watch = PickyDeviceControlInterventionPolicy.Watch()
        guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return }
        globalMonitor = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .keyDown]) { [weak self] event in
            let type = event.type
            let origin = Self.origin(of: event)
            Task { @MainActor [weak self] in
                guard let self else { return }
                if type == .leftMouseDown {
                    self.handle(.leftMouseDown(point: Self.globalPoint(fromAppKit: NSEvent.mouseLocation), origin: origin))
                } else {
                    self.handle(.keyDown(frontmostPID: NSWorkspace.shared.frontmostApplication.map { Int($0.processIdentifier) }, origin: origin))
                }
            }
        }
    }

    func end() {
        if let globalMonitor { NSEvent.removeMonitor(globalMonitor) }
        globalMonitor = nil
    }

    func watch(pids: Set<Int>, frames: [CGRect]) {
        watch.pids = pids
        watch.frames = frames
    }

    private func handle(_ event: PickyDeviceControlInterventionPolicy.Event) {
        guard interruption == nil else { return }
        // Picky's own windows (the approval panel) are never the target, so clicks there do not count:
        // their frames are not in `watch.frames`.
        interruption = PickyDeviceControlInterventionPolicy.interruption(for: event, watch: watch)
    }

    /// An event without a CGEvent cannot be told apart from the user's; it counts as the user's, so a
    /// real click or key is never missed.
    nonisolated private static func origin(of event: NSEvent) -> PickyDeviceControlInterventionPolicy.Origin {
        guard let cgEvent = event.cgEvent else { return .hardware }
        return .classify(
            sourceStateID: cgEvent.getIntegerValueField(.eventSourceStateID),
            sourceUnixProcessID: cgEvent.getIntegerValueField(.eventSourceUnixProcessID)
        )
    }

    /// `NSEvent.mouseLocation` has its origin at the bottom-left of the primary display.
    static func globalPoint(fromAppKit point: CGPoint) -> CGPoint {
        let height = NSScreen.screens.first?.frame.height ?? 0
        return CGPoint(x: point.x, y: height - point.y)
    }
}
