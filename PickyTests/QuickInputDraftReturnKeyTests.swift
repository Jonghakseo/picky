//
//  QuickInputDraftReturnKeyTests.swift
//  PickyTests
//
//  Return in the Quick Input draft, now that it can run over several lines:
//  Return sends it and Option-Return starts a new line. Driven through the
//  production view with key events, in a window that is never ordered in.
//

import AppKit
import SwiftUI
import Testing
@testable import Picky

@MainActor
struct QuickInputDraftReturnKeyTests {
    private struct EditedDraft {
        let viewModel: QuickInputPanelViewModel
        let editor: NSTextView
        // Keeps the hosting view and the editor alive for the test.
        let window: NSWindow
    }

    private func editor(in view: NSView) -> NSTextView? {
        if let textView = view as? NSTextView, textView.isEditable { return textView }
        return view.subviews.lazy.compactMap { self.editor(in: $0) }.first
    }

    /// The draft box of the production view, holding the cursor.
    private func editedDraft() throws -> EditedDraft {
        let settingsURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("picky-quick-input-return-\(UUID().uuidString).json")
        let viewModel = QuickInputPanelViewModel()
        viewModel.beginPresentation()
        let fontScale = PickyAppFontScaleStore(settingsStore: PickySettingsStore(url: settingsURL))
        let host = NSHostingView(rootView: PickyAppFontScaleRoot(store: fontScale) {
            QuickInputPanelView(viewModel: viewModel, tasks: PickyMainTaskStore())
        })
        host.frame = NSRect(origin: .zero, size: host.fittingSize)
        let window = NSWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: true)
        window.contentView = host
        host.layoutSubtreeIfNeeded()
        let editor = try #require(editor(in: host))
        #expect(window.makeFirstResponder(editor))
        return EditedDraft(viewModel: viewModel, editor: editor, window: window)
    }

    private func type(_ text: String, into editor: NSTextView) {
        editor.insertText(text, replacementRange: NSRange(location: NSNotFound, length: 0))
    }

    private func pressReturn(_ modifiers: NSEvent.ModifierFlags = [], in draft: EditedDraft) throws {
        draft.window.sendEvent(try #require(NSEvent.keyEvent(
            with: .keyDown, location: .zero, modifierFlags: modifiers, timestamp: 0, windowNumber: draft.window.windowNumber, context: nil,
            characters: "\r", charactersIgnoringModifiers: "\r", isARepeat: false, keyCode: PickyIMENSTextView.returnKeyCode)))
    }

    @Test func optionReturnStartsANewLineInTheDraftAndReturnSendsIt() throws {
        let draft = try editedDraft()
        var sent: [String] = []
        draft.viewModel.onSubmit = { text, _ in sent.append(text) }

        type("first line", into: draft.editor)
        try pressReturn(.option, in: draft)
        type("second line", into: draft.editor)
        #expect(draft.viewModel.draftText == "first line\nsecond line")
        #expect(sent.isEmpty)

        try pressReturn(in: draft)
        #expect(sent == ["first line\nsecond line"])
        #expect(draft.viewModel.draftText == "first line\nsecond line", "Return sends the draft and writes nothing into it")
    }
}
