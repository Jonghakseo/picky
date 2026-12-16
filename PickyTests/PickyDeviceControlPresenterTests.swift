import CoreGraphics
import Foundation
import Testing
@testable import Picky

/// The presenter drives the mascot through its bridge; here the bridge's event sink and the screen are
/// fakes, so what the user would see is read off the events sent to the reducer and the effects published.
@MainActor
struct PickyDeviceControlPresenterTests {
    @MainActor final class FakeRing: PickyDeviceControlRingShowing {
        private(set) var ripples = 0
        private(set) var fades = 0
        private(set) var closes = 0
        func ripple() { ripples += 1 }
        func fadeOut() { fades += 1 }
        func close() { closes += 1 }
    }

    @MainActor final class Rig {
        var events: [PickyInteractionEvent] = []
        var rings: [FakeRing] = []
        var reduceMotion = false
        var enabled = true
        /// What stands above the target window; nil means the window is not on screen.
        var occluders: [CGRect]? = []
        /// How the input waits for the mascot: by default it waits for the landing and a 1 ms press, like Deliberate.
        var pacing: PickyDeviceControlPacing
        var waitLimit: Duration = .seconds(60)
        /// The watch on the user's input started for the waiting marks, and whether it was stopped.
        var userInput: (@MainActor () -> Void)?
        var watchStops = 0
        let bridge = PickyDeviceControlMascotBridge()
        let activity = PickyMainAgentActivityStore()
        lazy var presenter = PickyDeviceControlPresenter(
            activity: activity,
            mascot: bridge,
            environment: PickyDeviceControlPresenterEnvironment(
                isEnabled: { [unowned self] in enabled },
                screenFrames: { [CGRect(x: 0, y: 0, width: 1440, height: 900)] },
                occluders: { [unowned self] _ in occluders },
                reduceMotion: { [unowned self] in reduceMotion },
                makeRing: { [unowned self] _ in
                    let ring = FakeRing()
                    rings.append(ring)
                    return ring
                },
                pacing: { [unowned self] in pacing },
                landingLimit: .seconds(5),
                ringFade: .milliseconds(1),
                ringHoldLimit: .seconds(60),
                waitLimit: waitLimit,
                watchWindows: { [unowned self] _, onInput in
                    userInput = onInput
                    return { [unowned self] in watchStops += 1 }
                }
            )
        )

        init(approachBound: Duration = .seconds(5), pacing: PickyDeviceControlPacing? = nil) {
            self.pacing = pacing ?? PickyDeviceControlPacing(flight: .standard, landingWait: approachBound, pressHold: .milliseconds(1))
            bridge.sink = { [unowned self] event, _ in events.append(event) }
        }

        var requestedTarget: PickyPointerTarget? {
            for case .pointerRequested(let target) in events { return target }
            return nil
        }
        var wasReleased: Bool {
            events.contains { if case .pointerCancelled = $0 { true } else { false } }
        }
        var parkedTarget: PickyPointerTarget? {
            for case .pointerRequested(let target) in events.reversed() where target.source == .deviceControlWaiting { return target }
            return nil
        }
    }

    private let target = PickyDeviceControlMascotTarget(
        element: CGRect(x: 380, y: 285, width: 80, height: 30),
        window: CGRect(x: 100, y: 100, width: 600, height: 400),
        windowID: 77
    )

    /// Starts `approach` and waits until the mascot has been sent.
    private func startApproach(_ rig: Rig, to target: PickyDeviceControlMascotTarget? = nil) async -> Task<Void, Never> {
        let target = target ?? self.target
        let task = Task { await rig.presenter.approach(target) }
        while rig.requestedTarget == nil { await Task.yield() }
        return task
    }

    @Test func theApproachEndsWhenTheMascotLandsAndPressesBeforeThat() async throws {
        let rig = Rig()
        let approach = await startApproach(rig)
        let pointer = try #require(rig.requestedTarget)
        #expect(pointer.source == .deviceControl)
        #expect(rig.bridge.effectRequest == nil)

        rig.bridge.arrived(pointerID: pointer.id)
        await approach.value

        #expect(rig.bridge.effectRequest?.effect == .press)
        #expect(rig.rings.count == 1)
    }

