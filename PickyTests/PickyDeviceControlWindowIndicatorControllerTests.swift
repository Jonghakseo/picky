import AppKit
import Combine
import CoreGraphics
import Foundation
import Testing
@testable import Picky

/// The controller that keeps the operated-window mark on its window (docs/device-control-design.md 8.11), driven with
/// stand-in panels, a manual clock, and manual timer ticks: nothing appears on screen and no real timer runs.
@MainActor
struct PickyDeviceControlWindowIndicatorControllerTests {
    @MainActor final class FakePanel: PickyDeviceControlWindowIndicatorPanelling {
        let windowNumber: Int
        var isVisible = false
        var frame: NSRect = .zero
        var collectionBehavior: NSWindow.CollectionBehavior = []
        private(set) var orderedAbove: [Int] = []
        private(set) var frontCount = 0
        private(set) var orderOutCount = 0

        init(windowNumber: Int) { self.windowNumber = windowNumber }

        func setFrame(_ frameRect: NSRect, display displayFlag: Bool) { frame = frameRect }
        func order(_ place: NSWindow.OrderingMode, relativeTo otherWindowNumber: Int) {
            isVisible = true
            orderedAbove.append(otherWindowNumber)
        }
        func orderFrontRegardless() {
            isVisible = true
            frontCount += 1
        }
        func orderOut(_ sender: Any?) {
            isVisible = false
            orderOutCount += 1
        }
    }

    @MainActor final class World {
        var now: TimeInterval = 1000
        /// Window id to its CG frame; a missing id is a window that is not on screen.
        var frames: [Int: CGRect] = [:]
        var isDirectlyAbove = true
        private(set) var panels: [Int: FakePanel] = [:]
        private(set) var models: [PickyDeviceControlWindowIndicatorModel] = []
        private(set) var timerIntervals: [TimeInterval] = []
        private var tick: (@MainActor () -> Void)?
        private var timerGeneration = 0
        private var delayed: [@MainActor () -> Void] = []
        private var activation: (@MainActor () -> Void)?

        var hasTimer: Bool { tick != nil }

        lazy var environment = PickyDeviceControlWindowIndicatorEnvironment(
            isEnabled: { true },
            windowFrame: { [unowned self] in frames[$0] },
            covering: { _ in [] },
            isDirectlyAbove: { [unowned self] _, _ in isDirectlyAbove },
            displays: { [PickyDeviceControlWindowIndicatorLayout.Display(frame: CGRect(x: 0, y: 0, width: 1728, height: 1117), usable: CGRect(x: 0, y: 0, width: 1728, height: 1084))] },
            primaryHeight: { 1117 },
            now: { [unowned self] in now },
            makePanel: { [unowned self] model in
                models.append(model)
                let panel = FakePanel(windowNumber: 9000 + panels.count)
                panels[panels.count] = panel
                return panel
            },
            startTimer: { [unowned self] interval, tick in
                timerIntervals.append(interval)
                timerGeneration += 1
                let generation = timerGeneration
                self.tick = tick
                return { [unowned self] in
                    if timerGeneration == generation { self.tick = nil }
                }
            },
            after: { [unowned self] _, work in delayed.append(work) },
            observeAppActivation: { [unowned self] handler in
                activation = handler
                return { [unowned self] in activation = nil }
            }
        )

        func controller() -> PickyDeviceControlWindowIndicatorController {
            PickyDeviceControlWindowIndicatorController(environment: environment)
        }

        /// Advances the clock by `seconds` and fires the timer once, as many times as `count` says.
        func tick(_ count: Int = 1, every seconds: TimeInterval = 0.1) {
            for _ in 0..<count {
                now += seconds
                tick?()
            }
        }

        /// Runs the delayed work (a removed mark's panel leaving after its fade).
        func finishFades() {
            let work = delayed
            delayed = []
            for item in work { item() }
        }

        func appActivated() { activation?() }
        func panel(_ index: Int) -> FakePanel { panels[index]! }
        func isMarkVisible(_ index: Int = 0) -> Bool { models[index].isVisible }
    }

    private let window = CGRect(x: 200, y: 150, width: 600, height: 400)
    private let operatorInfo = PickyDeviceControlOperator(kind: .pickle, name: "Weekly report")

    @Test func aTimedMarkIsShownThenItsPanelLeavesOnceItsTimeIsUp() {
        let world = World()
        world.frames[1] = window
        let controller = world.controller()
        controller.show(windowID: 1, operatorInfo: operatorInfo, for: 4)
        #expect(world.panel(0).orderedAbove == [1])
        world.tick(30)
        #expect(world.panel(0).orderOutCount == 0)
        world.tick(15)
        // The mark fades first; the panel is taken away after the fade.
        #expect(world.panel(0).orderOutCount == 0)
        world.finishFades()
        #expect(world.panel(0).orderOutCount == 1)
        #expect(!world.hasTimer)
    }

