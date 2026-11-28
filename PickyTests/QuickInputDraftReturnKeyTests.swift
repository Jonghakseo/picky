//
//  QuickInputDraftReturnKeyTests.swift
//  PickyTests
//
//  Return in the Quick Input draft, now that it can run over several lines:
//  Return sends it and Option-Return starts a new line. Driven through the
//  production view while its field is edited, in a window that is never
//  ordered in.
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
        // Keeps the hosting view and the field editor alive for the test.
        let window: NSWindow
    }

    private func textField(in view: NSView) -> NSTextField? {
        if let field = view as? NSTextField { return field }
        return view.subviews.lazy.compactMap { self.textField(in: $0) }.first
    }

    /// The draft field of the production view, being edited.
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
        let field = try #require(textField(in: host))
        #expect(window.makeFirstResponder(field))
        let editor = try #require(window.firstResponder as? NSTextView)
        return EditedDraft(viewModel: viewModel, editor: editor, window: window)
    }

    private func type(_ text: String, into editor: NSTextView) {
        editor.insertText(text, replacementRange: NSRange(location: NSNotFound, length: 0))
    }

    /// The commands the key bindings send: Return is `insertNewline:`, Option-Return
    /// `insertNewlineIgnoringFieldEditor:`.
    @Test func optionReturnStartsANewLineInTheDraftAndReturnSendsIt() throws {
        let draft = try editedDraft()
        var sent: [String] = []
        draft.viewModel.onSubmit = { text, _ in sent.append(text) }

        type("first line", into: draft.editor)
        draft.editor.doCommand(by: #selector(NSResponder.insertNewlineIgnoringFieldEditor(_:)))
        type("second line", into: draft.editor)
        #expect(draft.viewModel.draftText == "first line\nsecond line")
        #expect(sent.isEmpty)

        draft.editor.doCommand(by: #selector(NSResponder.insertNewline(_:)))
        #expect(sent == ["first line\nsecond line"])
    }
}