    @Test func theApproachNeverTakesLongerThanItsBoundWhenTheMascotDoesNotLand() async throws {
        let rig = Rig(approachBound: .milliseconds(150))
        let started = ContinuousClock.now
        await rig.presenter.approach(target)
        #expect(started.duration(to: .now) < .seconds(3))
        #expect(rig.requestedTarget != nil)
        // It never landed, so there was nothing to press.
        #expect(rig.bridge.effectRequest == nil)
    }

    @Test func aCancelledApproachReturnsAtOnce() async throws {
        let rig = Rig()
        let approach = await startApproach(rig)
        approach.cancel()
        await approach.value
        #expect(rig.bridge.effectRequest == nil)
    }

    @Test func withReduceMotionOnlyTheRingShowsAndTheStepGoesAheadAtOnce() async throws {
        let rig = Rig()
        rig.reduceMotion = true
        await rig.presenter.approach(target)
        #expect(rig.requestedTarget == nil)
        #expect(rig.rings.count == 1)

        rig.presenter.stepEnded(succeeded: true)
        rig.presenter.stepEnded(succeeded: false)
        #expect(rig.bridge.effectRequest == nil)
        #expect(rig.rings[0].ripples == 0)
        #expect(rig.rings[0].fades == 1)
    }

    @Test func aTargetThatIsCoveredOrOffScreenShowsNothingAndNeverWaits() async throws {
        let covered = Rig()
        covered.occluders = [CGRect(x: 0, y: 0, width: 1000, height: 800)]
        await covered.presenter.approach(target)
        #expect(covered.requestedTarget == nil && covered.rings.isEmpty)

        let offScreen = Rig()
        offScreen.occluders = nil
        await offScreen.presenter.approach(target)
        #expect(offScreen.requestedTarget == nil && offScreen.rings.isEmpty)

        let disabled = Rig()
        disabled.enabled = false
        await disabled.presenter.approach(target)
        #expect(disabled.requestedTarget == nil && disabled.rings.isEmpty)
    }

    @Test func aCoveredElementSendsTheMascotToItsWindowWithoutARing() async throws {
        let rig = Rig(approachBound: .milliseconds(50))
        rig.occluders = [CGRect(x: 300, y: 200, width: 400, height: 300)]
        await rig.presenter.approach(target)
        #expect(rig.requestedTarget != nil)
        #expect(rig.rings.isEmpty)
    }

    @Test func aSuccessSpreadsARippleAndAFailureShakesTheMascotsHead() async throws {
        let success = Rig(approachBound: .milliseconds(50))
        await success.presenter.approach(target)
        success.presenter.stepEnded(succeeded: true)
        #expect(success.rings[0].ripples == 1 && success.rings[0].fades == 1)
        #expect(success.bridge.effectRequest?.effect != .shake)

        let failure = Rig(approachBound: .milliseconds(50))
        await failure.presenter.approach(target)
        failure.presenter.stepEnded(succeeded: false)
        #expect(failure.bridge.effectRequest?.effect == .shake)
        #expect(failure.rings[0].ripples == 0 && failure.rings[0].fades == 1)
    }

    @Test func aStepThatShowedNothingEndsWithoutAnyGesture() async throws {
        let rig = Rig()
        rig.presenter.stepEnded(succeeded: false)
        rig.presenter.stepEnded(succeeded: true)
        #expect(rig.bridge.effectRequest == nil && rig.rings.isEmpty && rig.events.isEmpty)

        // Nor does a step ending twice play its gesture twice.
        let lone = Rig(approachBound: .milliseconds(50))
        await lone.presenter.approach(target)
        lone.presenter.stepEnded(succeeded: false)
        let first = lone.bridge.effectRequest
        lone.presenter.stepEnded(succeeded: false)
        #expect(lone.bridge.effectRequest == first)
    }

    @Test func theMascotGoesBackToTheCursorWhenTheRunEnds() async throws {
        let rig = Rig(approachBound: .milliseconds(50))
        await rig.presenter.approach(target)
        let pointer = try #require(rig.requestedTarget)
        #expect(!rig.wasReleased)

        rig.presenter.runEnded(awaitsNextRun: false)

        let release = rig.events.last
        #expect(release == .pointerCancelled(pointerID: pointer.id, reason: .unknown))
    }

