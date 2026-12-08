//
//  PickyShortcutSpecTests.swift
//  PickyTests
//
//  Round-trip serialization and conflict / display behaviour for the shared
//  shortcut spec model.
//

import AppKit
import Foundation
import Testing
@testable import Picky

struct PickyShortcutSpecTests {
    @Test func defaultsAreValid() {
        #expect(PickyShortcutSpec.defaultPushToTalk.isValid)
        #expect(PickyShortcutSpec.defaultQuickInput.isValid)
        #expect(PickyShortcutSpec.defaultFocusPickle.isValid)
    }

    @Test func emptyModifierComboIsInvalid() {
        let spec = PickyShortcutSpec.modifierCombo(modifiers: [], keyCode: nil)
        #expect(spec.isValid == false)
    }

    @Test func doubleTapWithMultipleModifiersIsInvalid() {
        let spec = PickyShortcutSpec.doubleTapModifier([.control, .option])
        #expect(spec.isValid == false)
    }

    @Test func keyCapsForControlOptionRenderInCanonicalOrder() {
        let spec = PickyShortcutSpec.modifierCombo(modifiers: [.control, .option], keyCode: nil)
        #expect(spec.keyCaps.map(\.label) == ["control", "option"])
    }

    @Test func keyCapsForDoubleTapShowSameModifierTwice() {
        let spec = PickyShortcutSpec.doubleTapModifier(.control)
        #expect(spec.keyCaps.map(\.label) == ["control", "control"])
    }

    @Test func keyCapsForComboAppendsKeyCap() {
        let spec = PickyShortcutSpec.modifierCombo(modifiers: [.shift], keyCode: 6) // Z
        #expect(spec.keyCaps.map(\.label) == ["shift", "Z"])
    }

    @Test func physicalCommandChordRendersDistinctLeftAndRightKeyCaps() {
        let spec = PickyShortcutSpec.defaultFocusPickle
        #expect(spec.summaryString == "L⌘R⌘")
        #expect(spec.keyCaps.map(\.label) == ["left", "right"])
        #expect(spec.keyCaps.map(\.accessibilityLabel) == ["left Command", "right Command"])
    }

    @Test func conflictsBetweenDoubleTapAndModifierOnly() {
        let modifierOnly = PickyShortcutSpec.modifierCombo(modifiers: .control, keyCode: nil)
        let doubleTap = PickyShortcutSpec.doubleTapModifier(.control)
        #expect(modifierOnly.conflicts(with: doubleTap))
        #expect(doubleTap.conflicts(with: modifierOnly))
    }

    @Test func doubleTapDoesNotConflictWithComboUsingDifferentModifier() {
        let combo = PickyShortcutSpec.modifierCombo(modifiers: [.control, .option], keyCode: nil)
        let doubleTap = PickyShortcutSpec.doubleTapModifier(.shift)
        #expect(combo.conflicts(with: doubleTap) == false)
    }

    @Test func physicalCommandChordConflictMatrixIsSymmetric() {
        let chord = PickyShortcutSpec.defaultFocusPickle
        let commandOnly = PickyShortcutSpec.modifierCombo(modifiers: .command, keyCode: nil)
        let commandDoubleTap = PickyShortcutSpec.doubleTapModifier(.command)
        let commandKey = PickyShortcutSpec.modifierCombo(modifiers: .command, keyCode: 49)

        #expect(chord.conflicts(with: commandOnly))
        #expect(commandOnly.conflicts(with: chord))
        #expect(chord.conflicts(with: commandDoubleTap))
        #expect(commandDoubleTap.conflicts(with: chord))
        #expect(chord.conflicts(with: commandKey) == false)
        #expect(commandKey.conflicts(with: chord) == false)
    }

    @Test func roundTripModifierCombo() throws {
        let original = PickyShortcutSpec.modifierCombo(modifiers: [.control, .option], keyCode: 49)
        let encoded = try JSONEncoder().encode(original)
        let decoded = try JSONDecoder().decode(PickyShortcutSpec.self, from: encoded)
        #expect(decoded == original)
    }

    @Test func roundTripDoubleTap() throws {
        let original = PickyShortcutSpec.doubleTapModifier(.control)
        let encoded = try JSONEncoder().encode(original)
        let decoded = try JSONDecoder().decode(PickyShortcutSpec.self, from: encoded)
        #expect(decoded == original)
    }

