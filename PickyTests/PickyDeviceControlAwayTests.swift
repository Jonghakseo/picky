import Foundation
import Testing
@testable import Picky

/// A step the engine cannot do from behind the user's window (docs/device-control-design.md 8.5.6): handed back while the
/// user uses the Mac, done in front while they are away, and never in front of a locked screen. The executor runs against
/// the scripted engine of `PickyDeviceControlExecutorTests`, with what macOS says about the user injected.
@MainActor
struct PickyDeviceControlAwayTests {
    typealias Harness = PickyDeviceControlExecutorTests.Harness
    typealias World = PickyDeviceControlExecutorTests.FakeCuaWorld
    typealias App = PickyDeviceControlFrontRestorePolicy.App

    private let userApp = App(pid: 9001, bundleID: "com.example.editor")

    /// The user's editor is in front; the fixture refuses input from behind it, and `bring_to_front` activates whatever
    /// pid it names, as the engine does.
    private func harness(away: Bool) -> Harness {
        let h = Harness()
        let (world, front, userApp) = (h.world, h.front, userApp)
        let target = App(pid: world.pid, bundleID: World.bundleID)
        front.app = userApp
        world.refusesBehind = true
        world.isInFront = { front.app?.pid == world.pid }
        world.onBringToFront = { pid in front.app = pid == world.pid ? target : pid == userApp.pid ? userApp : App(pid: pid, bundleID: nil) }
        h.presence.lastHardwareEventAt = away ? h.clock.seconds - 600 : h.clock.seconds - 5
        return h
    }

    private func request(_ steps: [PickyDeviceControlStep]) -> PickyDeviceControlRequest {
        PickyDeviceControlRequest(
            version: 1, caller: .init(surface: .cli, origin: .remote, sessionId: "main"), steps: steps, limits: .init(maxDurationMs: 60_000)
        )
    }

    private let name = PickyDeviceControlTarget.selector(.init(app: World.bundleID, role: .textbox, name: "Name"))
    private var setName: PickyDeviceControlStep { .init(op: .set, target: name, value: "Pro") }
    private var snapshot: PickyDeviceControlStep { .init(op: .snapshot, app: World.bundleID) }
    private func broughtForward(_ h: Harness) -> [Int] {
        h.world.calls.filter { $0.tool == "bring_to_front" }.compactMap { $0.args["pid"]?.intValue }
    }

    @Test func whileTheUserUsesTheMacTheStepIsHandedBackAndNothingComesForward() async throws {
        let h = harness(away: false)
        let result = await h.makeExecutor().run(request([setName, snapshot]))
        #expect(result.status == .stopped && result.steps.count == 1)
        let step = try #require(result.steps.first)
        #expect(step.next == .needsTakeover && step.dispatched == false)
        #expect(step.detail?.contains("The user is using this Mac, so Picky did not bring Fixture to the front.") == true)
        #expect(broughtForward(h).isEmpty && h.world.count("set_value") == 1)
        #expect(h.front.app == userApp && h.front.activations.isEmpty)
    }

    @Test func anAppKeepingTheDisplayAwakeCountsAsTheUserBeingThere() async throws {
        let h = harness(away: true)
        h.presence.holders = [zoom]
        let result = await h.makeExecutor().run(request([setName]))
        #expect(result.steps[0].next == .needsTakeover)
        #expect(result.steps[0].detail?.contains("zoom.us keeps the display awake") == true)
        #expect(broughtForward(h).isEmpty)
    }

    private let zoom = PickyDeviceControlDisplayHolder(processName: "zoom.us", bundleID: "us.zoom.xos")
    private let amphetamine = PickyDeviceControlDisplayHolder(processName: "Amphetamine", bundleID: "com.if.Amphetamine")
    private let caffeinate = PickyDeviceControlDisplayHolder(processName: "caffeinate", bundleID: nil)

