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
        var approachBound: Duration = .seconds(5)
        let bridge = PickyDeviceControlMascotBridge()
        lazy var presenter = PickyDeviceControlPresenter(
            activity: PickyMainAgentActivityStore(),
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
                approachBound: approachBound,
                pressDuration: .milliseconds(1),
                ringFade: .milliseconds(1),
                ringHoldLimit: .seconds(60)
            )
        )

        init(approachBound: Duration = .seconds(5)) {
            self.approachBound = approachBound
            bridge.sink = { [unowned self] event, _ in events.append(event) }
        }

        var requestedTarget: PickyPointerTarget? {
            for case .pointerRequested(let target) in events { return target }
            return nil
        }
        var wasReleased: Bool {
            events.contains { if case .pointerCancelled = $0 { true } else { false } }
        }
    }

    private let target = PickyDeviceControlMascotTarget(
        element: CGRect(x: 380, y: 285, width: 80, height: 30),
        window: CGRect(x: 100, y: 100, width: 600, height: 400),
        windowID: 77
    )

    /// Starts `approach` and waits until the mascot has been sent.
    private func startApproach(_ rig: Rig) async -> Task<Void, Never> {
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

        rig.presenter.runEnded()

        let release = rig.events.last
        #expect(release == .pointerCancelled(pointerID: pointer.id, reason: .unknown))
    }
}
