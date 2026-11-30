//
//  PickyHubTextAreaTests.swift
//  PickyTests
//
//  The Hub's box for long text: it has the height of its text within its bounds, and its keys answer as in the text fields beside it.
//

import AppKit
import Combine
import SwiftUI
import Testing
@testable import Picky

@MainActor
struct PickyHubTextAreaTests {
    private final class Form: ObservableObject {
        @Published var notes = ""
        @Published var name = "NAME"
    }

    private struct FormView: View {
        @ObservedObject var form: Form

        var body: some View {
            VStack {
                PickyHubTextArea(text: $form.notes, lines: 2...6, accessibilityLabel: "Notes")
                TextField("", text: $form.name)
            }
            .frame(width: 400)
            .environment(\.pickyAppFontScale, 1)
        }
    }

    private func height(of text: String) -> CGFloat {
        let area = PickyHubTextArea(text: .constant(text), lines: 2...6, accessibilityLabel: "Notes")
            .frame(width: 400)
            .environment(\.pickyAppFontScale, 1)
        return NSHostingView(rootView: area).fittingSize.height
    }

    private func lines(_ count: Int) -> String {
        (1...count).map { "line \($0)" }.joined(separator: "\n")
    }

    @Test func boxHasTheHeightOfItsTextWithinItsBounds() {
        let two = height(of: lines(2))
        let three = height(of: lines(3))
        let four = height(of: lines(4))

        #expect(height(of: "") == two)
        #expect(height(of: lines(1)) == two)
        #expect(three > two)
        #expect(four - three == three - two)
        #expect(height(of: lines(6)) == height(of: lines(40)))
        // One paragraph that wraps takes the lines it wraps to, not one.
        #expect(height(of: String(repeating: "word ", count: 60)) > two)
    }

    @Test func boxWithMoreTextThanRoomOpensAtItsFirstLine() throws {
        let area = PickyHubTextArea(text: .constant(lines(7)), lines: 2...6, accessibilityLabel: "Notes")
            .frame(width: 400)
            .environment(\.pickyAppFontScale, 1)
        let host = NSHostingView(rootView: area)
        host.frame = NSRect(origin: .zero, size: host.fittingSize)
        host.layoutSubtreeIfNeeded()

        func scrollViews(in view: NSView) -> [NSScrollView] {
            ((view as? NSScrollView).map { [$0] } ?? []) + view.subviews.flatMap { scrollViews(in: $0) }
        }
        let scrollView = try #require(scrollViews(in: host).first)
        #expect(scrollView.documentVisibleRect.minY == 0)
        #expect(scrollView.documentVisibleRect.height < (scrollView.documentView?.frame.height ?? 0))
    }

    @Test func keysAnswerAsInATextFieldOfTheForm() async throws {
        let form = Form()
        form.notes = "NOTES"
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 440, height: 240), styleMask: [], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        let host = NSHostingView(rootView: FormView(form: form))
        host.frame = window.contentView!.bounds
        window.contentView = host
        defer {
            window.contentView = nil
            window.close()
        }
        host.layoutSubtreeIfNeeded()

        func textViews(in view: NSView) -> [NSTextView] {
            ((view as? NSTextView).map { [$0] } ?? []) + view.subviews.flatMap { textViews(in: $0) }
        }
        let area = try #require(textViews(in: host).first { $0.isEditable && !$0.isFieldEditor })
        func press(_ keyCode: UInt16, _ characters: String, _ modifiers: NSEvent.ModifierFlags = []) async throws {
            window.makeFirstResponder(area)
            area.setSelectedRange(NSRange(location: (area.string as NSString).length, length: 0))
            window.sendEvent(try #require(NSEvent.keyEvent(
                with: .keyDown, location: .zero, modifierFlags: modifiers, timestamp: 0, windowNumber: window.windowNumber, context: nil,
                characters: characters, charactersIgnoringModifiers: characters, isARepeat: false, keyCode: keyCode)))
            // The box reports what it holds and where the cursor is on the main queue.
            try await Task.sleep(nanoseconds: 20_000_000)
            host.layoutSubtreeIfNeeded()
        }

        try await press(PickyIMENSTextView.returnKeyCode, "\r")
        #expect(form.notes == "NOTES", "Return belongs to the form's default button")
        try await press(PickyIMENSTextView.returnKeyCode, "\r", .shift)
        #expect(form.notes == "NOTES")
        try await press(PickyIMENSTextView.returnKeyCode, "\r", .option)
        #expect(form.notes == "NOTES\n")

        try await press(PickyIMENSTextView.tabKeyCode, "\t")
        #expect(form.notes == "NOTES\n", "Tab moves on instead of being written")
        let fieldEditor = try #require(window.firstResponder as? NSTextView)
        #expect((fieldEditor.delegate as? NSTextField)?.stringValue == "NAME")
    }
}
