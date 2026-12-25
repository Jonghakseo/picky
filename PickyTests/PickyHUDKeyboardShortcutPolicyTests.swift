//
//  PickyHUDKeyboardShortcutPolicyTests.swift
//  PickyTests
//
//  Characterization coverage for HUD-owned keyboard shortcuts before moving
//  shortcut matching out of PickyHUDView.
//

import AppKit
import Testing
@testable import Picky

struct PickyHUDKeyboardShortcutPolicyTests {
    @Test func cycleDirectionSupportsBracketKeyCodesAndCharacters() {
        #expect(PickyHUDKeyboardShortcutPolicy.cycleDirection(keyCode: 33, charactersIgnoringModifiers: "{") == -1)
        #expect(PickyHUDKeyboardShortcutPolicy.cycleDirection(keyCode: 30, charactersIgnoringModifiers: "}") == 1)
        #expect(PickyHUDKeyboardShortcutPolicy.cycleDirection(keyCode: 0, charactersIgnoringModifiers: "[") == -1)
        #expect(PickyHUDKeyboardShortcutPolicy.cycleDirection(keyCode: 0, charactersIgnoringModifiers: "]") == 1)
        #expect(PickyHUDKeyboardShortcutPolicy.cycleDirection(keyCode: 0, charactersIgnoringModifiers: "x") == nil)
    }

    /// Esc on an active Pickle is a stop request, never a silent dismissal of
    /// the run the user is watching; only a card with nothing to stop closes.
    @Test func cardEscapeStopsActiveRunsAndClosesIdleCards() {
        for status in [PickySessionStatus.running, .queued, .waiting_for_input] {
            #expect(PickyHUDKeyboardShortcutPolicy.cardEscapeOutcome(status: status) == .stop)
        }
        for status in [PickySessionStatus.blocked, .completed, .failed, .cancelled] {
            #expect(PickyHUDKeyboardShortcutPolicy.cardEscapeOutcome(status: status) == .close)
        }
        #expect(PickyHUDKeyboardShortcutPolicy.cardEscapeOutcome(status: nil) == .close)
    }

    @Test func composerFocusShortcutRequiresPlainReturnOrKeypadEnter() {
        #expect(PickyHUDKeyboardShortcutPolicy.isComposerFocusShortcut(keyCode: 36, modifiers: []) == true)
        #expect(PickyHUDKeyboardShortcutPolicy.isComposerFocusShortcut(keyCode: 76, modifiers: []) == true)
        #expect(PickyHUDKeyboardShortcutPolicy.isComposerFocusShortcut(keyCode: 36, modifiers: .command) == false)
    }

    @MainActor @Test func composerFocusRoutingAllowsOnlyPanelFallbackResponders() {
        let panel = NSResponder()
        let contentView = NSView()
        let otherResponder = NSResponder()

        #expect(PickyHUDKeyboardShortcutPolicy.isPanelFirstResponderFallback(nil, panel: panel))
        #expect(PickyHUDKeyboardShortcutPolicy.isPanelFirstResponderFallback(panel, panel: panel))
        #expect(!PickyHUDKeyboardShortcutPolicy.isPanelFirstResponderFallback(contentView, panel: panel))
        #expect(!PickyHUDKeyboardShortcutPolicy.isPanelFirstResponderFallback(otherResponder, panel: panel))
    }

    @MainActor @Test func readOnlySelectableBubbleTextDoesNotOwnInputShortcuts() {
        let markdownText = SelfSizingMarkdownTextView()
        markdownText.isEditable = false
        markdownText.isSelectable = true
        let tableCell = NSTextField(labelWithString: "Selectable result")
        tableCell.isSelectable = true

        #expect(!PickyHUDKeyboardShortcutPolicy.isEditableTextInputFocused(markdownText))
        #expect(!PickyHUDKeyboardShortcutPolicy.isEditableTextInputFocused(tableCell))
    }

    @MainActor @Test func editableComposerAndTitleInputsKeepOwningEscape() {
        let composer = NSTextView()
        composer.isEditable = true
        let titleField = NSTextField(string: "Pickle title")
        titleField.isEditable = true

        #expect(PickyHUDKeyboardShortcutPolicy.isEditableTextInputFocused(composer))
        #expect(PickyHUDKeyboardShortcutPolicy.isEditableTextInputFocused(titleField))
    }

