import CoreGraphics
import Foundation
import Testing
@testable import Picky

/// The position fallback (`pointer`, `screenshot`, snapshot `frames`) through the real executor against the scripted
/// engine of `PickyDeviceControlExecutorTests`. The fixture window is at 40,80 and 360×200 points; its Increment button
/// is at 11,20 and 83×22 from the window's top-left.
@MainActor
struct PickyDeviceControlPointerTests {
    private typealias World = PickyDeviceControlExecutorTests.FakeCuaWorld
    private typealias Harness = PickyDeviceControlExecutorTests.Harness

    private func request(_ steps: [PickyDeviceControlStep]) -> PickyDeviceControlRequest {
        PickyDeviceControlRequest(
            version: 1, caller: .init(surface: .cli, origin: .desktop, sessionId: "pickle-1", label: "Settings"),
            steps: steps, limits: .init(maxDurationMs: 60_000)
        )
    }

    private func pointer(x: Double? = nil, y: Double? = nil, target: PickyDeviceControlTarget? = nil, gesture: PickyDeviceControlPointerGesture? = nil) -> PickyDeviceControlStep {
        .init(op: .pointer, app: target == nil ? World.bundleID : nil, target: target, x: x, y: y, gesture: gesture)
    }

    private func ref(of row: Int, in snapshot: String?) throws -> PickyDeviceControlTarget {
        let text = try #require(snapshot)
        let range = try #require(text.range(of: #"w77:s[0-9a-f]{8}:\#(row)\b"#, options: .regularExpression))
        return .ref(String(text[range]))
    }

    @Test func aSnapshotWithFramesShowsEachRowsPlaceInTheWindowAndARefIsClickedAtItsCenter() async throws {
        let h = Harness()
        let executor = h.makeExecutor()
        let look = await executor.run(request([.init(op: .snapshot, app: World.bundleID, frames: true)]))
        let text = try #require(look.steps.first?.snapshot)
        #expect(text.hasPrefix("window 77 \"Fixture window\" 360x200"))
        #expect(text.contains("button \"Increment\" @11,20 83x22"))
        // Without frames the rows stay as they were.
        let plain = await executor.run(request([.init(op: .snapshot, app: World.bundleID)]))
        #expect(plain.steps.first?.snapshot?.contains("@11,20") == false)

        let click = await executor.run(request([pointer(target: try ref(of: 1, in: plain.steps.first?.snapshot))]))
        #expect(click.status == .completed)
        #expect(h.world.counter == 1)
        let sent = try #require(h.world.pixelClicks.first)
        // The picture is asked at one pixel per window point, so the center 52.5,31 is the pixel too.
        #expect(sent.x == 53 && sent.y == 31 && sent.count == 1 && sent.button == nil && sent.captureID != nil)
        #expect(click.steps[0].effect == .changed && click.steps[0].dispatched)
        #expect(click.steps[0].detail?.contains("Clicked at 52,31 in window 77") == true)
        // Like every input, it marks the window and the mascot goes to the element first.
        #expect(h.presenter.operated.map(\.windowID) == [77])
        #expect(h.presenter.approaches.last?.element == CGRect(x: 51, y: 100, width: 83, height: 22))
    }

    @Test func windowPositionsReachTheEngineAsPixelsOfItsPictureForEveryGesture() async throws {
        let h = Harness()
        let result = await h.makeExecutor().run(request([
            pointer(x: 20, y: 30, gesture: .doubleClick),
            pointer(x: 20, y: 30, gesture: .rightClick),
        ]))
        #expect(result.status == .completed)
        #expect(h.world.counter == 2)
        #expect(h.world.pixelClicks.map(\.count) == [2, 1])
        #expect(h.world.pixelClicks.map(\.button) == [nil, "right"])
        #expect(h.world.pixelClicks.allSatisfy { $0.x == 20 && $0.y == 30 })
    }