    @Test func endingARunTakesItsMarksAwayAndLeavesTimedOnesUntilTheyExpire() {
        let world = World()
        world.frames = [1: window, 2: window.offsetBy(dx: 40, dy: 40)]
        let controller = world.controller()
        controller.showForRun(windowID: 1, operatorInfo: operatorInfo)
        controller.show(windowID: 2, operatorInfo: operatorInfo, for: 10)
        controller.endRun(waitingFor: nil)
        world.finishFades()
        #expect(world.panel(0).orderOutCount == 1)
        #expect(world.panel(1).orderOutCount == 0)
        #expect(world.hasTimer)
        world.tick(110)
        world.finishFades()
        #expect(world.panel(1).orderOutCount == 1)
    }

    /// Design 8.12: a completed run's mark waits in its own form for the caller's next run.
    @Test func aRunsMarkWaitsForTheNextRunAndGoesWhenTheWaitEndsOrRunsOut() {
        let world = World()
        world.frames = [1: window, 2: window.offsetBy(dx: 40, dy: 40)]
        let controller = world.controller()
        controller.showForRun(windowID: 1, operatorInfo: operatorInfo)
        controller.endRun(waitingFor: 12)
        world.finishFades()
        #expect(world.panel(0).orderOutCount == 0)
        #expect(world.models[0].isWaiting)

        // The caller's next run marks the window again: the same panel goes back to its running form.
        controller.showForRun(windowID: 1, operatorInfo: operatorInfo)
        #expect(!world.models[0].isWaiting)
        #expect(world.panels.count == 1)

        // A run that operates another window leaves the first one's waiting mark behind.
        controller.endRun(waitingFor: 12)
        controller.showForRun(windowID: 2, operatorInfo: operatorInfo)
        controller.endRun(waitingFor: 12)
        world.finishFades()
        #expect(world.panel(0).orderOutCount == 1)
        #expect(world.models[1].isWaiting)

        controller.endWaiting()
        world.finishFades()
        #expect(world.panel(1).orderOutCount == 1)

        // A wait nobody ends runs out on its own.
        controller.showForRun(windowID: 1, operatorInfo: operatorInfo)
        controller.endRun(waitingFor: 12)
        world.tick(130)
        world.finishFades()
        #expect(!world.hasTimer)
    }

    @Test func aTimedMarkOnAWindowMarkedForTheRunDoesNotShortenTheRunsMark() {
        let world = World()
        world.frames[1] = window
        let controller = world.controller()
        controller.showForRun(windowID: 1, operatorInfo: operatorInfo)
        controller.show(windowID: 1, operatorInfo: operatorInfo, for: 1)
        world.tick(30)
        world.finishFades()
        #expect(world.panel(0).orderOutCount == 0)
        controller.endRun(waitingFor: nil)
        world.finishFades()
        #expect(world.panel(0).orderOutCount == 1)
    }

    @Test func aTimedMarkOnAWindowTheRunOperatesDoesNotChangeWhoseNameTheTagShows() {
        let world = World()
        world.frames[1] = window
        let controller = world.controller()
        let chrome = PickyDeviceControlOperator(kind: .external, name: "Pi terminal")
        controller.showForRun(windowID: 1, operatorInfo: operatorInfo)
        controller.show(windowID: 1, operatorInfo: chrome, for: 4)
        #expect(world.models[0].operatorInfo == operatorInfo)

        // Once the run is over, the timed mark that is still running shows its own operator again.
        controller.endRun(waitingFor: nil)
        controller.show(windowID: 1, operatorInfo: chrome, for: 4)
        #expect(world.models[0].operatorInfo == chrome)
    }

    @Test func endingARunKeepsAWindowWhoseTimedMarkIsStillRunningAndRemovesItWhenThatTimeIsUp() {
        let world = World()
        world.frames[1] = window
        let controller = world.controller()
        controller.showForRun(windowID: 1, operatorInfo: operatorInfo)
        controller.show(windowID: 1, operatorInfo: operatorInfo, for: 10)
        controller.endRun(waitingFor: nil)
        world.finishFades()
        #expect(world.panel(0).orderOutCount == 0)
        #expect(world.isMarkVisible())

        world.tick(110)
        world.finishFades()
        #expect(world.panel(0).orderOutCount == 1)
        #expect(!world.hasTimer)
    }

    @Test func aMarkThatDoesNotChangeDoesNotRepublishItsModelOnEveryTick() {
        let world = World()
        world.frames[1] = window
        let controller = world.controller()
        controller.show(windowID: 1, operatorInfo: operatorInfo, for: 600)
        controller.show(windowID: 2, operatorInfo: operatorInfo, for: 600)
        world.tick(6)
        // Window 1 stays put in view; window 2 stays off screen and hidden.
        var publishes = 0
        let subscriptions = world.models.map { $0.objectWillChange.sink { publishes += 1 } }
        world.tick(30)
        #expect(publishes == 0)
        #expect(world.isMarkVisible(0) && !world.isMarkVisible(1))
        subscriptions.forEach { $0.cancel() }
    }

