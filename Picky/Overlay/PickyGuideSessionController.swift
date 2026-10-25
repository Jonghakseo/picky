//
//  PickyGuideSessionController.swift
//  Picky
//
//  Owns one guide session's event sources. The decisions live in
//  `PickyGuideSessionMachine`; this class only feeds it clicks, pointer movement,
//  and time, and keeps its monitors installed exactly while a step is waiting.
//
//  Clicks use `leftMouseDown` NSEvent monitors. Hover uses `PickyHUDPointerMovementTap`;
//  a global `.mouseMoved` monitor would break hover tracking while Picky is inactive.
//

import AppKit

@MainActor
final class PickyGuideSessionController {
    private(set) var machine = PickyGuideSessionMachine()

    /// The user request behind the current main turn, read once when a guide starts.
    var goalProvider: () -> String? = { nil }
    var onStepCompleted: (PickyGuideStepCompletion) -> Void = { _ in }
    var onEnded: (PickyGuideEndReason) -> Void = { _ in }
    /// Called after every input has been applied, and after `reset()`, so the guide pill can follow the phase.
    var onPhaseChanged: () -> Void = {}
    /// Whether a left click that landed in `window` belongs to Picky's own guide controls. Such clicks
    /// are never fed to the machine: pressing Done or Stop must not count as a click on a ring the pill overlaps.
    var ignoresClickIn: (NSWindow?) -> Bool = { _ in false }

    private let now: () -> Date
    private var globalClickMonitor: Any?
    private var localClickMonitor: Any?
    private var pointerTap: PickyHUDPointerMovementTap?
    private var wakeTask: Task<Void, Never>?

    init(now: @escaping () -> Date = Date.init) {
        self.now = now
    }

    /// Feed the guide shapes currently on screen. Call on every annotation projection.
    func observe(annotations: [PickyAgentAnnotation]) {
        let targets = annotations.lazy.compactMap(PickyGuideTarget.init(annotation:)).prefix(1)
        // Only a start needs the goal; asking for it earlier would read a moving value.
        let goal = machine.isActive ? nil : goalProvider()
        dispatch(.visibleTargetsChanged(Array(targets), goal: goal))
    }

    func mainTurnCancelled() {
        dispatch(.mainCancelled)
    }

    func modelAnsweredWithoutTarget() {
        dispatch(.modelAnsweredWithoutTarget)
    }

    /// The user pressed Done on the guide pill.
    func userConfirmedDone() {
        dispatch(.userConfirmedDone)
    }

    /// The user pressed Stop on the guide pill.
    func userStopped() {
        dispatch(.userStopped)
    }

    /// Ends the session without reporting, e.g. when the app tears the overlay down.
    func reset() {
        machine = PickyGuideSessionMachine()
        refreshSources()
        onPhaseChanged()
    }

    private func dispatch(_ input: PickyGuideSessionInput) {
        let output = machine.apply(input, now: now())
        refreshSources()
        onPhaseChanged()
        switch output {
        case .none:
            break
        case .stepCompleted(let completion):
            onStepCompleted(completion)
        case .ended(let reason):
            onEnded(reason)
        }
    }

    /// Brings monitors and the wake-up timer in line with the machine's state.
    private func refreshSources() {
        let watched = machine.watchedTarget
        if watched?.kind == .click {
            installClickMonitors()
        } else {
            removeClickMonitors()
        }
        if watched?.kind == .hover {
            startPointerTap()
            // The pointer may already rest inside the rectangle when the ring appears.
            _ = machine.apply(.pointerMoved(NSEvent.mouseLocation), now: now())
        } else {
            stopPointerTap()
        }
        scheduleWakeup()
    }

    private func installClickMonitors() {
        guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return }
        guard globalClickMonitor == nil, localClickMonitor == nil else { return }
        globalClickMonitor = NSEvent.addGlobalMonitorForEvents(matching: .leftMouseDown) { [weak self] _ in
            Task { @MainActor [weak self] in self?.dispatch(.leftMouseDown(NSEvent.mouseLocation)) }
        }
        localClickMonitor = NSEvent.addLocalMonitorForEvents(matching: .leftMouseDown) { [weak self] event in
            // Local monitors run on the main thread; decide before the click leaves the event.
            let isOwnControl = MainActor.assumeIsolated { self?.ignoresClickIn(event.window) ?? false }
            if !isOwnControl {
                Task { @MainActor [weak self] in self?.dispatch(.leftMouseDown(NSEvent.mouseLocation)) }
            }
            return event
        }
    }

    private func removeClickMonitors() {
        if let globalClickMonitor { NSEvent.removeMonitor(globalClickMonitor) }
        if let localClickMonitor { NSEvent.removeMonitor(localClickMonitor) }
        globalClickMonitor = nil
        localClickMonitor = nil
    }

    private func startPointerTap() {
        guard pointerTap == nil else { return }
        let tap = PickyHUDPointerMovementTap { [weak self] in
            Task { @MainActor [weak self] in self?.pointerMoved() }
        }
        guard tap.start() else { return }
        pointerTap = tap
    }

    private func stopPointerTap() {
        pointerTap?.stop()
        pointerTap = nil
    }

    private func pointerMoved() {
        _ = machine.apply(.pointerMoved(NSEvent.mouseLocation), now: now())
        scheduleWakeup()
    }

    private func scheduleWakeup() {
        wakeTask?.cancel()
        wakeTask = nil
        guard let wakeup = machine.nextWakeup else { return }
        let delay = max(0, wakeup.timeIntervalSince(now()))
        wakeTask = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(delay))
            guard !Task.isCancelled, let self else { return }
            self.wakeTask = nil
            self.dispatch(.tick)
        }
    }
}