    /// The engine moves a pointer only on its own overlay, which Picky turns off: the 2026-12-16 attempt got the engine's
    /// "no certified AppKit main-thread host adapter". A hover now says what to do instead and sends nothing.
    @Test func aHoverIsRefusedWithWhatToDoInsteadAndNothingIsSent() async throws {
        let h = Harness()
        let result = await h.makeExecutor().run(request([pointer(x: 200, y: 150, gesture: .hover)]))
        #expect(result.status == .stopped)
        #expect(result.steps[0].next == .correctRequest && !result.steps[0].dispatched)
        #expect(result.steps[0].detail?.contains("show_alternate_ui") == true)
        #expect(h.world.count("move_cursor") == 0 && h.world.pixelClicks.isEmpty)
    }

    @Test func aPositionThatChangesNothingTheTreeShowsIsUnverifiableAndTheRunGoesOn() async throws {
        let h = Harness()
        let result = await h.makeExecutor().run(request([
            pointer(x: 300, y: 180),
            .init(op: .click, target: .selector(.init(app: World.bundleID, role: .button, name: "Increment"))),
        ]))
        #expect(result.status == .completed)
        #expect(result.steps[0].effect == .unverifiable && result.steps[0].next == PickyDeviceControlNext.none)
        #expect(result.steps[0].detail?.contains("Take a screenshot") == true)
        #expect(h.world.counter == 1)
    }

    @Test func aPositionOutsideTheWindowIsACorrectableRequestAndNothingIsSent() async throws {
        let h = Harness()
        let result = await h.makeExecutor().run(request([pointer(x: 360, y: 10)]))
        #expect(result.status == .stopped)
        #expect(result.steps[0].next == .correctRequest && !result.steps[0].dispatched)
        #expect(result.steps[0].detail?.contains("outside the window") == true)
        #expect(result.steps[0].snapshot?.contains("@11,20 83x22") == true)
        #expect(h.world.pixelClicks.isEmpty && h.world.count("move_cursor") == 0)
    }

    @Test func aWindowResizedSinceItWasReadIsNotClicked() async throws {
        let h = Harness()
        h.world.capturedWindowSize = CGSize(width: 500, height: 200)
        let result = await h.makeExecutor().run(request([pointer(x: 20, y: 30)]))
        #expect(result.steps[0].next == .observeBeforeRetry && !result.steps[0].dispatched)
        #expect(h.world.pixelClicks.isEmpty)
    }

    @Test func aWindowResizedSinceTheCallerLookedAtItIsNotClickedAtAWindowPosition() async throws {
        let h = Harness()
        defer { try? FileManager.default.removeItem(at: h.screenshotDirectory) }
        let executor = h.makeExecutor()
        let shot = await executor.run(request([.init(op: .screenshot, app: World.bundleID)]))
        #expect(shot.status == .completed)
        h.world.windowSizeOverride = CGSize(width: 300, height: 200)
        let result = await executor.run(request([pointer(x: 20, y: 30)]))
        #expect(result.steps[0].next == .observeBeforeRetry && !result.steps[0].dispatched)
        #expect(result.steps[0].detail?.contains("changed size since you looked") == true)
        #expect(result.steps[0].snapshot?.contains("300x200") == true)
        #expect(h.world.pixelClicks.isEmpty)

        // Sending the same position again is still refused: only a new look at the window lets it through.
        let retry = await executor.run(request([pointer(x: 20, y: 30)]))
        #expect(retry.steps[0].next == .observeBeforeRetry && h.world.pixelClicks.isEmpty)
        _ = await executor.run(request([.init(op: .snapshot, app: World.bundleID, frames: true)]))
        let again = await executor.run(request([pointer(x: 20, y: 30)]))
        #expect(again.status == .completed && h.world.pixelClicks.count == 1)
        // No picture taken for a click is left behind.
        let left = (try? FileManager.default.contentsOfDirectory(atPath: h.screenshotDirectory.appendingPathComponent("pointer").path)) ?? []
        #expect(left.isEmpty)
    }

    @Test func aRequestFromThePhonePicturesTheWindowToo() async throws {
        let h = Harness()
        defer { try? FileManager.default.removeItem(at: h.screenshotDirectory) }
        let remote = PickyDeviceControlRequest(
            version: 1, caller: .init(surface: .cli, origin: .remote, sessionId: "picky", label: "Settings"),
            steps: [.init(op: .screenshot, app: World.bundleID)], limits: .init(maxDurationMs: 60_000)
        )
        let result = await h.makeExecutor().run(remote)
        #expect(result.status == .completed && result.steps[0].imagePath != nil)
    }

