import CoreGraphics
import Foundation
import Testing
@testable import Picky

/// An app's popups, menus, and alerts as windows of their own, and the file chooser step, through the real executor
/// against the scripted engine of `PickyDeviceControlExecutorTests`. The cases come from the 2026-12-16 attempt to
/// attach a file in Telegram: its attach menu was a separate window no snapshot or selector reached, a click that opened
/// it read as a no-op, an alert's refusal spoke in the engine's terms, and the Open panel took no key or click (design 8.13).
@MainActor
struct PickyDeviceControlAppWindowsTests {
    private typealias World = PickyDeviceControlExecutorTests.FakeCuaWorld
    private typealias Harness = PickyDeviceControlExecutorTests.Harness

    private func request(_ steps: [PickyDeviceControlStep]) -> PickyDeviceControlRequest {
        PickyDeviceControlRequest(
            version: 1, caller: .init(surface: .cli, origin: .desktop, sessionId: "pickle-1", label: "Attach"),
            steps: steps, limits: .init(maxDurationMs: 60_000)
        )
    }

    private func target(_ role: PickyDeviceControlRole, _ name: String) -> PickyDeviceControlTarget {
        .selector(.init(app: World.bundleID, role: role, name: name))
    }

    private static let engineTerms = ["get_window_state", "element_token", "press_key", "delivery_mode", "window_id", "foreground"]

    @Test func aSnapshotOfTheAppShowsItsOpenPopupBelowTheWindowWithRefs() async throws {
        let h = Harness()
        h.world.hasAttachButton = true
        h.world.popupOpen = true
        let result = await h.makeExecutor().run(request([.init(op: .snapshot, app: World.bundleID)]))
        let text = try #require(result.steps.first?.snapshot)
        #expect(text.hasPrefix("window 77 \"Fixture window\""))
        #expect(text.contains("window 90 menu"))
        #expect(text.range(of: #"w90:s[0-9a-f]{8}:2 menuitem "File""#, options: .regularExpression) != nil)
        // A named window is shown alone.
        let named = await h.makeExecutor().run(request([.init(op: .snapshot, app: World.bundleID, window: "77")]))
        #expect(named.steps.first?.snapshot?.contains("window 90") == false)
    }

    @Test func aClickWhoseOnlyEffectIsANewPopupWindowIsAChangeAndShowsThePopup() async throws {
        let h = Harness()
        h.world.hasAttachButton = true
        let result = await h.makeExecutor().run(request([.init(op: .click, target: target(.button, "Attach"))]))
        #expect(result.status == .completed)
        #expect(result.steps[0].effect == .changed)
        #expect(result.steps[0].detail?.contains("opened menu window 90") == true)
        #expect(result.steps[0].snapshot?.contains("menuitem \"File\"") == true)
    }

    @Test func aMenuItemWithoutAWindowIsFoundInTheAppsPopupAndClickedThere() async throws {
        let h = Harness()
        h.world.hasAttachButton = true
        let result = await h.makeExecutor().run(request([
            .init(op: .click, target: target(.button, "Attach")),
            .init(op: .waitFor, target: target(.menuitem, "File")),
            .init(op: .click, target: target(.menuitem, "File")),
        ]))
        #expect(result.status == .completed)
        #expect(h.world.chosenPopupItem == "File")
        let click = try #require(h.world.calls.last { $0.tool == "click" })
        #expect(click.args["window_id"] == .number(90))
        // The popup closed: that is the click's change.
        #expect(result.steps[2].effect == .changed)
    }

    @Test func anAppTooBusyToAnswerAPressStillCountsThePressAndShowsWhatItOpened() async throws {
        let h = Harness()
        h.world.hasAttachButton = true
        h.world.attachAnswersBusy = true
        let result = await h.makeExecutor().run(request([.init(op: .click, target: target(.button, "Attach"))]))
        #expect(result.steps[0].effect == .changed && result.steps[0].dispatched)
        #expect(result.steps[0].detail?.contains("did not answer in time") == true)
        #expect(h.world.popupOpen)
    }

