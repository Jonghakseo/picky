//
//  PickyShortcutPauseTests.swift
//  PickyTests
//
//  "Pause Shortcuts": which pressed shortcut is dropped or announced while the user paused Picky's global shortcuts.
//

import AppKit
import Combine
import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyShortcutPauseTests {
    private static let game = PickyShortcutPauseFrontApp(isGame: true, isFullScreen: true)
    private static let windowedGame = PickyShortcutPauseFrontApp(isGame: true, isFullScreen: false)
    private static let editor = PickyShortcutPauseFrontApp(isGame: false, isFullScreen: false)
    private static let fullScreenBrowser = PickyShortcutPauseFrontApp(isGame: false, isFullScreen: true)

    /// The system the controller reads: the app in front and the clock.
    private final class Desktop {
        var front: PickyShortcutPauseFrontApp?
        var now = Date(timeIntervalSince1970: 1_800_000_000)
        /// How often the app in front was read from the system (a window-list query in the app).
        var frontReads = 0
    }

    private func makeController(_ desktop: Desktop) -> PickyShortcutPauseController {
        PickyShortcutPauseController(environment: .init(
            frontApp: {
                desktop.frontReads += 1
                return desktop.front
            },
            now: { desktop.now }
        ))
    }

    // MARK: - A shortcut pressed while paused

    @Test func shortcutsRunUntilTheUserPausesAndAgainAfterResuming() {
        let desktop = Desktop()
        let controller = makeController(desktop)
        var reminders = 0
        let cancellable = controller.reminders.sink { reminders += 1 }
        defer { cancellable.cancel() }

        #expect(!controller.blocksShortcut())
        controller.toggle()
        #expect(controller.isPaused && controller.blocksShortcut())
        controller.toggle()
        #expect(!controller.isPaused && !controller.blocksShortcut())
        #expect(reminders == 1)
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
            desktop.front = app
            desktop.now += 30
            #expect(controller.blocksShortcut())
        }
        #expect(reminders == 0)

        // Back in an ordinary app, the next look reminds.
        desktop.front = Self.editor
        desktop.now += 30
        #expect(controller.blocksShortcut())
        #expect(reminders == 1)
    }

    @Test func shortcutsPressedOverAndOverInAGameReadTheAppInFrontOnce() {
        let desktop = Desktop()
        desktop.front = Self.game
        let controller = makeController(desktop)
        controller.pause()

        for _ in 0..<50 { #expect(controller.blocksShortcut()) }

        #expect(desktop.frontReads == 1)
    }

    @Test func pausingAgainRemindsRightAway() {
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

    @Test func aNewControllerStartsWithShortcutsOn() {
        let desktop = Desktop()
        makeController(desktop).pause()

        #expect(!makeController(desktop).isPaused)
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
}
