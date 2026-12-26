//
//  PickyHUDKeyboardShortcutPolicy.swift
//  Picky
//
//  HUD-owned keyboard shortcut matching. Kept separate from PickyHUDView so
//  shortcut routing can be characterized without touching SwiftUI view identity.
//

import AppKit

/// What a plain Esc does to the opened Pickle card when no text editor or
/// transient surface (autocomplete, group list, drag, popover) claimed it.
enum PickyHUDCardEscapeOutcome: Equatable {
    /// Stop the run, like Pi's single-Esc abort. The card stays open.
    case stop
    /// Nothing to stop, so Esc dismisses the card (same as Cmd+W).
    case close
}

enum PickyHUDKeyboardShortcutPolicy {
    /// A running card must never vanish from the Esc the user meant as "stop";
    /// closing remains available through Cmd+W. An idle card closes.
    static func cardEscapeOutcome(status: PickySessionStatus?) -> PickyHUDCardEscapeOutcome {
        guard let status, PickyComposerStopPolicy.canStop(status) else { return .close }
        return .stop
    }

    private static let leftBracketKeyCode: UInt16 = 33
    private static let rightBracketKeyCode: UInt16 = 30
    private static let rKeyCode: UInt16 = 15
    private static let eKeyCode: UInt16 = 14
    private static let nKeyCode: UInt16 = 45
    private static let kKeyCode: UInt16 = 40
    private static let returnKeyCode: UInt16 = 36
    private static let keypadEnterKeyCode: UInt16 = 76
    private static let deleteKeyCode: UInt16 = 51

    static func isComposerFocusShortcut(keyCode: UInt16, modifiers: NSEvent.ModifierFlags) -> Bool {
        modifiers.intersection([.command, .shift, .option, .control]).isEmpty
            && (keyCode == returnKeyCode || keyCode == keypadEnterKeyCode)
    }

    /// Plain Return focuses the open card's composer only when no responder
    /// owns the key: the panel itself is the fallback and no text input is focused.
    static func returnFocusesComposer(
        isPlainReturn: Bool,
        isTextInputFocused: Bool,
        isHUDFallbackResponder: Bool,
        hasActiveCard: Bool
    ) -> Bool {
        isPlainReturn && !isTextInputFocused && isHUDFallbackResponder && hasActiveCard
    }

    /// Only the panel itself or no responder represents an unintentional input
    /// fallback. Any mounted responder, including an NSHostingView, owns its
    /// own keyboard intent and must not be replaced by the composer shortcut.
    static func isPanelFirstResponderFallback(
        _ firstResponder: NSResponder?,
        panel: NSResponder
    ) -> Bool {
        firstResponder == nil || firstResponder === panel
    }

    /// Only editable controls own text-input shortcuts. Conversation bubbles use
    /// selectable, read-only NSTextView/NSTextField instances for copy support;
    /// treating those as editors prevents shell-level Escape dismissal after a
    /// user clicks or selects response text.
    static func isEditableTextInputFocused(_ firstResponder: NSResponder?) -> Bool {
        if let textView = firstResponder as? NSTextView {
            return textView.isEditable
        }
        if let textField = firstResponder as? NSTextField {
            return textField.isEditable
        }
        return false
    }

    /// While a terminal is focused, the HUD forwards virtually every key to the
    /// terminal so cmd-based TUI shortcuts (⌘C, ⌘V, ⌘arrows, etc.) reach the shell.
    /// Cmd+E (hide the local extended terminal) and Cmd+W (close the held card)
    /// stay owned by the HUD because they control the Picky shell around the
    /// terminal instead of terminal input.
    static func shouldInterceptWhileTerminalFocused(
        keyCode: UInt16,
        characters: String? = nil,
        charactersIgnoringModifiers: String?,
        modifiers: NSEvent.ModifierFlags
    ) -> Bool {
        guard modifiers == .command else { return false }
        if isExtendedTerminalShortcut(
            keyCode: keyCode,
            characters: characters,
            charactersIgnoringModifiers: charactersIgnoringModifiers,
            modifiers: modifiers
        ) {
            return true
        }
        return PickyCommandKey.isLetter(
            "w",
            ansiKeyCode: PickyPanelKeyboardShortcut.ansiWKeyCode,
            keyCode: keyCode,
            characters: characters,
            charactersIgnoringModifiers: charactersIgnoringModifiers
        )
    }