    @Test func aKeyRefusedBecauseAnAlertHoldsTheKeyboardNamesTheAlertInCLIWordsAndShowsIt() async throws {
        let h = Harness()
        h.world.alertOpen = true
        let result = await h.makeExecutor().run(request([.init(op: .key, app: World.bundleID, window: "77", combo: "cmd+v")]))
        #expect(result.status == .stopped && !result.steps[0].dispatched)
        let detail = try #require(result.steps[0].detail)
        #expect(detail.contains("window 91") && detail.contains("--window 91"))
        #expect(Self.engineTerms.allSatisfy { !detail.contains($0) })
        #expect(result.steps[0].snapshot?.hasPrefix("window 91") == true)
        #expect(result.steps[0].snapshot?.contains("button \"OK\"") == true)
        // The alert's button is found without naming its window, and answering it lets the key through.
        let answered = await h.makeExecutor().run(request([
            .init(op: .click, target: target(.button, "OK")),
            .init(op: .key, app: World.bundleID, window: "77", combo: "cmd+v"),
        ]))
        #expect(answered.status == .completed && !h.world.alertOpen)
    }

    @Test func anUntitledAlertAtTheNormalLevelInFrontOfTheWindowIsShownAndAnswered() async throws {
        let h = Harness()
        h.world.alertOpen = true
        h.world.alertLayer = 0
        let look = await h.makeExecutor().run(request([.init(op: .snapshot, app: World.bundleID)]))
        #expect(look.steps.first?.snapshot?.contains("window 91 popup") == true)
        let answered = await h.makeExecutor().run(request([.init(op: .click, target: target(.button, "OK"))]))
        #expect(answered.status == .completed && !h.world.alertOpen)
    }

    @Test func chooseFileHandsTheFilesToTheChooserAndReportsTheChoice() async throws {
        let h = Harness()
        let file = try Self.temporaryFile("2026-회고-총정리.md")
        var asked: PickyOpenPanelRequest?
        let executor = h.makeExecutor(chooseInOpenPanel: { request in asked = request; return .chosen })
        let result = await executor.run(request([.init(op: .chooseFile, app: World.bundleID, files: [file])]))
        #expect(result.status == .completed)
        #expect(result.steps[0].effect == .confirmed && result.steps[0].dispatched)
        #expect(result.steps[0].detail?.contains("Chose 2026-회고-총정리.md and pressed Open") == true)
        #expect(asked?.files == [file] && asked?.pids == [h.world.pid])
        #expect(asked?.window == nil)
        #expect(h.presenter.operated.map(\.windowID) == [77])
        // A named window narrows the walk to a panel on that window.
        _ = await executor.run(request([.init(op: .chooseFile, app: World.bundleID, window: "77", files: [file])]))
        #expect(asked?.window != nil)
    }

    @Test func aNamedWindowWhosePositionIsUnknownChoosesNothing() async throws {
        let h = Harness()
        h.world.hidesWindowFrame = true
        let file = try Self.temporaryFile("notes.md")
        var called = false
        let result = await h.makeExecutor(chooseInOpenPanel: { _ in called = true; return .chosen })
            .run(request([.init(op: .chooseFile, app: World.bundleID, window: "77", files: [file])]))
        #expect(!called)
        #expect(result.steps[0].next == .observeBeforeRetry && !result.steps[0].dispatched)
        #expect(result.steps[0].detail?.contains("could not read where window 77 is") == true)
    }

    @Test func theUserTakingOverWhileThePanelIsWalkedStopsTheWalkBeforeOpen() async throws {
        let h = Harness()
        let file = try Self.temporaryFile("notes.md")
        let intervention = h.intervention
        var pressedOpen = false
        let executor = h.makeExecutor(chooseInOpenPanel: { request in
            // The user clicks in the target while the walk waits for a folder.
            intervention.interruption = .userInteractedWithTarget
            for _ in 0..<200 {
                if request.cancel.isRaised { return .cancelled }
                try? await Task.sleep(for: .milliseconds(10))
            }
            pressedOpen = true
            return .chosen
        })
        let result = await executor.run(request([.init(op: .chooseFile, app: World.bundleID, files: [file])]))
        #expect(!pressedOpen)
        #expect(result.status == .stopped)
        #expect(result.steps[0].next == .userTookOver && !result.steps[0].dispatched)
    }