    @Test func byDefaultAKeepAwakeToolCountsAsTheUserBeingThereAndTheHandBackSaysWhereToChangeIt() async throws {
        let h = harness(away: true)
        h.presence.holders = [amphetamine, caffeinate]
        let result = await h.makeExecutor().run(request([setName]))
        #expect(result.steps[0].next == .needsTakeover && result.steps[0].dispatched == false)
        let detail = try #require(result.steps[0].detail)
        #expect(detail.contains("Amphetamine, caffeinate keeps the display awake, so Picky counts the user as present"))
        #expect(detail.contains("\"Ignore keep-awake tools\""))
        #expect(broughtForward(h).isEmpty)
    }

    @Test func withKeepAwakeToolsIgnoredTheStepIsDoneInFront() async throws {
        let h = harness(away: true)
        h.userSettings.ignoresKeepAwakeTools = true
        h.presence.holders = [amphetamine, caffeinate]
        let result = await h.makeExecutor().run(request([setName]))
        #expect(result.status == .completed && result.steps[0].effect == .confirmed)
        #expect(h.world.name == "Pro")
        #expect(broughtForward(h) == [h.world.pid, userApp.pid])
    }

    @Test func withKeepAwakeToolsIgnoredACallStillCountsAsTheUserBeingThere() async throws {
        let h = harness(away: true)
        h.userSettings.ignoresKeepAwakeTools = true
        h.presence.holders = [caffeinate, zoom]
        let result = await h.makeExecutor().run(request([setName]))
        #expect(result.steps[0].next == .needsTakeover)
        let detail = try #require(result.steps[0].detail)
        #expect(detail.contains("zoom.us keeps the display awake (a video, a call, or a presentation)"))
        #expect(!detail.contains("caffeinate") && !detail.contains("Ignore keep-awake tools"))
        #expect(broughtForward(h).isEmpty)
    }

    @Test func theUsersAwayDelayDecidesHowLongWithoutInputCountsAsAway() async throws {
        // Three minutes without input: in use under the five-minute default, away under two minutes.
        let standard = harness(away: true)
        standard.presence.lastHardwareEventAt = standard.clock.seconds - 180
        let handedBack = await standard.makeExecutor().run(request([setName]))
        #expect(handedBack.steps[0].next == .needsTakeover && broughtForward(standard).isEmpty)

        let short = harness(away: true)
        short.presence.lastHardwareEventAt = short.clock.seconds - 180
        short.userSettings.awayDelay = .twoMinutes
        let inFront = await short.makeExecutor().run(request([setName]))
        #expect(inFront.status == .completed && short.world.name == "Pro")

        // Seven minutes: away by default, in use under ten minutes.
        let long = harness(away: true)
        long.presence.lastHardwareEventAt = long.clock.seconds - 420
        long.userSettings.awayDelay = .tenMinutes
        let kept = await long.makeExecutor().run(request([setName]))
        #expect(kept.steps[0].next == .needsTakeover && broughtForward(long).isEmpty)
    }

    @Test func theKeepAwakeListKnowsAppsByBundleIDAndCaffeinateByName() {
        #expect(amphetamine.isKeepAwakeTool && caffeinate.isKeepAwakeTool)
        #expect(PickyDeviceControlDisplayHolder(processName: "Lungo", bundleID: "com.sindresorhus.Lungo").isKeepAwakeTool)
        // Watching something keeps counting: a browser's video, a call, a presentation.
        #expect(!zoom.isKeepAwakeTool)
        #expect(!PickyDeviceControlDisplayHolder(processName: "Google Chrome", bundleID: "com.google.Chrome").isKeepAwakeTool)
        #expect(!PickyDeviceControlDisplayHolder(processName: "Keynote", bundleID: "com.apple.iWork.Keynote").isKeepAwakeTool)
        // An app is known by its bundle identifier, whatever its process is called.
        #expect(!PickyDeviceControlDisplayHolder(processName: "caffeinate", bundleID: "com.example.player").isKeepAwakeTool)
    }

    @Test func aClickElsewhereDuringTheRunCountsAsTheUserBeingThere() async throws {
        let h = harness(away: true)
        let intervention = h.intervention
        h.world.afterCall = { tool in if tool == "start_session" { intervention.hardwareInputCount += 1 } }
        let result = await h.makeExecutor().run(request([setName]))
        #expect(result.steps[0].next == .needsTakeover)
        #expect(result.steps[0].detail?.contains("The user is using this Mac") == true)
        #expect(broughtForward(h).isEmpty)
    }

