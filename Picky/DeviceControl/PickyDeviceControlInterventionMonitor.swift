//
//  PickyDeviceControlInterventionMonitor.swift
//  Picky
//
//  Detects that the user took the target back while a run is active (docs/device-control-plan.md
//  7, item 9). Sources: the workspace's app activation notification, and global `leftMouseDown`
//  and `keyDown` monitors. Never `mouseMoved`: a global monitor with that mask breaks hover for
//  every Picky window while Picky is inactive (AGENTS.md).
//
//  Simplified against the plan: an app activation stops the run at once instead of waiting up to
//  30 seconds for the user to leave again.
//

import AppKit

@MainActor
final class PickyDeviceControlInterventionMonitor: PickyDeviceControlIntervening {
    private(set) var interruption: PickyDeviceControlInterruption?

    private var watch = PickyDeviceControlInterventionPolicy.Watch()
    private var suppressedUntil: Date = .distantPast
    private var suppressedPID: Int?
    private var suppressedBundleID: String?
    private var globalMonitor: Any?
    private var activationObserver: NSObjectProtocol?

    func begin() {
        end()
        interruption = nil
        watch = PickyDeviceControlInterventionPolicy.Watch()
        suppressedUntil = .distantPast
        suppressedPID = nil
        suppressedBundleID = nil
        guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return }
        activationObserver = NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main
        ) { [weak self] notification in
            let app = notification.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication
            let pid = app?.processIdentifier
            let bundleID = app?.bundleIdentifier
            MainActor.assumeIsolated {
                guard let pid else { return }
                self?.handle(.appActivated(pid: Int(pid), bundleID: bundleID))
            }
        }
        globalMonitor = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .keyDown]) { [weak self] event in
            let type = event.type
            Task { @MainActor [weak self] in
                guard let self else { return }
                if type == .leftMouseDown {
                    self.handle(.leftMouseDown(point: Self.globalPoint(fromAppKit: NSEvent.mouseLocation)))
                } else {
                    self.handle(.keyDown(frontmostPID: NSWorkspace.shared.frontmostApplication.map { Int($0.processIdentifier) }))
                }
            }
        }
    }

    func end() {
        if let activationObserver { NSWorkspace.shared.notificationCenter.removeObserver(activationObserver) }
        if let globalMonitor { NSEvent.removeMonitor(globalMonitor) }
        activationObserver = nil
        globalMonitor = nil
    }

    func watch(pids: Set<Int>, frames: [CGRect]) {
        watch.pids = pids
        watch.frames = frames
    }

    func suppressActivations(for seconds: TimeInterval, pid: Int?, bundleID: String?) {
        suppressedUntil = Date().addingTimeInterval(seconds)
        suppressedPID = pid
        suppressedBundleID = bundleID
    }

    private func handle(_ event: PickyDeviceControlInterventionPolicy.Event) {
        guard interruption == nil else { return }
        var current = watch
        if Date() < suppressedUntil {
            current.suppressedPIDs = suppressedPID.map { [$0] } ?? []
            current.suppressedBundleIDs = suppressedBundleID.map { [$0] } ?? []
        }
        // Picky's own windows (the approval panel) are never the target, so clicks there do not count:
        // their frames are not in `watch.frames`.
        interruption = PickyDeviceControlInterventionPolicy.interruption(for: event, watch: current)
    }

    /// `NSEvent.mouseLocation` has its origin at the bottom-left of the primary display.
    static func globalPoint(fromAppKit point: CGPoint) -> CGPoint {
        let height = NSScreen.screens.first?.frame.height ?? 0
        return CGPoint(x: point.x, y: height - point.y)
    }
}