    // MARK: Action speed (design 8.12)

    /// Lets the presenter's own tasks run until `done` holds, for at most a few hundred yields.
    private func settle(until done: () -> Bool) async {
        for _ in 0..<500 where !done() { await Task.yield() }
    }

    @Test func atFastSpeedTheInputGoesBeforeTheMascotLandsAndTheMascotPressesWhenItGetsThere() async throws {
        let rig = Rig(pacing: PickyDeviceControlActionSpeed.fast.pacing)
        await rig.presenter.approach(target)
        // The approach is over and nothing has landed: the step sends its input now. The ring already marks the element.
        #expect(rig.rings.count == 1)
        #expect(rig.bridge.effectRequest == nil)

        await settle { rig.requestedTarget != nil }
        let pointer = try #require(rig.requestedTarget)
        rig.bridge.arrived(pointerID: pointer.id)
        await settle { rig.bridge.effectRequest != nil }
        #expect(rig.bridge.effectRequest?.effect == .press)
    }

    @Test func aMascotThatLandsAfterItsStepEndedDoesNotPress() async throws {
        let rig = Rig(pacing: PickyDeviceControlActionSpeed.fast.pacing)
        await rig.presenter.approach(target)
        await settle { rig.requestedTarget != nil }
        let pointer = try #require(rig.requestedTarget)

        rig.presenter.stepEnded(succeeded: true)
        rig.bridge.arrived(pointerID: pointer.id)
        await settle { false }

        // The ripple told the user the step went through; a press now would point at an action already done.
        #expect(rig.rings[0].ripples == 1)
        #expect(rig.bridge.effectRequest == nil)
    }

    @Test func aFastRunThatEndsBeforeTheMascotSetsOffLeavesTheMascotFree() async throws {
        let rig = Rig(pacing: PickyDeviceControlActionSpeed.fast.pacing)
        rig.presenter.runStarted(caller: pickle)
        await rig.presenter.approach(target)
        rig.presenter.stepEnded(succeeded: true)
        rig.presenter.runEnded(awaitsNextRun: false)
        await settle { false }
        #expect(rig.bridge.pointerID == nil)
        #expect(rig.requestedTarget == nil)
    }