    static func isLatestResponseReportShortcut(
        keyCode: UInt16,
        characters: String? = nil,
        charactersIgnoringModifiers: String?,
        modifiers: NSEvent.ModifierFlags
    ) -> Bool {
        guard modifiers == .command else { return false }
        return PickyCommandKey.isLetter(
            "r",
            ansiKeyCode: rKeyCode,
            keyCode: keyCode,
            characters: characters,
            charactersIgnoringModifiers: charactersIgnoringModifiers
        )
    }

    static func isNotifyOnCompletionShortcut(
        keyCode: UInt16,
        characters: String? = nil,
        charactersIgnoringModifiers: String?,
        modifiers: NSEvent.ModifierFlags
    ) -> Bool {
        guard modifiers == .command else { return false }
        return PickyCommandKey.isLetter(
            "n",
            ansiKeyCode: nKeyCode,
            keyCode: keyCode,
            characters: characters,
            charactersIgnoringModifiers: charactersIgnoringModifiers
        )
    }

    static func isExtendedTerminalShortcut(
        keyCode: UInt16,
        characters: String? = nil,
        charactersIgnoringModifiers: String?,
        modifiers: NSEvent.ModifierFlags
    ) -> Bool {
        guard modifiers == .command else { return false }
        return PickyCommandKey.isLetter(
            "e",
            ansiKeyCode: eKeyCode,
            keyCode: keyCode,
            characters: characters,
            charactersIgnoringModifiers: charactersIgnoringModifiers
        )
    }

    static func isScreenContextTargetShortcut(
        keyCode: UInt16,
        characters: String? = nil,
        charactersIgnoringModifiers: String?,
        modifiers: NSEvent.ModifierFlags
    ) -> Bool {
        guard modifiers == .command else { return false }
        return PickyCommandKey.isLetter(
            "k",
            ansiKeyCode: kKeyCode,
            keyCode: keyCode,
            characters: characters,
            charactersIgnoringModifiers: charactersIgnoringModifiers
        )
    }

    /// Cmd+K arms or disarms the open Pickle from its own composer too. Opening a
    /// card puts the text cursor there, and the header badge shows the K hint
    /// while Command is held, so the key has to work from that state. Other
    /// editors (title rename, field editors) keep the key.
    static func screenContextTargetShortcutReachesCard(firstResponder: NSResponder?) -> Bool {
        guard isEditableTextInputFocused(firstResponder) else { return true }
        return firstResponder is PickyIMENSTextView
    }

    /// Matched on the key code alone because the delete key reports the
    /// non-printing U+007F, which no character fallback can widen.
    static func isArchiveSessionShortcut(
        keyCode: UInt16,
        modifiers: NSEvent.ModifierFlags
    ) -> Bool {
        modifiers == .command && keyCode == deleteKeyCode
    }

    /// Cmd+Delete archives the open Pickle unless the focused editor has text
    /// it could delete to line start. An empty Pickle composer has nothing to
    /// delete, so the shortcut archives there too; other editors (title rename,
    /// field editors) always keep the key.
    static func archiveShortcutReachesCard(firstResponder: NSResponder?) -> Bool {
        guard isEditableTextInputFocused(firstResponder) else { return true }
        guard let composer = firstResponder as? PickyIMENSTextView else { return false }
        return composer.string.isEmpty && !composer.hasMarkedText()
    }

    static func cycleDirection(keyCode: UInt16, charactersIgnoringModifiers: String?) -> Int? {
        switch keyCode {
        case leftBracketKeyCode: return -1
        case rightBracketKeyCode: return 1
        default: break
        }

        switch charactersIgnoringModifiers {
        case "[", "{": return -1
        case "]", "}": return 1
        default: return nil
        }
    }
}