    @Test func blockedAppsTurnedOffControlAndATakeoverStopAPointerStepBeforeItIsSent() async throws {
        let blocked = Harness()
        blocked.userSettings = .init(blockedBundleIDs: [World.bundleID])
        let refused = await blocked.makeExecutor().run(request([pointer(x: 20, y: 30)]))
        #expect(refused.status == .refused && refused.steps[0].next == .blockedTarget)
        let fixed = await blocked.makeExecutor().run(request([.init(op: .pointer, app: "com.apple.Terminal", x: 5, y: 5)]))
        #expect(fixed.steps[0].next == .blockedTarget)
        #expect(blocked.world.calls.isEmpty)

        let off = Harness()
        off.userSettings = .init(isEnabled: false)
        #expect(await off.makeExecutor().run(request([pointer(x: 20, y: 30)])).steps[0].next == .turnedOff)

        let taken = Harness()
        let intervention = taken.intervention
        taken.presenter.onApproach = { _ in intervention.interruption = .userInteractedWithTarget }
        let stopped = await taken.makeExecutor().run(request([pointer(x: 20, y: 30)]))
        #expect(stopped.steps[0].next == .userTookOver)
        #expect(taken.world.pixelClicks.isEmpty)
    }

    @Test func aScreenshotSavesTheWindowAtOnePixelPerPointAndLeavesItsRefsValid() async throws {
        let h = Harness()
        defer { try? FileManager.default.removeItem(at: h.screenshotDirectory) }
        let executor = h.makeExecutor()
        let look = await executor.run(request([.init(op: .snapshot, app: World.bundleID)]))
        let button = try ref(of: 1, in: look.steps.first?.snapshot)
        let shot = await executor.run(request([.init(op: .screenshot, app: World.bundleID)]))
        #expect(shot.status == .completed)
        let step = try #require(shot.steps.first)
        #expect(step.effect == .observed && !step.dispatched)
        let path = try #require(step.imagePath)
        #expect(path.hasPrefix(h.screenshotDirectory.path) && FileManager.default.fileExists(atPath: path))
        #expect(step.detail?.contains("360×200 image") == true && step.detail?.contains("One pixel is one point") == true)
        let asked = try #require(h.world.calls.last { $0.tool == "get_window_state" })
        #expect(asked.args["max_image_dimension"] == .number(360))
        #expect(h.presenter.operated.isEmpty)

        let click = await executor.run(request([.init(op: .click, target: button)]))
        #expect(click.status == .completed && h.world.counter == 1)
    }

    @Test func aScreenshotTheEngineCouldNotTakeAsksForThePermissionAndABlockedAppIsNeverPictured() async throws {
        let h = Harness()
        defer { try? FileManager.default.removeItem(at: h.screenshotDirectory) }
        h.world.captureUnavailable = true
        let result = await h.makeExecutor().run(request([.init(op: .screenshot, app: World.bundleID)]))
        #expect(result.steps[0].next == .needsPermission && result.steps[0].imagePath == nil)
        #expect(result.steps[0].detail?.contains("Screen Recording") == true)

        let blocked = Harness()
        blocked.userSettings = .init(blockedBundleIDs: [World.bundleID])
        let refused = await blocked.makeExecutor().run(request([.init(op: .screenshot, app: World.bundleID)]))
        #expect(refused.steps[0].next == .blockedTarget && blocked.world.calls.isEmpty)
    }

    @Test func aPictureNotAtOnePointPerPixelSaysHowToScaleItsPositions() {
        let capture = PickyCuaWindowCapture(captureID: nil, imageSize: CGSize(width: 864, height: 542), windowFrame: CGRect(x: 0, y: 33, width: 1728, height: 1084))
        #expect(PickyDeviceControlPointer.screenshotDetail(capture, windowID: 9).contains("One pixel is 2.00 points"))
        #expect(PickyDeviceControlPointer.pixel(for: CGPoint(x: 864, y: 540), treeWindowSize: CGSize(width: 1728, height: 1084), capture: capture) == CGPoint(x: 432, y: 270))
    }
}
