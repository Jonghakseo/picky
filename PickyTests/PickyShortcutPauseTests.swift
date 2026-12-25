//
//  PickyShortcutPauseTests.swift
//  PickyTests
//
//  "Pause Shortcuts": what pauses Picky's global shortcuts, what the user's own choice overrides, and which pressed
//  shortcut is dropped or announced while paused.
//

import AppKit
import Combine
import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyShortcutPauseTests {
    private static let game = PickyShortcutPauseFrontApp(
        bundleID: "com.example.game", name: "Example Game", isGame: true, isFullScreen: true)
    private static let windowedGame = PickyShortcutPauseFrontApp(
        bundleID: "com.example.game", name: "Example Game", isGame: true, isFullScreen: false)
    private static let editor = PickyShortcutPauseFrontApp(
        bundleID: "com.example.editor", name: "Editor", isGame: false, isFullScreen: false)
    private static let fullScreenBrowser = PickyShortcutPauseFrontApp(
        bundleID: "com.example.browser", name: "Browser", isGame: false, isFullScreen: true)

    /// The system the controller reads: the app in front, the clock, and whether the first automatic pause was explained.
    private final class Desktop {
        var front: PickyShortcutPauseFrontApp?
        var now = Date(timeIntervalSince1970: 1_800_000_000)
        var explained = false
        var stored: PickyShortcutPauseSettings?
        /// How often the app in front was read from the system (a window-list query in the app).
        var frontReads = 0
    }

    private func makeController(_ desktop: Desktop) -> PickyShortcutPauseController {
        PickyShortcutPauseController(environment: .init(
            frontApp: {
                desktop.frontReads += 1
                return desktop.front
            },
            now: { desktop.now },
            loadSettings: { desktop.stored ?? .defaults },
            saveSettings: { desktop.stored = $0 },
            hasExplainedAutomaticPause: { desktop.explained },
            markAutomaticPauseExplained: { desktop.explained = true }
        ))
    }

    private func bring(_ app: PickyShortcutPauseFrontApp?, toFrontOf desktop: Desktop, _ controller: PickyShortcutPauseController) {
        desktop.front = app
        controller.refreshFrontApp()
    }

    // MARK: - What pauses

    @Test func aFullScreenGamePausesShortcutsAndLeavingItResumesThem() {
        let desktop = Desktop()
        let controller = makeController(desktop)

        bring(Self.game, toFrontOf: desktop, controller)
        #expect(controller.cause == .automatic(appName: "Example Game"))

        bring(Self.editor, toFrontOf: desktop, controller)
        #expect(controller.cause == nil)
    }

    @Test func aWindowedGameAndAFullScreenAppThatIsNotAGameDoNotPause() {
        let desktop = Desktop()
        let controller = makeController(desktop)

        bring(Self.windowedGame, toFrontOf: desktop, controller)
        #expect(controller.cause == nil)
        bring(Self.fullScreenBrowser, toFrontOf: desktop, controller)
        #expect(controller.cause == nil)
    }

    @Test func aGameThatEntersFullScreenWhileInFrontPauses() {
        let desktop = Desktop()
        let controller = makeController(desktop)
        bring(Self.windowedGame, toFrontOf: desktop, controller)

        bring(Self.game, toFrontOf: desktop, controller)

        #expect(controller.cause == .automatic(appName: "Example Game"))
    }

    @Test func anAppTheUserListedPausesWithoutBeingFullScreen() {
        let desktop = Desktop()
        let controller = makeController(desktop)
        controller.update(.init(pausesDuringGames: true, apps: [.init(bundleID: "com.example.editor", name: "My Editor")]))

        bring(Self.editor, toFrontOf: desktop, controller)

        #expect(controller.cause == .automatic(appName: "My Editor"))
    }

    @Test func turningOffTheGameRuleKeepsListedAppsPausing() {
        let desktop = Desktop()
        let controller = makeController(desktop)
        desktop.front = Self.game
        controller.update(.init(pausesDuringGames: false, apps: [.init(bundleID: "com.example.editor", name: "Editor")]))
        #expect(controller.cause == nil)

        bring(Self.editor, toFrontOf: desktop, controller)
        #expect(controller.cause == .automatic(appName: "Editor"))
    }

    @Test func removingTheAppInFrontFromTheListResumesAtOnce() {
        let desktop = Desktop()
        let controller = makeController(desktop)
        desktop.front = Self.editor
        controller.update(.init(pausesDuringGames: true, apps: [.init(bundleID: "com.example.editor", name: "Editor")]))
        #expect(controller.isPaused)

        controller.update(.init(pausesDuringGames: true, apps: []))

        #expect(!controller.isPaused)
    }

    // MARK: - The user's choice wins over the app in front

    @Test func aPauseTheUserMadeOutlastsAGame() {
        let desktop = Desktop()
        let controller = makeController(desktop)
        controller.pause()

        bring(Self.game, toFrontOf: desktop, controller)
        #expect(controller.cause == .manual)
        bring(Self.editor, toFrontOf: desktop, controller)

        #expect(controller.cause == .manual)
    }

    @Test func resumingInsideAGameLastsUntilTheGameLeavesTheFrontAndTheNextVisitPausesAgain() {
        let desktop = Desktop()
        let controller = makeController(desktop)
        bring(Self.game, toFrontOf: desktop, controller)

        controller.resume()
        #expect(controller.cause == nil)
        // The game is still in front the next time Picky looks.
        controller.refreshFrontApp()
        #expect(controller.cause == nil)

        bring(Self.editor, toFrontOf: desktop, controller)
        bring(Self.game, toFrontOf: desktop, controller)
        #expect(controller.cause == .automatic(appName: "Example Game"))
    }

    @Test func pausingAgainInsideAGameTheUserResumedInEndsWithThatGame() {
        let desktop = Desktop()
        let controller = makeController(desktop)
        bring(Self.game, toFrontOf: desktop, controller)
        controller.resume()

        controller.pause()
        #expect(controller.cause == .automatic(appName: "Example Game"))

        bring(Self.editor, toFrontOf: desktop, controller)
        #expect(controller.cause == nil)
    }

    @Test func resumingAPauseTheUserMadeInsideAGameTurnsShortcutsOn() {
        let desktop = Desktop()
        let controller = makeController(desktop)
        controller.pause()
        bring(Self.game, toFrontOf: desktop, controller)

        controller.resume()

        #expect(controller.cause == nil)
    }

    // MARK: - A shortcut pressed while paused

    @Test func shortcutsRunWhileNothingPausesThem() {
        let desktop = Desktop()
        let controller = makeController(desktop)
        var reminders = 0
        let cancellable = controller.reminders.sink { reminders += 1 }
        defer { cancellable.cancel() }

        #expect(!controller.blocksShortcut())
        #expect(reminders == 0)
    }

    @Test func aShortcutPressedDuringAForgottenPauseIsDroppedAndRemindsOnceInThirtySeconds() {
        let desktop = Desktop()
        desktop.front = Self.editor
        let controller = makeController(desktop)
        var reminders = 0
        let cancellable = controller.reminders.sink { reminders += 1 }
        defer { cancellable.cancel() }
        controller.pause()

        #expect(controller.blocksShortcut())
        #expect(reminders == 1)

        desktop.now += 29
        #expect(controller.blocksShortcut())
        #expect(reminders == 1)

        desktop.now += 1
        #expect(controller.blocksShortcut())
        #expect(reminders == 2)
    }

    @Test func aGameOrAFullScreenAppInFrontIsNotInterruptedByTheReminder() {
        let desktop = Desktop()
        let controller = makeController(desktop)
        var reminders = 0
        let cancellable = controller.reminders.sink { reminders += 1 }
        defer { cancellable.cancel() }
        controller.pause()

        for app in [Self.windowedGame, Self.game, Self.fullScreenBrowser] {
            bring(app, toFrontOf: desktop, controller)
            #expect(controller.blocksShortcut())
        }

        #expect(reminders == 0)
    }

    @Test func shortcutsPressedOverAndOverDuringAPauseDoNotReadTheAppInFrontAgain() {
        let desktop = Desktop()
        let controller = makeController(desktop)
        controller.pause()
        bring(Self.windowedGame, toFrontOf: desktop, controller)
        let readsBefore = desktop.frontReads

        for _ in 0..<50 { #expect(controller.blocksShortcut()) }

        #expect(desktop.frontReads == readsBefore)
    }

    @Test func aPauseCausedByTheAppInFrontDropsShortcutsWithoutAReminder() {
        let desktop = Desktop()
        let controller = makeController(desktop)
        var reminders = 0
        let cancellable = controller.reminders.sink { reminders += 1 }
        defer { cancellable.cancel() }
        controller.update(.init(pausesDuringGames: true, apps: [.init(bundleID: "com.example.editor", name: "Editor")]))
        bring(Self.editor, toFrontOf: desktop, controller)

        #expect(controller.blocksShortcut())
        #expect(reminders == 0)
    }

    @Test func resumingLetsTheNextForgottenPauseRemindRightAway() {
        let desktop = Desktop()
        desktop.front = Self.editor
        let controller = makeController(desktop)
        var reminders = 0
        let cancellable = controller.reminders.sink { reminders += 1 }
        defer { cancellable.cancel() }
        controller.pause()
        _ = controller.blocksShortcut()

        controller.resume()
        controller.pause()
        desktop.now += 5
        _ = controller.blocksShortcut()

        #expect(reminders == 2)
    }

    // MARK: - The first automatic pause is explained once

    @Test func theFirstAutomaticPauseIsExplainedAndLaterOnesAreNot() {
        let desktop = Desktop()
        let controller = makeController(desktop)
        var explanations: [String] = []
        let cancellable = controller.automaticPauseExplanations.sink { explanations.append($0) }
        defer { cancellable.cancel() }

        bring(Self.game, toFrontOf: desktop, controller)
        bring(Self.editor, toFrontOf: desktop, controller)
        bring(Self.game, toFrontOf: desktop, controller)

        #expect(explanations == ["Example Game"])
        #expect(desktop.explained)
    }

    @Test func aGameStartedDuringAPauseTheUserMadeIsNotExplained() {
        let desktop = Desktop()
        let controller = makeController(desktop)
        var explanations: [String] = []
        let cancellable = controller.automaticPauseExplanations.sink { explanations.append($0) }
        defer { cancellable.cancel() }
        controller.pause()

        bring(Self.game, toFrontOf: desktop, controller)

        #expect(explanations.isEmpty)
        #expect(!desktop.explained)
    }

    // MARK: - Push to Talk while paused

    @Test func aPushToTalkPressDuringAPauseIsDroppedWithItsRelease() {
        var gate = PickyShortcutPauseGate()

        #expect(gate.resolve(.pressed, isPaused: true) == .blockedPress)
        // Resuming while the keys are still down must not turn their release into the end of a recording.
        #expect(gate.resolve(.released, isPaused: false) == .dropped)
        #expect(gate.resolve(.pressed, isPaused: false) == .deliver)
        #expect(gate.resolve(.released, isPaused: false) == .deliver)
    }

    @Test func aRecordingThatStartedBeforeThePauseStillEndsOnRelease() {
        var gate = PickyShortcutPauseGate()
        #expect(gate.resolve(.pressed, isPaused: false) == .deliver)

        // The pause begins while the user is still holding the shortcut.
        #expect(gate.resolve(.released, isPaused: true) == .deliver)
        #expect(gate.resolve(.pressed, isPaused: true) == .blockedPress)
    }

    // MARK: - Quick Input and Focus Pickle while paused

    @Test func quickInputAndFocusPickleDoNothingWhilePausedAndWorkAgainAfterResuming() {
        let desktop = Desktop()
        let controller = makeController(desktop)
        let arbiter = PickyGlobalShortcutArbiter()
        arbiter.quickInputSpec = .modifierCombo(modifiers: [.command], keyCode: 49)
        arbiter.focusPickleSpec = .modifierCombo(modifiers: [.option], keyCode: 3)
        arbiter.blocksShortcut = { controller.blocksShortcut() }
        var quickInputs = 0
        var focuses = 0
        let cancellables = [
            arbiter.quickInputDetector.eventPublisher.sink { _ in quickInputs += 1 },
            arbiter.focusPicklePublisher.sink { _ in focuses += 1 },
        ]
        defer { cancellables.forEach { $0.cancel() } }
        func pressBoth() {
            for (keyCode, flags) in [(UInt16(49), NSEvent.ModifierFlags.command), (UInt16(3), .option)] {
                for type in [CGEventType.keyDown, .keyUp] {
                    _ = arbiter.handle(PickyGlobalShortcutRawEvent(
                        eventType: type, keyCode: keyCode, modifierFlagsRawValue: UInt64(flags.rawValue), isAutorepeat: false,
                        isPhysicalModifierDown: nil, mouseLocation: .zero, observedAt: desktop.now
                    ), wasPushToTalkPreviouslyPressed: false)
                }
            }
        }

        controller.pause()
        pressBoth()
        #expect(quickInputs == 0 && focuses == 0)

        controller.resume()
        pressBoth()
        #expect(quickInputs == 1 && focuses == 1)
    }

    // MARK: - Game categories

    @Test func everyGameCategoryCountsAsAGame() {
        #expect(PickyShortcutPausePolicy.isGameCategory("public.app-category.games"))
        #expect(PickyShortcutPausePolicy.isGameCategory("public.app-category.action-games"))
        #expect(PickyShortcutPausePolicy.isGameCategory("public.app-category.role-playing-games"))
        #expect(!PickyShortcutPausePolicy.isGameCategory("public.app-category.developer-tools"))
        #expect(!PickyShortcutPausePolicy.isGameCategory(nil))
    }

    // MARK: - Stored rules

    @Test func theGameRuleAndListedAppsAreKeptForTheNextLaunch() {
        let desktop = Desktop()
        let rules = PickyShortcutPauseSettings(pausesDuringGames: false, apps: [.init(bundleID: "com.example.editor", name: "Editor")])
        makeController(desktop).update(rules)

        let relaunched = makeController(desktop)
        bring(Self.editor, toFrontOf: desktop, relaunched)

        #expect(relaunched.settings == rules)
        #expect(relaunched.cause == .automatic(appName: "Editor"))
    }

    @Test func aPauseTheUserMadeDoesNotOutliveTheApp() {
        let desktop = Desktop()
        makeController(desktop).pause()

        #expect(makeController(desktop).cause == nil)
    }

    @Test func rulesStoredWithoutTheGameSwitchPauseDuringGames() throws {
        let stored = try JSONDecoder().decode(PickyShortcutPauseSettings.self, from: Data(#"{"apps":[]}"#.utf8))

        #expect(stored == PickyShortcutPauseSettings(pausesDuringGames: true, apps: []))
    }
}