    @Test func terminalFocusInterceptsHUDShellShortcutsButPassesInputShortcutsThrough() {
        // ⌘T no longer belongs to the HUD, so a focused terminal keeps it.
        #expect(PickyHUDKeyboardShortcutPolicy.shouldInterceptWhileTerminalFocused(keyCode: 17, charactersIgnoringModifiers: "t", modifiers: .command) == false)
        #expect(PickyHUDKeyboardShortcutPolicy.shouldInterceptWhileTerminalFocused(keyCode: 14, charactersIgnoringModifiers: "e", modifiers: .command) == true)
        #expect(PickyHUDKeyboardShortcutPolicy.shouldInterceptWhileTerminalFocused(keyCode: 0, charactersIgnoringModifiers: "E", modifiers: .command) == true)
        #expect(PickyHUDKeyboardShortcutPolicy.shouldInterceptWhileTerminalFocused(keyCode: 13, charactersIgnoringModifiers: "w", modifiers: .command) == true)
        #expect(PickyHUDKeyboardShortcutPolicy.shouldInterceptWhileTerminalFocused(keyCode: 0, charactersIgnoringModifiers: "W", modifiers: .command) == true)
        #expect(PickyHUDKeyboardShortcutPolicy.shouldInterceptWhileTerminalFocused(keyCode: 8, charactersIgnoringModifiers: "c", modifiers: .command) == false)
        #expect(PickyHUDKeyboardShortcutPolicy.shouldInterceptWhileTerminalFocused(keyCode: 9, charactersIgnoringModifiers: "v", modifiers: .command) == false)
        #expect(PickyHUDKeyboardShortcutPolicy.shouldInterceptWhileTerminalFocused(keyCode: 13, charactersIgnoringModifiers: "w", modifiers: [.command, .shift]) == false)
        #expect(PickyHUDKeyboardShortcutPolicy.shouldInterceptWhileTerminalFocused(keyCode: 17, charactersIgnoringModifiers: "t", modifiers: []) == false)
        #expect(PickyHUDKeyboardShortcutPolicy.shouldInterceptWhileTerminalFocused(keyCode: 0, charactersIgnoringModifiers: "a", modifiers: .control) == false)
    }

    @Test func commandShortcutMatchersSupportKeyCodesAndCharacters() {
        #expect(PickyHUDKeyboardShortcutPolicy.isLatestResponseReportShortcut(keyCode: 15, charactersIgnoringModifiers: "r", modifiers: .command) == true)
        #expect(PickyHUDKeyboardShortcutPolicy.isLatestResponseReportShortcut(keyCode: 15, charactersIgnoringModifiers: "r", modifiers: [.command, .shift]) == false)
        #expect(PickyHUDKeyboardShortcutPolicy.isLatestResponseReportShortcut(keyCode: 0, charactersIgnoringModifiers: "R", modifiers: .command) == true)

        #expect(PickyHUDKeyboardShortcutPolicy.isNotifyOnCompletionShortcut(keyCode: 45, charactersIgnoringModifiers: "n", modifiers: .command) == true)
        #expect(PickyHUDKeyboardShortcutPolicy.isNotifyOnCompletionShortcut(keyCode: 45, charactersIgnoringModifiers: "n", modifiers: .control) == false)
        #expect(PickyHUDKeyboardShortcutPolicy.isNotifyOnCompletionShortcut(keyCode: 0, charactersIgnoringModifiers: "N", modifiers: .command) == true)

        #expect(PickyHUDKeyboardShortcutPolicy.isExtendedTerminalShortcut(keyCode: 14, charactersIgnoringModifiers: "e", modifiers: .command) == true)
        #expect(PickyHUDKeyboardShortcutPolicy.isExtendedTerminalShortcut(keyCode: 14, charactersIgnoringModifiers: "e", modifiers: .control) == false)
        #expect(PickyHUDKeyboardShortcutPolicy.isExtendedTerminalShortcut(keyCode: 0, charactersIgnoringModifiers: "E", modifiers: .command) == true)

        #expect(PickyHUDKeyboardShortcutPolicy.isScreenContextTargetShortcut(keyCode: 40, charactersIgnoringModifiers: "k", modifiers: .command) == true)
        #expect(PickyHUDKeyboardShortcutPolicy.isScreenContextTargetShortcut(keyCode: 40, charactersIgnoringModifiers: "k", modifiers: .control) == false)
        #expect(PickyHUDKeyboardShortcutPolicy.isScreenContextTargetShortcut(keyCode: 0, charactersIgnoringModifiers: "K", modifiers: .command) == true)
    }

