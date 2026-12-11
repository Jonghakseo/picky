import CoreGraphics
import Foundation
import Testing
@testable import Picky

/// While ink capture suppresses hardware motion, macOS keeps the published
/// cursor at the press point. These cases pin that ending a session moves the
/// system cursor to where the virtual cursor ended, before anything reads the
/// cursor again, and leaves it alone when nothing was swallowed.
@MainActor
struct PickyInkCaptureControllerTests {
    private enum Effect: Equatable {
        case warp(CGPoint)
        case published(isActive: Bool)
    }

    private final class EffectLog {
        var effects: [Effect] = []
    }

    private func makeController(log: EffectLog) -> PickyInkCaptureController {
        let controller = PickyInkCaptureController(
            eventSource: .simulated,
            warpSystemCursor: { log.effects.append(.warp($0)) }
        )
        controller.onStateChange = { log.effects.append(.published(isActive: $0.isActive)) }
        return controller
    }

    /// Quartz y grows downward; the AppKit point is only what the overlay draws.
    private func move(_ controller: PickyInkCaptureController, toQuartz point: CGPoint, passThrough: Bool = false) {
        controller.shouldPassThroughMouseEvent = { _, _ in passThrough }
        controller.handleMouseEvent(
            eventType: .mouseMoved,
            quartzPoint: point,
            appKitPoint: CGPoint(x: point.x, y: 1_000 - point.y)
        )
    }

    @Test(arguments: [PickyInkCaptureSource.voice, .text])
    func finishWarpsToTheLastSuppressedPointBeforePublishingInactive(source: PickyInkCaptureSource) {
        let log = EffectLog()
        let controller = makeController(log: log)
        #expect(controller.begin(source: source, origin: CGPoint(x: 100, y: 900)))
        move(controller, toQuartz: CGPoint(x: 120, y: 100))
        move(controller, toQuartz: CGPoint(x: 340, y: 260))
        log.effects.removeAll()

        _ = controller.finish(warpSystemCursor: true)

        #expect(log.effects == [.warp(CGPoint(x: 340, y: 260)), .published(isActive: false)])
        controller.teardownEventTap()
    }

    @Test func finishDoesNotWarpWhenNothingWasSuppressed() {
        let log = EffectLog()
        let controller = makeController(log: log)
        #expect(controller.begin(source: .voice, origin: CGPoint(x: 100, y: 900)))

        _ = controller.finish(warpSystemCursor: true)

        #expect(!log.effects.contains { if case .warp = $0 { true } else { false } })
    }

    @Test func motionThatReachedTheAppNeedsNoWarp() {
        // A move the app receives lets macOS apply the cursor position itself.
        let log = EffectLog()
        let controller = makeController(log: log)
        #expect(controller.begin(source: .text, origin: CGPoint(x: 100, y: 900)))
        move(controller, toQuartz: CGPoint(x: 120, y: 100))
        move(controller, toQuartz: CGPoint(x: 400, y: 300), passThrough: true)

        _ = controller.finish(warpSystemCursor: true)

        #expect(!log.effects.contains { if case .warp = $0 { true } else { false } })
    }

    @Test func aTapInterruptionForgetsTheSuppressedPoint() {
        // While the tap is off, motion reaches the app and macOS moves the
        // cursor itself; warping to the point recorded before would pull it back.
        let log = EffectLog()
        let controller = makeController(log: log)
        #expect(controller.begin(source: .voice, origin: CGPoint(x: 100, y: 900)))
        move(controller, toQuartz: CGPoint(x: 340, y: 260))
        controller.handleTapInterruption()

        _ = controller.finish(warpSystemCursor: true)

        #expect(!log.effects.contains { if case .warp = $0 { true } else { false } })
    }

    @Test func finishWithoutWarpLeavesTheCursorAlone() {
        let log = EffectLog()
        let controller = makeController(log: log)
        #expect(controller.begin(source: .voice, origin: CGPoint(x: 100, y: 900)))
        move(controller, toQuartz: CGPoint(x: 340, y: 260))

        _ = controller.finish(warpSystemCursor: false)

        #expect(!log.effects.contains { if case .warp = $0 { true } else { false } })
    }

    @Test func cancelAndTeardownReleaseAFrozenCursorToo() {
        let log = EffectLog()
        let controller = makeController(log: log)
        #expect(controller.begin(source: .text, origin: CGPoint(x: 100, y: 900)))
        move(controller, toQuartz: CGPoint(x: 340, y: 260))
        log.effects.removeAll()
        controller.cancel()
        #expect(log.effects == [.warp(CGPoint(x: 340, y: 260)), .published(isActive: false)])

        #expect(controller.begin(source: .voice, origin: CGPoint(x: 100, y: 900)))
        move(controller, toQuartz: CGPoint(x: 50, y: 60))
        log.effects.removeAll()
        controller.teardownEventTap()
        #expect(log.effects == [.warp(CGPoint(x: 50, y: 60)), .published(isActive: false)])
    }
}