    @Test func chooseFileSaysWhatToDoWhenNoPanelIsOpenOrTheFileIsNotListed() async throws {
        let h = Harness()
        let file = try Self.temporaryFile("notes.md")
        let none = await h.makeExecutor(chooseInOpenPanel: { _ in .noPanel }).run(request([.init(op: .chooseFile, app: World.bundleID, files: [file])]))
        #expect(none.steps[0].next == .observeBeforeRetry && none.steps[0].detail?.contains("No Open panel is open") == true)
        let missing = await h.makeExecutor(chooseInOpenPanel: { _ in .missing(name: "notes.md", folder: "/x") })
            .run(request([.init(op: .chooseFile, app: World.bundleID, files: [file])]))
        #expect(missing.steps[0].detail?.contains("does not list \"notes.md\" in /x") == true)
    }

    @Test func chooseFileRefusesAHiddenOrMissingPathBeforeTouchingThePanel() async throws {
        let h = Harness()
        var called = false
        let executor = h.makeExecutor(chooseInOpenPanel: { _ in called = true; return .chosen })
        let hidden = await executor.run(request([.init(op: .chooseFile, app: World.bundleID, files: [NSHomeDirectory() + "/.ssh/id_ed25519"])]))
        #expect(hidden.steps[0].next == .blockedTarget)
        let gone = await executor.run(request([.init(op: .chooseFile, app: World.bundleID, files: ["/nonexistent/file.md"])]))
        #expect(gone.steps[0].next == .blockedTarget)
        #expect(!called)
    }

    @Test func engineWordsBecomeTheCLIs() {
        let message = "A popup or menu of this app (window 102040) covers that point, so a background click would land on window 53488 under it. Click its item by element_token from get_window_state, dismiss it, or use delivery_mode:\"foreground\"."
        let detail = PickyDeviceControlEngineWording.detail(message, code: "target_occluded", appName: "Telegram")
        #expect(detail.contains("window 102040") && detail.contains("Telegram"))
        #expect(Self.engineTerms.allSatisfy { !detail.contains($0) })
        let generic = PickyDeviceControlEngineWording.cliTerms("The element_token is stale; call get_window_state again. Or retry with delivery_mode:\"foreground\".")
        #expect(Self.engineTerms.allSatisfy { !generic.contains($0) })
        #expect(generic.contains("ref") && generic.contains("snapshot"))
    }

    /// Cua 0.77.0's refusal of a background popup it could not choose without opening the menu (trycua/cua#9263), as the
    /// engine sent it on 2026-12-19: its own advice names bring_to_front, which Picky does not have.
    @Test func aPopupThatWouldRaiseItsWindowAsksForTheUserInsteadOfEngineSteps() {
        let hint = "Nothing changed: this popup's menu would raise its window over the user's. Use set_value (it never opens the menu); if refused too, bring_to_front then set_value, only if the user allows the window to come forward; else report blocked."
        let detail = PickyDeviceControlEngineWording.detail(hint, code: "background_unavailable", appName: "Fixture")
        #expect(detail == "Nothing was sent: choosing this item needs its menu open, and while Fixture is behind the user's window, opening the menu brings Fixture's window above theirs. Ask the user to bring Fixture to the front or to choose the item themselves, then take a new snapshot. A popup in Fixture can be chosen from behind before any click in Fixture: next time, set its popups first and click afterwards. This order works around a known engine issue (trycua/cua#9823) until the engine fixes it.")
        #expect(!detail.contains("bring_to_front") && Self.engineTerms.allSatisfy { !detail.contains($0) })
        #expect(PickyDeviceControlGrading.next(forEngineCode: "background_unavailable") == .needsTakeover)
    }

    private static func temporaryFile(_ name: String) throws -> String {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("picky-choose-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let url = folder.appendingPathComponent(name)
        try Data("# notes\n".utf8).write(to: url)
        return url.path
    }
}