    @Test func whileTheUserIsAwayTheStepIsDoneInFrontAndTheirAppComesBack() async throws {
        let h = harness(away: true)
        let result = await h.makeExecutor().run(request([setName, .init(op: .click, target: .selector(.init(app: World.bundleID, role: .button, name: "Increment")))]))
        #expect(result.status == .completed)
        #expect(result.steps[0].effect == .confirmed && result.steps[0].dispatched)
        #expect(result.steps[0].detail?.contains("The user is away, so Picky did this step with Fixture in front.") == true)
        #expect(h.world.name == "Pro" && h.world.counter == 1)
        // Forward once for the run (the click that follows needs no second time), then the editor goes back at the end.
        #expect(broughtForward(h) == [h.world.pid, userApp.pid])
        let raise = try #require(h.world.calls.first { $0.tool == "bring_to_front" })
        #expect(raise.args["window_id"]?.intValue == h.world.windowID)
        #expect(h.front.app == userApp)
    }

    @Test func keysThatStillDoNotLandInFrontGoAsRealKeys() async throws {
        let h = harness(away: true)
        h.world.refusesEvenInFront = true
        let result = await h.makeExecutor().run(request([.init(op: .key, app: World.bundleID, combo: "enter")]))
        #expect(result.status == .completed && result.steps[0].dispatched)
        let keys = h.world.calls.filter { $0.tool == "press_key" }
        #expect(keys.map { $0.args["delivery_mode"] } == [nil, nil, .string("foreground")])
        #expect(h.front.app == userApp)
    }

    @Test func clicksAreNeverSentAsForegroundPointerEvents() async throws {
        let h = harness(away: true)
        h.world.refusesEvenInFront = true
        let result = await h.makeExecutor().run(request([.init(op: .click, target: .selector(.init(app: World.bundleID, role: .button, name: "Increment")))]))
        #expect(result.steps[0].next == .needsTakeover)
        #expect(result.steps[0].detail?.contains("brought Fixture to the front and tried again, but it was refused there too") == true)
        #expect(h.world.calls.filter { $0.tool == "click" }.allSatisfy { $0.args["delivery_mode"] == nil })
        #expect(h.front.app == userApp)
    }

    @Test func aLockedScreenGetsNoInputInFront() async throws {
        let h = harness(away: true)
        h.presence.hidden = true
        let result = await h.makeExecutor().run(request([.init(op: .type, target: name, text: "secret")]))
        #expect(result.steps[0].next == .needsTakeover && result.steps[0].dispatched == false)
        #expect(result.steps[0].detail?.contains("the screen is locked or asleep") == true)
        #expect(broughtForward(h).isEmpty)
        #expect(h.world.calls.allSatisfy { $0.args["delivery_mode"] == nil })
    }

    /// VM 2026-12-20, real app: on a locked screen the engine reads the window without a snapshot, which stopped the run
    /// with "a window state this build cannot read". The engine's own word decides, whatever Picky's reading says.
    @Test func aWindowHiddenByTheLockScreenIsReportedAsLocked() async throws {
        let h = harness(away: true)
        h.world.screenLocked = true
        let result = await h.makeExecutor().run(request([.init(op: .click, target: name)]))
        #expect(result.status != .completed && result.steps[0].dispatched == false)
        let detail = try #require(result.steps[0].detail)
        #expect(detail.contains("The screen is locked or asleep") && !detail.contains("cannot read"))
        #expect(broughtForward(h).isEmpty && h.world.count("click") == 0)
    }

    @Test func theScreenLockingAfterTheAppCameForwardStopsTheInput() async throws {
        let h = harness(away: true)
        let (world, presence) = (h.world, h.presence)
        world.afterCall = { tool in if tool == "bring_to_front" { presence.hidden = true } }
        let result = await h.makeExecutor().run(request([.init(op: .type, target: name, text: "secret")]))
        #expect(result.steps[0].next == .needsTakeover)
        #expect(world.count("type_text") == 1 && world.name.isEmpty)
    }

