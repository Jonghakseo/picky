import Foundation
import Testing
@testable import Picky

/// What the Mac answers the gateway's `mac.presence` before a phone push (docs/remote-pwa-implementation.md 2.8). The
/// gateway skips the push while `idleSeconds` is under two minutes on an unlocked screen. The answer comes from the
/// readings device control decides on (design 8.5.6), injected here the way the executor tests inject them.
@MainActor
struct PickyRemoteMacPresenceTests {
    typealias Harness = PickyDeviceControlExecutorTests.Harness
    typealias World = PickyDeviceControlExecutorTests.FakeCuaWorld
    typealias App = PickyDeviceControlFrontRestorePolicy.App

    private func handler(_ h: Harness) -> PickyRemoteHubRequestHandler {
        let (presence, activity, clock) = (h.presence, h.userActivity, h.clock)
        presence.now = { clock.seconds }
        return PickyRemoteHubRequestHandler(
            mainAgent: nil, dictation: nil,
            presence: { PickyRemoteMacPresence.read(from: presence, activity: activity, now: clock.seconds) }
        )
    }

    private func answer(_ h: Harness) async throws -> (idleSeconds: Double, locked: Bool) {
        let response = await handler(h).handle(requestId: "presence", request: .macPresence)
        guard case .ok(_, .object(let data)?) = response, case .number(let idle)? = data["idleSeconds"], case .bool(let locked)? = data["locked"] else {
            Issue.record("Unexpected mac.presence answer \(response)")
            throw CancellationError()
        }
        return (idle, locked)
    }

    @Test func recentHardwareInputAnswersInUse() async throws {
        let h = Harness()
        h.presence.lastHardwareEventAt = h.clock.seconds - 30
        let presence = try await answer(h)
        #expect(presence.idleSeconds == 30 && presence.locked == false)
    }

    @Test func noInputForTenMinutesAnswersAway() async throws {
        let h = Harness()
        h.presence.lastHardwareEventAt = h.clock.seconds - 600
        let presence = try await answer(h)
        #expect(presence.idleSeconds == 600 && presence.locked == false)
    }

    /// Locked, display asleep, screen saver, login window: whatever device control reads as a hidden screen.
    @Test func aHiddenScreenAnswersLockedEvenRightAfterInput() async throws {
        let h = Harness()
        h.presence.lastHardwareEventAt = h.clock.seconds - 5
        h.presence.hidden = true
        #expect(try await answer(h).locked)
    }

    /// Device control counts a display kept awake as the user being there; the push rule leaves it out, so a video
    /// left playing on an empty Mac still lets the push out.
    @Test func aDisplayKeptAwakeLeavesTheAnswerAway() async throws {
        let h = Harness()
        h.presence.lastHardwareEventAt = h.clock.seconds - 600
        h.presence.holders = [PickyMacDisplayHolder(processName: "zoom.us", bundleID: "us.zoom.xos")]
        let presence = try await answer(h)
        #expect(presence.idleSeconds == 600 && presence.locked == false)
    }

    /// Device control working from behind the user's window on an empty Mac: its input resets the HID idle time, and the
    /// push for the Pickle that asked still goes out.
    @Test func picksOwnInputFromBehindStillAnswersAway() async throws {
        let h = Harness()
        let (world, presence, clock) = (h.world, h.presence, h.clock)
        presence.lastHardwareEventAt = clock.seconds - 600
        world.afterCall = { tool in
            guard tool == "set_value" else { return }
            clock.seconds += 0.2
            presence.lastHardwareEventAt = clock.seconds
        }
        let name = PickyDeviceControlTarget.selector(.init(app: World.bundleID, role: .textbox, name: "Name"))
        let request = PickyDeviceControlRequest(
            version: 1, caller: .init(surface: .cli, origin: .remote, sessionId: "main"),
            steps: [.init(op: .set, target: name, value: "Pro")], limits: .init(maxDurationMs: 60_000)
        )
        let result = await h.makeExecutor().run(request)
        #expect(result.status == .completed && world.name == "Pro")
        #expect(try await answer(h).idleSeconds >= 600)
    }

    /// A cancelled run stops waiting for the engine, while the abandoned input may still be typing: its keys stay
    /// Picky's until the engine answers.
    @Test func anAbandonedInputStaysPickysUntilTheEngineAnswers() async throws {
        let h = Harness()
        let (world, presence, clock) = (h.world, h.presence, h.clock)
        presence.lastHardwareEventAt = clock.seconds - 600
        let executor = h.makeExecutor()
        world.holdTool = "set_value"
        world.afterCall = { tool in if tool == "set_value" { executor.cancel() } }
        let name = PickyDeviceControlTarget.selector(.init(app: World.bundleID, role: .textbox, name: "Name"))
        let request = PickyDeviceControlRequest(
            version: 1, caller: .init(surface: .cli, origin: .remote, sessionId: "main"),
            steps: [.init(op: .set, target: name, value: "Pro")], limits: .init(maxDurationMs: 60_000)
        )
        let result = await executor.run(request)
        #expect(result.status == .stopped && world.holdIsActive)
        clock.seconds += 5
        presence.lastHardwareEventAt = clock.seconds
        #expect(try await answer(h).idleSeconds >= 600)
        world.releaseHeld()
        for _ in 0..<20 { await Task.yield() }
        clock.seconds += 30
        #expect(try await answer(h).idleSeconds >= 600)
    }

    /// While the user is away, device control finishes a key in front with real keys, which resets the HID idle time.
    /// That input is Picky's: the push for the Pickle that asked still goes out, read during the key or after the run.
    @Test func picksOwnRealKeysInFrontStillAnswerAway() async throws {
        let h = Harness()
        let (world, front, presence, clock, activity) = (h.world, h.front, h.presence, h.clock, h.userActivity)
        let userApp = App(pid: 9001, bundleID: "com.example.editor")
        let target = App(pid: world.pid, bundleID: World.bundleID)
        front.app = userApp
        world.refusesBehind = true
        world.refusesEvenInFront = true
        world.isInFront = { front.app?.pid == world.pid }
        world.onBringToFront = { pid in front.app = pid == world.pid ? target : userApp }
        presence.lastHardwareEventAt = clock.seconds - 600
        var duringKey: PickyRemoteMacPresence?
        world.afterCall = { tool in
            guard tool == "press_key", world.calls.last?.args["delivery_mode"] == .string("foreground") else { return }
            clock.seconds += 0.2
            presence.lastHardwareEventAt = clock.seconds
            duringKey = PickyRemoteMacPresence.read(from: presence, activity: activity, now: clock.seconds)
        }
        let request = PickyDeviceControlRequest(
            version: 1, caller: .init(surface: .cli, origin: .remote, sessionId: "main"),
            steps: [.init(op: .key, app: World.bundleID, combo: "enter")], limits: .init(maxDurationMs: 60_000)
        )
        let result = await h.makeExecutor().run(request)
        #expect(result.status == .completed)
        #expect(world.calls.contains { $0.tool == "press_key" && $0.args["delivery_mode"] == .string("foreground") })
        #expect(try #require(duringKey).idleSeconds >= 600)
        clock.seconds += 30
        #expect(try await answer(h).idleSeconds >= 630)
    }
}