    @Test func aWindowThatLeavesTheScreenLosesItsMarkAndGetsItBackAboveTheWindowWhenItReturns() {
        let world = World()
        world.frames[1] = window
        let controller = world.controller()
        controller.show(windowID: 1, operatorInfo: operatorInfo, for: 60)
        let panel = world.panel(0)
        #expect(panel.orderedAbove == [1])

        world.frames[1] = nil
        world.tick()
        #expect(panel.orderOutCount == 1)

        world.frames[1] = window
        world.tick()
        #expect(panel.orderedAbove == [1, 1])
        #expect(panel.isVisible)
    }

    @Test func aTargetThatComesForwardGetsItsMarkPutBackRightAboveIt() {
        let world = World()
        world.frames[1] = window
        let controller = world.controller()
        controller.show(windowID: 1, operatorInfo: operatorInfo, for: 60)
        let panel = world.panel(0)
        world.tick(6)
        #expect(panel.orderedAbove == [1])

        world.isDirectlyAbove = false
        world.tick(3)
        #expect(panel.orderedAbove == [1, 1])

        // An app coming forward re-orders at once, without waiting for the next check.
        world.appActivated()
        #expect(panel.orderedAbove == [1, 1, 1])
    }

    @Test func aWindowThatKeepsSlippingAwayPausesTheReorderingForTwoSecondsThenTriesAgain() {
        let world = World()
        world.frames[1] = window
        let controller = world.controller()
        controller.show(windowID: 1, operatorInfo: operatorInfo, for: 600)
        let panel = world.panel(0)
        world.isDirectlyAbove = false

        // A check runs every third tick; the fifth failure within two seconds pauses instead of ordering.
        world.tick(30)
        #expect(panel.orderedAbove.count == 5)
        world.tick(3)
        #expect(panel.orderedAbove.count == 5)
        world.tick(3)
        #expect(panel.orderedAbove.count == 6)
    }

    @Test func aFullScreenWindowsMarkJoinsAllSpacesAndComesToTheFront() {
        let world = World()
        world.frames[1] = CGRect(x: 0, y: 0, width: 1728, height: 1117)
        let controller = world.controller()
        controller.show(windowID: 1, operatorInfo: operatorInfo, for: 60)
        let panel = world.panel(0)
        #expect(panel.collectionBehavior == PickyDeviceControlWindowIndicatorPanel.fullScreenBehavior)
        #expect(panel.frontCount == 1)
        #expect(panel.orderedAbove.isEmpty)

        // Leaving full screen puts the panel back to the normal behavior, ordered above the window once it settles.
        world.frames[1] = window
        world.tick()
        world.tick(1, every: 0.2)
        #expect(panel.collectionBehavior == PickyDeviceControlWindowIndicatorPanel.normalBehavior)
        #expect(panel.orderedAbove == [1])
    }

    /// A mark's panel reaches 12 pt beyond its window, so for a window right under the menu bar the panel's top lies
    /// under the menu bar. AppKit moves an ordinary panel down out of the menu bar once it is on screen, and the whole
    /// mark then sits that much below its window (seen on macOS 27.0 with Chrome right under the menu bar, 2026-11-27).
    /// This is the one test here on the real panel; it is asked where it would go and never comes on screen.
    @Test func aMarkWhoseTopLiesUnderTheMenuBarStaysWhereTheLayoutPutIt() throws {
        let screen = try #require(NSScreen.screens.first)
        try #require(screen.visibleFrame.maxY < screen.frame.maxY, "needs a display with a menu bar")
        let panel = PickyDeviceControlWindowIndicatorPanel(model: PickyDeviceControlWindowIndicatorModel(operatorInfo: operatorInfo))
        let underMenuBar = CGRect(x: screen.visibleFrame.midX - 300, y: screen.visibleFrame.maxY + 12 - 400, width: 600, height: 400)
        #expect(panel.constrainFrameRect(underMenuBar, to: screen) == underMenuBar)
    }

    @Test func aMovingWindowHidesItsMarkAndTheTimerSpeedsUpUntilItHasStayedPut() {
        let world = World()
        world.frames[1] = window
        let controller = world.controller()
        controller.show(windowID: 1, operatorInfo: operatorInfo, for: 600)
        let panel = world.panel(0)
        #expect(world.isMarkVisible())
        #expect(world.timerIntervals == [PickyDeviceControlWindowIndicatorController.idleInterval])

        world.frames[1] = window.offsetBy(dx: 30, dy: 0)
        world.tick(1, every: 0.03)
        #expect(!world.isMarkVisible())
        #expect(world.timerIntervals.last == PickyDeviceControlWindowIndicatorController.movingInterval)

        world.tick(1, every: 0.05)
        #expect(!world.isMarkVisible())
        world.tick(1, every: 0.2)
        #expect(world.isMarkVisible())
        #expect(world.timerIntervals.last == PickyDeviceControlWindowIndicatorController.idleInterval)
        // The panel itself stays put while the mark is hidden: only the mark fades.
        #expect(panel.orderOutCount == 0)
    }
}
