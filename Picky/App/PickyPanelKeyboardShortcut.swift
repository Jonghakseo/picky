//
//  PickyPanelKeyboardShortcut.swift
//  Picky
//
//  Shared keyboard handling for detached AppKit panels that live outside the
//  SwiftUI scene/menu command chain.
//

import AppKit

/// Which letter a ⌘ chord was pressed with. The layout decides: ⌘W is the key that types W, also on a French or Dvorak
/// keyboard where it lies elsewhere. Only where the layout types no ASCII character (Korean, Russian) does the key's
/// place decide.
enum PickyCommandKey {
    /// - Parameter characters: what the key types with ⌘ held. It differs from `charactersIgnoringModifiers` on
    ///   layouts that change under ⌘ ("Dvorak - QWERTY ⌘") and is what the menu bar goes by.
    static func isLetter(
        _ letter: String,
        ansiKeyCode: UInt16,
        keyCode: UInt16,
        characters: String?,
        charactersIgnoringModifiers: String?
    ) -> Bool {
        for typed in [characters, charactersIgnoringModifiers] {
            if let typed, isPrintableASCII(typed) { return typed.lowercased() == letter }
        }
        return keyCode == ansiKeyCode
    }

    private static func isPrintableASCII(_ text: String) -> Bool {
        text.unicodeScalars.count == 1 && text.unicodeScalars.allSatisfy { (0x20...0x7E).contains($0.value) }
    }
}

enum PickyPanelKeyboardShortcut {
    static let ansiWKeyCode: UInt16 = 13

    static func isCloseWindowShortcut(_ event: NSEvent) -> Bool {
        guard event.type == .keyDown else { return false }

        let modifiers = event.modifierFlags.intersection([.command, .option, .control, .shift])
        guard modifiers == .command else { return false }

        return PickyCommandKey.isLetter(
            "w",
            ansiKeyCode: ansiWKeyCode,
            keyCode: event.keyCode,
            characters: event.characters,
            charactersIgnoringModifiers: event.charactersIgnoringModifiers
        )
    }
}

extension NSWindow {
    @discardableResult
    func handlePickyCloseWindowShortcut(_ event: NSEvent) -> Bool {
        guard PickyPanelKeyboardShortcut.isCloseWindowShortcut(event) else { return false }
        performClose(nil)
        return true
    }
}