    /// Where the layout types an ASCII letter, that letter decides; only a layout without one (Korean, Russian) goes by the key's place.
    @Test func commandShortcutMatchersFollowTheLetterTheLayoutTypes() {
        typealias Policy = PickyHUDKeyboardShortcutPolicy
        let matchers = [
            LetterMatcher(name: "terminal w", letter: "w", place: 13, korean: "ㅈ", russian: "ц", dvorak: ",") { Policy.shouldInterceptWhileTerminalFocused(keyCode: $0, charactersIgnoringModifiers: $1, modifiers: .command) },
            LetterMatcher(name: "terminal e", letter: "e", place: 14, korean: "ㄷ", russian: "у", dvorak: ".") { Policy.shouldInterceptWhileTerminalFocused(keyCode: $0, charactersIgnoringModifiers: $1, modifiers: .command) },
            LetterMatcher(name: "report r", letter: "r", place: 15, korean: "ㄱ", russian: "к", dvorak: "p") { Policy.isLatestResponseReportShortcut(keyCode: $0, charactersIgnoringModifiers: $1, modifiers: .command) },
            LetterMatcher(name: "notify n", letter: "n", place: 45, korean: "ㅜ", russian: "т", dvorak: "b") { Policy.isNotifyOnCompletionShortcut(keyCode: $0, charactersIgnoringModifiers: $1, modifiers: .command) },
            LetterMatcher(name: "terminal panel e", letter: "e", place: 14, korean: "ㄷ", russian: "у", dvorak: ".") { Policy.isExtendedTerminalShortcut(keyCode: $0, charactersIgnoringModifiers: $1, modifiers: .command) },
            LetterMatcher(name: "screen context k", letter: "k", place: 40, korean: "ㅏ", russian: "л", dvorak: "t") { Policy.isScreenContextTargetShortcut(keyCode: $0, charactersIgnoringModifiers: $1, modifiers: .command) },
        ]
        for matcher in matchers {
            #expect(matcher.matches(matcher.place, matcher.letter), "\(matcher.name): QWERTY")
            #expect(matcher.matches(matcher.place, matcher.korean), "\(matcher.name): Korean")
            #expect(matcher.matches(matcher.place, matcher.russian), "\(matcher.name): Russian")
            #expect(!matcher.matches(matcher.place, matcher.dvorak), "\(matcher.name): Dvorak has another key there")
            #expect(matcher.matches(99, matcher.letter), "\(matcher.name): the letter at another place")
        }
        #expect(!Policy.shouldInterceptWhileTerminalFocused(keyCode: 13, charactersIgnoringModifiers: "z", modifiers: .command), "AZERTY Cmd+Z")
    }

    @Test func archiveSessionUsesCommandDeleteOnly() {
        #expect(PickyHUDKeyboardShortcutPolicy.isArchiveSessionShortcut(keyCode: 51, modifiers: .command) == true)
        #expect(PickyHUDKeyboardShortcutPolicy.isArchiveSessionShortcut(keyCode: 51, modifiers: []) == false)
        #expect(PickyHUDKeyboardShortcutPolicy.isArchiveSessionShortcut(keyCode: 51, modifiers: [.command, .shift]) == false)
        #expect(PickyHUDKeyboardShortcutPolicy.isArchiveSessionShortcut(keyCode: 117, modifiers: .command) == false)
    }

    @MainActor @Test func archiveShortcutArchivesFromEmptyComposerButKeepsLineDeleteWithText() {
        let composer = PickyIMENSTextView()
        composer.isEditable = true
        #expect(PickyHUDKeyboardShortcutPolicy.archiveShortcutReachesCard(firstResponder: composer))

        composer.string = "draft"
        #expect(!PickyHUDKeyboardShortcutPolicy.archiveShortcutReachesCard(firstResponder: composer))

        let titleEditor = NSTextView()
        titleEditor.isEditable = true
        #expect(!PickyHUDKeyboardShortcutPolicy.archiveShortcutReachesCard(firstResponder: titleEditor))

        #expect(PickyHUDKeyboardShortcutPolicy.archiveShortcutReachesCard(firstResponder: nil))
    }

    /// Opening a card puts the text cursor in its composer, and the header badge
    /// shows the K hint while Command is held: the key must work from there.
    @MainActor @Test func screenContextTargetShortcutWorksFromTheComposerButNotFromOtherEditors() {
        let composer = PickyIMENSTextView()
        composer.isEditable = true
        composer.string = "a draft in progress"
        #expect(PickyHUDKeyboardShortcutPolicy.screenContextTargetShortcutReachesCard(firstResponder: composer))

        let titleEditor = NSTextView()
        titleEditor.isEditable = true
        #expect(!PickyHUDKeyboardShortcutPolicy.screenContextTargetShortcutReachesCard(firstResponder: titleEditor))
        let field = NSTextField()
        field.isEditable = true
        #expect(!PickyHUDKeyboardShortcutPolicy.screenContextTargetShortcutReachesCard(firstResponder: field))

        #expect(PickyHUDKeyboardShortcutPolicy.screenContextTargetShortcutReachesCard(firstResponder: nil))
    }
}

/// One of the policy's letter matchers, with what other layouts type at the letter's QWERTY place.
private struct LetterMatcher {
    let name: String
    let letter: String
    let place: UInt16
    let korean: String
    let russian: String
    let dvorak: String
    let matches: (UInt16, String) -> Bool
}
