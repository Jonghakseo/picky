//
//  PickyShortcutPauseTests.swift
//  PickyTests
//
//  "Pause Shortcuts": which pressed shortcut is dropped while the user paused Picky's global shortcuts.
//

import AppKit
import Combine
import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyShortcutPauseTests {
    @Test func aNewControllerStartsWithShortcutsOnAndTheToggleFlipsThePause() {
        let controller = PickyShortcutPauseController()
        #expect(!controller.isPaused)

        controller.toggle()
        #expect(controller.isPaused)
        controller.toggle()
        #expect(!controller.isPaused)
    }

    // MARK: - Push to Talk while paused

    @Test func aPushToTalkPressDuringAPauseIsDroppedWithItsRelease() {
        var gate = PickyShortcutPauseGate()

        let pausedPress = gate.delivers(.pressed, isPaused: true)
        // Resuming while the keys are still down must not turn their release into the end of a recording.
        let releaseAfterResume = gate.delivers(.released, isPaused: false)
        let nextPress = gate.delivers(.pressed, isPaused: false)
        let nextRelease = gate.delivers(.released, isPaused: false)

        #expect([pausedPress, releaseAfterResume, nextPress, nextRelease] == [false, false, true, true])
    }

    @Test func aRecordingThatStartedBeforeThePauseStillEndsOnRelease() {
        var gate = PickyShortcutPauseGate()
        let press = gate.delivers(.pressed, isPaused: false)

        // The pause begins while the user is still holding the shortcut.
        let releaseDuringPause = gate.delivers(.released, isPaused: true)
        let pressDuringPause = gate.delivers(.pressed, isPaused: true)

        #expect([press, releaseDuringPause, pressDuringPause] == [true, true, false])
    }

    // MARK: - Quick Input and Focus Pickle while paused

    @Test func quickInputAndFocusPickleDoNothingWhilePausedAndWorkAgainAfterResuming() {
        let controller = PickyShortcutPauseController()
        let arbiter = PickyGlobalShortcutArbiter()
        arbiter.quickInputSpec = .modifierCombo(modifiers: [.command], keyCode: 49)
        arbiter.focusPickleSpec = .modifierCombo(modifiers: [.option], keyCode: 3)
        arbiter.blocksShortcut = { controller.isPaused }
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
                        isPhysicalModifierDown: nil, mouseLocation: .zero, observedAt: Date(timeIntervalSince1970: 1_800_000_000)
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
}
