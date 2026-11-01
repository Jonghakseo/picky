//
//  PickyDeviceControlInterventionMonitor.swift
//  Picky
//
//  Detects that the user took the target back while a run is active (docs/device-control-plan.md
//  7, item 9). Sources: global `leftMouseDown` and `keyDown` monitors, each event classified as
//  hardware or synthetic from its CGEvent source fields (`PickyDeviceControlInterventionPolicy.Origin`).
//  `hardwareInputCount` counts every hardware click, key, modifier press, scroll, and gesture anywhere, for
//  the front-app restore check: a restore must never undo an app switch the user made, and Cmd-Tab, a
//  right-click on the Dock, or a Mission Control swipe reach no app as a left click or key down.
//  An app coming to the front is not a signal: Picky may operate the app in front, and an app can
//  raise itself. Never `mouseMoved`: a global monitor with that mask breaks hover for every Picky
//  window while Picky is inactive (AGENTS.md).
//

import AppKit

@MainActor
final class PickyDeviceControlInterventionMonitor: PickyDeviceControlIntervening {
    private(set) var interruption: PickyDeviceControlInterruption?
    private(set) var hardwareInputCount = 0
    /// Called once when the user takes the target over (the moment `interruption` is set).
    var onInterruption: (@MainActor () -> Void)?

    private var watch = PickyDeviceControlInterventionPolicy.Watch()
    private var globalMonitor: Any?

    func begin() {
        end()
        interruption = nil
        watch = PickyDeviceControlInterventionPolicy.Watch()
        guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return }
        // Only left clicks and keys can stop a run; every other kind here only counts as the user being active.
        let mask: NSEvent.EventTypeMask = [
            .leftMouseDown, .keyDown, .rightMouseDown, .otherMouseDown, .flagsChanged, .scrollWheel, .swipe, .magnify,
        ]
        globalMonitor = NSEvent.addGlobalMonitorForEvents(matching: mask) { [weak self] event in
            let type = event.type
            let origin = Self.origin(of: event)
            Task { @MainActor [weak self] in
                guard let self else { return }
                if origin == .hardware { self.hardwareInputCount += 1 }
                switch type {
                case .leftMouseDown:
                    self.handle(.leftMouseDown(point: Self.globalPoint(fromAppKit: NSEvent.mouseLocation), origin: origin))
                case .keyDown:
                    self.handle(.keyDown(frontmostPID: NSWorkspace.shared.frontmostApplication.map { Int($0.processIdentifier) }, origin: origin))
                default:
                    break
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
        if interruption != nil { onInterruption?() }
    }

    /// Watches the user's own clicks and keys on these windows while no run is active (a caller between two runs,
    /// design 8.12) and calls `onInput` once when they touch one. The windows' frames and apps are read now: the wait
    /// is short. Returns the call that stops watching.
    static func watchWindows(_ windowIDs: Set<Int>, onInput: @escaping @MainActor () -> Void) -> @MainActor () -> Void {
        let monitor = PickyDeviceControlInterventionMonitor()
        monitor.begin()
        monitor.watch(
            pids: Set(windowIDs.compactMap { PickyDeviceControlWindowOccluders.ownerPID(windowID: $0) }),
            frames: windowIDs.compactMap { PickyDeviceControlWindowOccluders.frame(windowID: $0) }
        )
        monitor.onInterruption = { [weak monitor] in
            monitor?.end()
            onInput()
        }
        return { monitor.onInterruption = nil; monitor.end() }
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