    @Test func theUserMovingThePointerBetweenStepsStopsTheRunAndGetsTheirAppBack() async throws {
        let h = harness(away: true)
        let (world, presence, clock) = (h.world, h.presence, h.clock)
        // While the step done in front is graded (a read, not Picky's input), the HID system sees the pointer move.
        world.afterCall = { tool in
            if tool == "get_window_state", world.name == "Pro", presence.lastHardwareEventAt ?? 0 < 1000 { clock.seconds += 1; presence.lastHardwareEventAt = clock.seconds }
        }
        let result = await h.makeExecutor().run(request([setName, snapshot]))
        #expect(result.status == .stopped && result.steps.count == 2)
        #expect(result.steps[1].next == .userTookOver && result.steps[1].dispatched == false)
        #expect(h.front.app == userApp)
    }

    @Test func aClickOrKeyFromTheUserRightAfterTheAppCameForwardStopsBeforeTheInput() async throws {
        let h = harness(away: true)
        let (world, intervention) = (h.world, h.intervention)
        world.afterCall = { tool in if tool == "bring_to_front" { intervention.hardwareInputCount += 1 } }
        let result = await h.makeExecutor().run(request([setName, snapshot]))
        #expect(result.status == .stopped && result.steps.count == 1)
        #expect(result.steps[0].next == .userTookOver)
        #expect(world.count("set_value") == 1 && world.name.isEmpty)
        // They clicked or typed: the front stays as they left it.
        #expect(broughtForward(h) == [world.pid])
        #expect(h.front.app?.pid == world.pid)
    }

    @Test func picksOwnInputInFrontIsNotTakenForTheUserComingBack() async throws {
        let h = harness(away: true)
        let (world, presence, clock) = (h.world, h.presence, h.clock)
        // The engine's input in front resets the HID idle time while Picky's own call is out.
        world.afterCall = { tool in
            if tool == "set_value", world.isInFront() { clock.seconds += 0.2; presence.lastHardwareEventAt = clock.seconds }
        }
        let result = await h.makeExecutor().run(request([setName, snapshot, .init(op: .type, target: name, text: "!")]))
        #expect(result.status == .completed && result.steps.count == 3)
        #expect(world.name == "Pro!")
    }

    /// VM 2026-12-20, real app: Cua 0.77 types a native field's value from behind, and that typing resets the HID idle
    /// time. The step after it, and the next run, took Picky's own typing for the user and handed the popup back.
    @Test func picksOwnTypingFromBehindDoesNotMakeTheUserLookPresent() async throws {
        let h = harness(away: true)
        let (world, presence, clock) = (h.world, h.presence, h.clock)
        world.behindRefusedTools = ["click"]
        world.afterCall = { tool in
            if tool == "set_value", !world.isInFront() { clock.seconds += 0.2; presence.lastHardwareEventAt = clock.seconds }
        }
        let increment = PickyDeviceControlStep(op: .click, target: .selector(.init(app: World.bundleID, role: .button, name: "Increment")))
        let executor = h.makeExecutor()
        let sameRun = await executor.run(request([setName, increment]))
        #expect(sameRun.status == .completed && world.counter == 1)
        #expect(sameRun.steps[1].detail?.contains("The user is away, so Picky did this step with Fixture in front.") == true)
        // The next run reads the HID idle time Picky's typing left behind.
        clock.seconds += 5
        let nextRun = await executor.run(request([increment]))
        #expect(nextRun.status == .completed && world.counter == 2)
        #expect(broughtForward(h) == [world.pid, userApp.pid, world.pid, userApp.pid])
    }