    @Test func atBalancedSpeedANearbyLandingIsWaitedForAndAFarOneIsNot() async throws {
        let near = Rig(pacing: PickyDeviceControlActionSpeed.balanced.pacing)
        let approach = await startApproach(near)
        near.bridge.arrived(pointerID: try #require(near.requestedTarget).id)
        await approach.value
        #expect(near.bridge.effectRequest?.effect == .press)

        let far = Rig(pacing: PickyDeviceControlActionSpeed.balanced.pacing)
        let started = ContinuousClock.now
        await far.presenter.approach(target)
        #expect(started.duration(to: .now) < .seconds(1))
        #expect(far.bridge.effectRequest == nil)
    }

    // MARK: Waiting for the caller's next run (design 8.12)

    private let pickle = PickyDeviceControlCaller(surface: .cli, origin: .desktop, sessionId: "pickle-1", label: "Release notes")
    private let otherPickle = PickyDeviceControlCaller(surface: .cli, origin: .desktop, sessionId: "pickle-2", label: "Other")

    /// One completed run of `caller` that sent input to the target's window, with the mascot landed on the element.
    private func completeRun(_ rig: Rig, caller: PickyDeviceControlCaller, target: PickyDeviceControlMascotTarget? = nil) async {
        rig.presenter.runStarted(caller: caller)
        rig.presenter.stepStarted(appName: "Fixture")
        rig.presenter.operating(windowID: 77, caller: caller)
        let flight = await startApproach(rig, to: target)
        let pointer = try? #require(rig.requestedTarget)
        if let pointer { rig.bridge.arrived(pointerID: pointer.id) }
        await flight.value
        rig.presenter.stepEnded(succeeded: true)
        rig.presenter.runEnded(awaitsNextRun: true)
        // The park waits for the ripple to settle (1ms here).
        for _ in 0..<200 where rig.parkedTarget == nil { try? await Task.sleep(for: .milliseconds(2)) }
    }

    @Test func aCompletedRunKeepsTheMascotBesideTheElementAndTheChipSaysTheNextStepIsComing() async throws {
        let rig = Rig()
        await completeRun(rig, caller: pickle)

        let parked = try #require(rig.parkedTarget)
        #expect(!rig.wasReleased)
        // A little farther from the element than the landing spot, so it does not sit on the next control.
        let landing = try #require(rig.requestedTarget)
        #expect(parked.screenLocation.x > landing.screenLocation.x && parked.screenLocation.y < landing.screenLocation.y)
        #expect(rig.activity.deviceControl == PickyDeviceControlActivity(appName: "Fixture", isWaiting: true))
        #expect(rig.activity.deviceControl?.chipModel.detail == nil)
    }

    @Test func aRunThatEndedOnAWindowPointStillLetsOtherPointersTakeTheMascotWhileWaiting() async throws {
        let rig = Rig()
        // A step on the window itself (`key`, `menu`) flies the mascot to a point on the window's edge, not to an element.
        let windowStep = PickyDeviceControlMascotTarget(element: nil, window: target.window, windowID: 77)
        await completeRun(rig, caller: pickle, target: windowStep)

        let landing = try #require(rig.requestedTarget)
        #expect(landing.source == .deviceControl)
        // The mascot waits with a pointer that annotations and narration may replace (`deviceControlHoldsPointer`).
        let parked = try #require(rig.parkedTarget)
        #expect(parked.source == .deviceControlWaiting)
        #expect(parked.screenLocation == landing.screenLocation)
        #expect(!rig.wasReleased)
    }

    @Test func theCallersTurnEndingEndsTheWaitAndAnotherSessionsDoesNot() async throws {
        let rig = Rig()
        await completeRun(rig, caller: pickle)

        rig.presenter.callerTurnEnded(sessionID: "pickle-2")
        #expect(!rig.wasReleased && rig.activity.deviceControl != nil)

        rig.presenter.callerTurnEnded(sessionID: "pickle-1")
        #expect(rig.events.last == .pointerCancelled(pointerID: try #require(rig.parkedTarget).id, reason: .unknown))
        #expect(rig.activity.deviceControl == nil)
        #expect(rig.watchStops == 1)
    }

    @Test func theSameCallersNextRunCarriesOnWhileAnotherCallersEndsTheWait() async throws {
        let rig = Rig()
        await completeRun(rig, caller: pickle)

        rig.presenter.runStarted(caller: pickle)
        #expect(!rig.wasReleased)
        #expect(rig.activity.deviceControl == PickyDeviceControlActivity(appName: "Fixture"))
        rig.presenter.runEnded(awaitsNextRun: false)
        #expect(rig.wasReleased)

        let other = Rig()
        await completeRun(other, caller: pickle)
        other.presenter.runStarted(caller: otherPickle)
        // The new caller's chip does not inherit the app the first caller named.
        #expect(other.activity.deviceControl == PickyDeviceControlActivity(appName: nil))
        #expect(other.watchStops == 1)
    }

    @Test func theUserTouchingTheWindowOrTheTimeLimitEndsTheWait() async throws {
        let touched = Rig()
        await completeRun(touched, caller: pickle)
        let onInput = try #require(touched.userInput)
        onInput()
        #expect(touched.wasReleased && touched.activity.deviceControl == nil)

        let timed = Rig()
        timed.waitLimit = .milliseconds(5)
        await completeRun(timed, caller: pickle)
        for _ in 0..<200 where timed.activity.deviceControl != nil { try await Task.sleep(for: .milliseconds(2)) }
        #expect(timed.wasReleased && timed.activity.deviceControl == nil)
    }

    @Test func aRunThatOperatedNoWindowDoesNotWait() async throws {
        let rig = Rig()
        rig.presenter.runStarted(caller: pickle)
        rig.presenter.runEnded(awaitsNextRun: true)
        #expect(rig.activity.deviceControl == nil && rig.userInput == nil)
    }
}
