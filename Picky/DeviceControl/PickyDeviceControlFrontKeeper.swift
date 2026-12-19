//
//  PickyDeviceControlFrontKeeper.swift
//  Picky
//
//  Who is in front while a device control run acts (docs/device-control-design.md 8.5, 8.5.6). Two jobs share it:
//  putting the user's app back when Picky's own step pulled the target forward, and, while the user is away, bringing
//  the target forward for a step the engine cannot do from behind the user's window, then putting their app back when
//  the run ends. One run at a time; the user's activity record outlives runs, since Picky's inputs of one run reset the
//  HID idle time the next run reads.
//

import Foundation

@MainActor
final class PickyDeviceControlFrontKeeper {
    typealias App = PickyDeviceControlFrontRestorePolicy.App

    /// The front app recorded right before an input step was sent, when that step's target was not in front.
    private struct PendingFront {
        var app: App
        var targetPIDs: Set<Int>
        var op: PickyDeviceControlOp
        /// `intervention.hardwareInputCount` at the dispatch.
        var inputCount: Int
    }

    /// The run is acting with a target in front because the user is away.
    private struct InFront {
        /// The user's front app before Picky brought anything forward; nil when the target was already in front.
        var original: App?
        var broughtPIDs: Set<Int>
        var startedAt: TimeInterval
        /// `intervention.hardwareInputCount` when Picky brought the first target forward.
        var inputCount: Int
    }

    private let presence: PickyDeviceControlPresenceSource
    private let intervention: PickyDeviceControlIntervening
    private let frontApplication: () -> App?
    private let activateApplication: (App) -> Void
    private let now: () -> TimeInterval

    private var userActivity = PickyDeviceControlUserActivity()
    private var pending: PendingFront?
    private var inFront: InFront?
    /// `intervention.hardwareInputCount` when the run started.
    private var runInputCount = 0

    init(
        presence: PickyDeviceControlPresenceSource, intervention: PickyDeviceControlIntervening,
        frontApplication: @escaping () -> App?, activateApplication: @escaping (App) -> Void, now: @escaping () -> TimeInterval
    ) {
        self.presence = presence
        self.intervention = intervention
        self.frontApplication = frontApplication
        self.activateApplication = activateApplication
        self.now = now
    }

    /// A run starts after `intervention.begin()`. Reads the user's idle time before any of the run's input.
    func runStarted() {
        pending = nil
        inFront = nil
        runInputCount = intervention.hardwareInputCount
        observeUser()
    }

    // MARK: - Putting the user's app back after a step

    /// Remembers the user's front app right before an input is sent, so Picky's own step does not leave the target in
    /// front for good. Overwrites any earlier record: nothing pending carries over a step. While the run acts in front,
    /// the user's app is already recorded and goes back when the run ends.
    func willSend(op: PickyDeviceControlOp, targetPID: Int) {
        observeUser()
        guard inFront == nil else { return }
        pending = nil
        let targets: Set<Int> = [targetPID]
        guard let app = PickyDeviceControlFrontRestorePolicy.appToRecord(front: frontApplication(), targetPIDs: targets, op: op) else { return }
        pending = PendingFront(app: app, targetPIDs: targets, op: op, inputCount: intervention.hardwareInputCount)
    }

    /// Picky's own input went out between these two moments: an HID event then is not the user's.
    func sent(from start: TimeInterval, to end: TimeInterval) {
        userActivity.pickySentInput(from: start, to: end)
    }

    /// Puts the recorded app back when the target came forward since the dispatch and the user made no hardware input
    /// meanwhile. Checked after each step, before the next one, and at run end, so a late activation is caught. A
    /// restore is not a user action and stops nothing. Not while the run acts in front: that ends at run end.
    func restoreIfNeeded() {
        guard inFront == nil, let pending else { return }
        let userInputSeen = intervention.hardwareInputCount != pending.inputCount
        if let app = PickyDeviceControlFrontRestorePolicy.appToRestore(
            recorded: pending.app, current: frontApplication(), targetPIDs: pending.targetPIDs, userInputSeen: userInputSeen, op: pending.op
        ) {
            self.pending = nil
            activateApplication(app)
        } else if userInputSeen {
            self.pending = nil
        }
    }

    // MARK: - Acting in front while the user is away

    /// Whether the user is using the Mac now.
    func decide() -> PickyDeviceControlPresencePolicy.Decision {
        let idle = observeUser()
        return PickyDeviceControlPresencePolicy.decide(
            userIdleSeconds: idle, screenHidden: presence.screenIsHidden(), displayAwakeHolders: presence.displayAwakeHolders(),
            inputDuringRun: intervention.hardwareInputCount != (inFront?.inputCount ?? runInputCount)
        )
    }