    /// PR #156 review: a long value typed from behind can take seconds, and a key the user types meanwhile must not hide
    /// inside Picky's send for the next run, whose own count of the user's input starts afresh.
    @Test func aKeyTheUserTypesWhilePickyTypesFromBehindCountsForTheNextRun() async throws {
        let h = harness(away: true)
        let (world, presence, clock, intervention) = (h.world, h.presence, h.clock, h.intervention)
        world.behindRefusedTools = ["click"]
        world.afterCall = { tool in
            guard tool == "set_value", !world.isInFront() else { return }
            clock.seconds += 5
            intervention.hardwareInputCount += 1
            presence.lastHardwareEventAt = clock.seconds - 2
        }
        let executor = h.makeExecutor()
        _ = await executor.run(request([setName]))
        clock.seconds += 5
        let increment = PickyDeviceControlStep(op: .click, target: .selector(.init(app: World.bundleID, role: .button, name: "Increment")))
        let next = await executor.run(request([increment]))
        #expect(next.steps[0].next == .needsTakeover)
        #expect(next.steps[0].detail?.contains("The user is using this Mac") == true)
        #expect(broughtForward(h).isEmpty)
    }

    @Test func anotherWindowHoldingTheKeyboardIsNotBroughtForwardEvenWhileAway() async throws {
        let h = harness(away: true)
        h.world.refusesBehind = false
        h.world.alertOpen = true
        let result = await h.makeExecutor().run(request([.init(op: .key, app: World.bundleID, combo: "enter")]))
        #expect(result.steps[0].next == .needsTakeover)
        #expect(broughtForward(h).isEmpty)
    }

    @Test func theUsersAppComesBackEvenWhenTheRunIsCancelled() async throws {
        let h = harness(away: true)
        let executor = h.makeExecutor()
        let world = h.world
        world.afterCall = { [weak executor] tool in if tool == "set_value", world.isInFront() { executor?.cancel() } }
        let result = await executor.run(request([setName, snapshot]))
        #expect(result.steps.last?.next == .cancelled)
        #expect(broughtForward(h) == [world.pid, userApp.pid])
        #expect(h.front.app == userApp)
    }

    @Test func realKeysAreNotSentWhenAnotherAppTookTheFrontMeanwhile() async throws {
        let h = harness(away: true)
        let (world, front, userApp) = (h.world, h.front, userApp)
        world.refusesEvenInFront = true
        // Another window takes the keyboard while the key is tried in front from behind.
        world.afterCall = { tool in if tool == "press_key", world.isInFront() { front.app = userApp } }
        let result = await h.makeExecutor().run(request([.init(op: .key, app: World.bundleID, combo: "enter")]))
        #expect(result.steps[0].next == .needsTakeover)
        #expect(result.steps[0].detail?.contains("did not come to the front") == true)
        #expect(world.calls.filter { $0.tool == "press_key" }.allSatisfy { $0.args["delivery_mode"] == nil })
    }

    @Test func combosWithCommandAreNeverSentAsRealKeys() async throws {
        let h = harness(away: true)
        h.world.refusesEvenInFront = true
        let result = await h.makeExecutor().run(request([.init(op: .key, app: World.bundleID, combo: "cmd+s")]))
        #expect(result.steps[0].next == .needsTakeover)
        #expect(h.world.count("hotkey") == 2)
        #expect(h.world.calls.allSatisfy { $0.args["delivery_mode"] == nil })
    }

    @Test func anIndeterminateAnswerIsNotSentAgainInFront() async throws {
        let h = harness(away: true)
        h.world.refusalEffect = "indeterminate"
        _ = await h.makeExecutor().run(request([setName]))
        #expect(broughtForward(h).isEmpty)
        #expect(h.world.count("set_value") == 1)
    }

    @Test func anEventReadAsPickysStaysPickysAfterItsInputIsForgotten() {
        var activity = PickyDeviceControlUserActivity()
        activity.observe(hardwareIdle: 600, now: 1000)
        activity.pickySentInput(from: 1000, to: 1001)
        // The HID system names Picky's key at 1000.5 until a newer event comes.
        #expect(activity.observe(hardwareIdle: 0.5, now: 1001) >= 600)
        for second in 0..<20 { activity.pickySentInput(from: 1100 + Double(second), to: 1100.2 + Double(second)) }
        #expect(activity.observe(hardwareIdle: 200.5, now: 1201) >= 600)
        // A newer event outside Picky's inputs is the user's.
        #expect(activity.observe(hardwareIdle: 1, now: 1300) < 2)
    }
}