    @Test func roundTripPhysicalModifierChord() throws {
        let original = PickyShortcutSpec.defaultFocusPickle
        let encoded = try JSONEncoder().encode(original)
        let decoded = try JSONDecoder().decode(PickyShortcutSpec.self, from: encoded)
        #expect(decoded == original)
    }

    @Test func decodingDropsDeviceDependentModifierBits() throws {
        // Persisted modifier flags are filtered to the device-independent set:
        // 262145 is control (1 << 18) plus the device-dependent left-control bit 0x1.
        let combo = try JSONDecoder().decode(
            PickyShortcutSpec.self,
            from: Data(#"{"kind":"modifierCombo","modifiers":262145}"#.utf8)
        )
        #expect(combo == .modifierCombo(modifiers: [.control], keyCode: nil))

        let doubleTap = try JSONDecoder().decode(
            PickyShortcutSpec.self,
            from: Data(#"{"kind":"doubleTapModifier","modifiers":262145}"#.utf8)
        )
        #expect(doubleTap == .doubleTapModifier(.control))
    }
}

struct BuddyPushToTalkShortcutSpecMatchingTests {
    @Test func modifierOnlyComboTransitionsOnFlagsChanged() {
        let spec = PickyShortcutSpec.modifierCombo(modifiers: [.shift, .control], keyCode: nil)
        let pressed = BuddyPushToTalkShortcut.shortcutTransition(
            for: .flagsChanged,
            keyCode: 0,
            modifierFlagsRawValue: UInt64((NSEvent.ModifierFlags([.shift, .control])).rawValue),
            wasShortcutPreviouslyPressed: false,
            spec: spec
        )
        #expect(pressed == .pressed)

        let released = BuddyPushToTalkShortcut.shortcutTransition(
            for: .flagsChanged,
            keyCode: 0,
            modifierFlagsRawValue: 0,
            wasShortcutPreviouslyPressed: true,
            spec: spec
        )
        #expect(released == .released)
    }

    @Test func modifierComboWithKeyTransitionsOnKeyDownAndKeyUp() {
        let spec = PickyShortcutSpec.modifierCombo(modifiers: [.control, .option], keyCode: 49) // space

        let pressed = BuddyPushToTalkShortcut.shortcutTransition(
            for: .keyDown,
            keyCode: 49,
            modifierFlagsRawValue: UInt64((NSEvent.ModifierFlags([.control, .option])).rawValue),
            wasShortcutPreviouslyPressed: false,
            spec: spec
        )
        #expect(pressed == .pressed)

        let released = BuddyPushToTalkShortcut.shortcutTransition(
            for: .keyUp,
            keyCode: 49,
            modifierFlagsRawValue: UInt64((NSEvent.ModifierFlags([.control, .option])).rawValue),
            wasShortcutPreviouslyPressed: true,
            spec: spec
        )
        #expect(released == .released)
    }

    @Test func modifierComboWithKeyReleasesWhenRequiredModifierIsReleased() {
        let spec = PickyShortcutSpec.modifierCombo(modifiers: [.control, .option], keyCode: 49) // space

        let released = BuddyPushToTalkShortcut.shortcutTransition(
            for: .flagsChanged,
            keyCode: 59,
            modifierFlagsRawValue: UInt64(NSEvent.ModifierFlags.option.rawValue),
            wasShortcutPreviouslyPressed: true,
            spec: spec
        )
        #expect(released == .released)

        let unchanged = BuddyPushToTalkShortcut.shortcutTransition(
            for: .flagsChanged,
            keyCode: 59,
            modifierFlagsRawValue: UInt64((NSEvent.ModifierFlags([.control, .option])).rawValue),
            wasShortcutPreviouslyPressed: true,
            spec: spec
        )
        #expect(unchanged == .none)
    }

    @Test func doubleTapSpecNeverFiresInPushToTalkPath() {
        let spec = PickyShortcutSpec.doubleTapModifier(.control)
        let result = BuddyPushToTalkShortcut.shortcutTransition(
            for: .flagsChanged,
            keyCode: 0,
            modifierFlagsRawValue: UInt64(NSEvent.ModifierFlags.control.rawValue),
            wasShortcutPreviouslyPressed: false,
            spec: spec
        )
        #expect(result == .none)
    }
}