    /// The screen can lock between the decision and the input; checked again right before each input sent in front.
    var screenIsHidden: Bool { presence.screenIsHidden() }

    /// Picky is about to bring this target forward because the user is away. Called before it does, so the user's front
    /// app is the one recorded.
    func bringingForward(targetPID: Int) {
        if inFront == nil {
            inFront = InFront(
                original: pending?.app ?? frontApplication().flatMap { $0.pid == targetPID ? nil : $0 },
                broughtPIDs: [], startedAt: now(), inputCount: intervention.hardwareInputCount
            )
            pending = nil
        }
        inFront?.broughtPIDs.insert(targetPID)
    }

    var isActingInFront: Bool { inFront != nil }

    /// Why the run stops, when the user came back while it acted in front: a click, key, scroll, or gesture the
    /// intervention watcher counted, or any hardware event (pointer movement too) after Picky started acting in front.
    func userCameBack() -> String? {
        guard let inFront else { return nil }
        let counted = intervention.hardwareInputCount != inFront.inputCount
        observeUser()
        guard counted || (userActivity.lastUserInputAt ?? -.infinity) > inFront.startedAt else { return nil }
        return "The user came back to this Mac while Picky worked with the app in front, so Picky stopped and left the rest to them."
    }

    /// The user's app to put back when the run ends after acting in front: only when one of the targets Picky brought
    /// forward is still in front and the user made no click, key, scroll, or gesture since (moving the pointer alone
    /// does not count: they get their window back). Ends acting in front either way.
    func appToRestoreAtRunEnd() -> App? {
        guard let inFront else { return nil }
        self.inFront = nil
        guard let original = inFront.original else { return nil }
        return PickyDeviceControlFrontRestorePolicy.appToRestore(
            recorded: original, current: frontApplication(), targetPIDs: inFront.broughtPIDs,
            userInputSeen: intervention.hardwareInputCount != inFront.inputCount, op: .click
        )
    }

    /// The fallback when the engine cannot put the user's app back.
    func activate(_ app: App) { activateApplication(app) }

    @discardableResult
    private func observeUser() -> TimeInterval {
        userActivity.observe(hardwareIdle: presence.hardwareIdleSeconds(), now: now())
    }

    // MARK: - Which refusals and what to say

    /// Engine refusals that only say the step cannot be done from behind the user's window, which bringing the window
    /// forward resolves. Left out on purpose: another window of the app holding the keyboard (`window_not_key`: answer it
    /// first), a minimized or hidden window or one on another Space (bringing it forward would undo the user's own
    /// arrangement; an Open panel's service window is `choose_file`'s), and every safety refusal, which never comes
    /// with these codes (blocked apps, a launcher failure, an unconfirmed save, a confirm question).
    static func finishesInFront(code: String?) -> Bool {
        guard let code = code?.lowercased() else { return false }
        let codes = [
            "background_unavailable", "would_raise_window", "needs_foreground", "foreground_required",
            "target_focus_unconfirmed", "focus_unconfirmed", "self_activation",
            "background_occluded", "would_require_activation", "same_pid_keyboard_ambiguity",
        ]
        return codes.contains(where: code.contains)
    }

    /// What a step handed back to the user says about why Picky did not do it in front.
    static func handBackNote(_ decision: PickyDeviceControlPresencePolicy.Decision, appName: String) -> String? {
        switch decision {
        case .inUse(.displayKeptAwake(let holders)):
            return "\(holders.joined(separator: ", ")) keeps the display awake (a video, a call, or a presentation), so Picky counts the user as present and did not bring \(appName) to the front."
        case .inUse:
            return "The user is using this Mac, so Picky did not bring \(appName) to the front."
        case .screenHidden:
            return "The user is away, but the screen is locked or asleep: Picky does not act in front of a locked screen and does not unlock it. Leave this step until the user is back."
        case .away:
            return nil
        }
    }

    static func notForwardNote(appName: String) -> String {
        "The user is away, but \(appName) did not come to the front when Picky brought it forward."
    }

    static func inFrontNote(appName: String, refusedAgain: Bool) -> String {
        refusedAgain
            ? "The user is away, so Picky brought \(appName) to the front and tried again, but it was refused there too. Picky puts the user's app back when the run ends."
            : "The user is away, so Picky did this step with \(appName) in front. It puts the user's app back when the run ends."
    }
}
