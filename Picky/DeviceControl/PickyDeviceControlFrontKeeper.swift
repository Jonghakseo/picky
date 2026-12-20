//
//  PickyDeviceControlFrontKeeper.swift
//  Picky
//
//  Who is in front while a device control run acts (docs/device-control-design.md 8.5, 8.5.6). Two jobs share it:
//  putting the user's app back when Picky's own step pulled the target forward, and, while the user is away, bringing
//  the target forward for a step the engine cannot do from behind the user's window, then putting their app back when
//  the run ends. Both put the user's app back the same way (`putBack`). One run at a time; the user's activity record
//  (`PickyMacUserActivity`) outlives runs and is the app's one record, since Picky's inputs of one run reset the HID
//  idle time the next run and the phone push rule read.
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
        /// A `bring_to_front` call was given up (cancel, timeout) and may still bring its target forward later.
        var forwardUnanswered = false
    }

    private let presence: PickyMacPresenceSource
    private let intervention: PickyDeviceControlIntervening
    private let frontApplication: () -> App?
    private let activateApplication: (App) -> Void
    private let now: () -> TimeInterval
    /// The engine's `bring_to_front` for this run, true when the engine answered without an error.
    private var bringToFront: (Int) async -> Bool = { _ in false }

    private let userActivity: PickyMacUserActivity
    private var pending: PendingFront?
    private var inFront: InFront?
    /// `intervention.hardwareInputCount` when the run started.
    private var runInputCount = 0
    /// The run's settings: when the user counts as away.
    private var settings = PickyDeviceControlUserSettings()

    init(
        presence: PickyMacPresenceSource, userActivity: PickyMacUserActivity, intervention: PickyDeviceControlIntervening,
        frontApplication: @escaping () -> App?, activateApplication: @escaping (App) -> Void, now: @escaping () -> TimeInterval
    ) {
        self.presence = presence
        self.userActivity = userActivity
        self.intervention = intervention
        self.frontApplication = frontApplication
        self.activateApplication = activateApplication
        self.now = now
    }

    /// A run starts after `intervention.begin()`. Reads the user's idle time before any of the run's input.
    /// `bringToFront` reaches the engine past any cancel of the run, so the user's app goes back after a cancel too.
    func runStarted(_ settings: PickyDeviceControlUserSettings, bringToFront: @escaping (Int) async -> Bool) {
        self.settings = settings
        self.bringToFront = bringToFront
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
        // Acting in front, a target that comes forward by itself goes back at run end like the ones Picky brought.
        if let original = inFront?.original, original.pid != targetPID { inFront?.broughtPIDs.insert(targetPID) }
        guard inFront == nil else { return }
        pending = nil
        let targets: Set<Int> = [targetPID]
        guard let app = PickyDeviceControlFrontRestorePolicy.appToRecord(front: frontApplication(), targetPIDs: targets, op: op) else { return }
        pending = PendingFront(app: app, targetPIDs: targets, op: op, inputCount: intervention.hardwareInputCount)
    }

    /// Engine tools that send input to an app. The engine's input resets the HID idle time from behind as well as in front
    /// (VM 2026-12-20, 0.77.0: background `press_key`, `type_text`, and `scroll`), so every such call is Picky's own
    /// input. `bring_to_front` left the idle time alone and stays out, as do reads and browser tools.
    static func postsInput(_ tool: String) -> Bool {
        ["click", "double_click", "right_click", "press_key", "hotkey", "type_text", "set_value", "scroll", "drag", "invoke_menu"].contains(tool)
    }

    /// One engine input call on its way, with the user's clicks and keys counted when it started.
    struct SentInput {
        fileprivate let input: PickyMacUserActivity.Input
        fileprivate let userInputs: Int
    }

    /// Picky starts sending an input; until `sent` with the answer, an HID event since counts as Picky's.
    func sending(at start: TimeInterval) -> SentInput {
        SentInput(input: userActivity.pickyStartsInput(at: start), userInputs: intervention.hardwareInputCount)
    }

    /// The input went out between its start and this moment: an HID event then is Picky's. Not when the user clicked or
    /// typed during it (#156): a long value takes seconds, and their input must stay theirs.
    func sent(_ sent: SentInput, at end: TimeInterval) {
        userActivity.pickyEndsInput(sent.input, at: end, recorded: intervention.hardwareInputCount == sent.userInputs)
    }

    /// Puts the recorded app back when the target came forward since the dispatch and the user made no hardware input
    /// meanwhile. Checked after each step, before the next one, and at run end, so a late activation is caught. A
    /// restore is not a user action and stops nothing. Not while the run acts in front: that ends at run end.
    func restoreIfNeeded() async {
        guard inFront == nil, let pending else { return }
        let userInputSeen = intervention.hardwareInputCount != pending.inputCount
        if let app = PickyDeviceControlFrontRestorePolicy.appToRestore(
            recorded: pending.app, current: frontApplication(), targetPIDs: pending.targetPIDs, userInputSeen: userInputSeen, op: pending.op
        ) {
            self.pending = nil
            await putBack(app)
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
            inputDuringRun: intervention.hardwareInputCount != (inFront?.inputCount ?? runInputCount), settings: settings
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

    /// Whether the engine answered the `bring_to_front` call, or the call was given up while it may still act.
    func forwardAnswered(_ answered: Bool) {
        if !answered { inFront?.forwardUnanswered = true }
    }

    /// Why the run stops, when the user came back while it acted in front: a click, key, scroll, or gesture the
    /// intervention watcher counted, or any hardware event (pointer movement too) after Picky started acting in front.
    func userCameBack() -> String? {
        guard let inFront else { return nil }
        let counted = intervention.hardwareInputCount != inFront.inputCount
        observeUser()
        guard counted || (userActivity.lastUserInputAt ?? -.infinity) > inFront.startedAt else { return nil }
        return "The user came back to this Mac while Picky worked with the app in front, so Picky stopped and left the rest to them."
    }

    /// Puts the user's app back when the run ends after acting in front: only when one of the targets Picky acted on is
    /// in front and the user made no click, key, scroll, or gesture since (moving the pointer alone does not count: they
    /// get their window back). A `bring_to_front` that was given up can still land, so then the front gets a second to
    /// change before the decision. Ends acting in front either way.
    func restoreAtRunEnd(sleep: (Duration) async throws -> Void) async {
        guard let inFront else { return }
        self.inFront = nil
        guard let original = inFront.original else { return }
        func app() -> App? {
            PickyDeviceControlFrontRestorePolicy.appToRestore(
                recorded: original, current: frontApplication(), targetPIDs: inFront.broughtPIDs,
                userInputSeen: intervention.hardwareInputCount != inFront.inputCount, op: .click
            )
        }
        var restore = app()
        for _ in 0..<10 where restore == nil && inFront.forwardUnanswered {
            try? await sleep(.milliseconds(100))
            restore = app()
        }
        guard let restore else { return }
        await putBack(restore)
    }

    /// Puts the user's app back through the engine's `bring_to_front`. macOS may ignore Picky asking from behind with
    /// `NSRunningApplication.activate`, while the engine's call brings the app forward (design 8.5). When the engine
    /// fails (gone, timed out, refused), macOS is asked once: it costs nothing when ignored, and it is all that is left.
    /// Not when the user clicked or typed while the engine was asked: the app they picked meanwhile stays in front.
    private func putBack(_ app: App) async {
        let inputCount = intervention.hardwareInputCount
        if await !bringToFront(app.pid), intervention.hardwareInputCount == inputCount { activateApplication(app) }
    }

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

    /// Refused only because it cannot be done from behind. An answer whose effect is indeterminate was delivered, whatever
    /// its code, and is never sent again (design 8.7).
    static func refusedBehind(_ result: PickyCuaToolResult?) -> Bool {
        guard let result, result.isError, !PickyDeviceControlGrading.isIndeterminate(result) else { return false }
        return finishesInFront(code: result.code)
    }

    /// Whether a step that is still refused in front goes once more as real keys (`delivery_mode: "foreground"`): typing,
    /// and keys with no modifier but shift. Real keys with cmd, ctrl, or option can reach system shortcuts (Spotlight, the
    /// app switcher, Force Quit) and through them a blocked app; clicks and wheels could move the user's pointer.
    static func sendsRealKeys(_ step: PickyDeviceControlStep) -> Bool {
        switch step.op {
        case .type: return step.replace != true
        case .key: return step.combo.flatMap(PickyDeviceControlSafetyPolicy.parseCombo).map { Set($0.modifiers).isSubset(of: ["shift"]) } ?? false
        default: return false
        }
    }

    /// What a step handed back to the user says about why Picky did not do it in front.
    static func handBackNote(_ decision: PickyDeviceControlPresencePolicy.Decision, appName: String) -> String? {
        switch decision {
        case .inUse(.displayKeptAwake(let holders)):
            let names = holders.map(\.processName).joined(separator: ", ")
            // Only keep-awake tools are left when the user did not choose to ignore them: say where that choice is.
            guard holders.allSatisfy(\.isKeepAwakeTool) else {
                return "\(names) keeps the display awake (a video, a call, or a presentation), so Picky counts the user as present and did not bring \(appName) to the front."
            }
            return "\(names) keeps the display awake, so Picky counts the user as present and did not bring \(appName) to the front. "
                + "The user can turn on \"Ignore keep-awake tools\" in Picky's Settings > Advanced and diagnostics > Operate apps to let Picky finish such steps in front while they are away."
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
