//
//  PickyHubTextAreaTests.swift
//  PickyTests
//
//  The box that grows with its text: it has the height of its text within its bounds, and its keys answer as a text field's do.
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

    /// The form in a window that is never ordered in, and a way to press a key in its notes box.
    private func mounted(_ view: some View) throws -> (window: NSWindow, host: NSView, area: NSTextView) {
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 440, height: 240), styleMask: [], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        let host = NSHostingView(rootView: view)
        host.frame = window.contentView!.bounds
        window.contentView = host
        host.layoutSubtreeIfNeeded()
        func textViews(in view: NSView) -> [NSTextView] {
            ((view as? NSTextView).map { [$0] } ?? []) + view.subviews.flatMap { textViews(in: $0) }
        }
        return (window, host, try #require(textViews(in: host).first { $0.isEditable && !$0.isFieldEditor }))
    }

    private func press(
        _ keyCode: UInt16, _ characters: String, _ modifiers: NSEvent.ModifierFlags = [], in form: (window: NSWindow, host: NSView, area: NSTextView)
    ) async throws {
        form.window.makeFirstResponder(form.area)
        form.area.setSelectedRange(NSRange(location: (form.area.string as NSString).length, length: 0))
        form.window.sendEvent(try #require(NSEvent.keyEvent(
            with: .keyDown, location: .zero, modifierFlags: modifiers, timestamp: 0, windowNumber: form.window.windowNumber, context: nil,
            characters: characters, charactersIgnoringModifiers: characters, isARepeat: false, keyCode: keyCode)))
        // The box reports what it holds and where the cursor is on the main queue.
        try await Task.sleep(nanoseconds: 20_000_000)
        form.host.layoutSubtreeIfNeeded()
    }

    @Test func keysAnswerAsInATextFieldOfTheForm() async throws {
        let form = Form()
        form.notes = "NOTES"
        let mounted = try mounted(FormView(form: form))
        defer {
            mounted.window.contentView = nil
            mounted.window.close()
        }

        try await press(PickyIMENSTextView.returnKeyCode, "\r", in: mounted)
        #expect(form.notes == "NOTES", "Return belongs to the form's default button")
        try await press(PickyIMENSTextView.returnKeyCode, "\r", .shift, in: mounted)
        #expect(form.notes == "NOTES")
        try await press(PickyIMENSTextView.returnKeyCode, "\r", .option, in: mounted)
        #expect(form.notes == "NOTES\n")

        try await press(PickyIMENSTextView.tabKeyCode, "\t", in: mounted)
        #expect(form.notes == "NOTES\n", "Tab moves on instead of being written")
        let fieldEditor = try #require(mounted.window.firstResponder as? NSTextView)
        #expect((fieldEditor.delegate as? NSTextField)?.stringValue == "NAME")
    }

    @Test func returnRunsTheBoxsOwnSubmitWhenItHasOne() async throws {
        let form = Form()
        form.notes = "NOTES"
        var submits = 0
        let mounted = try mounted(
            PickyHubTextArea(text: Binding(get: { form.notes }, set: { form.notes = $0 }), lines: 2...6, accessibilityLabel: "Notes", onSubmit: { submits += 1 })
                .frame(width: 400))
        defer {
            mounted.window.contentView = nil
            mounted.window.close()
        }

        try await press(PickyIMENSTextView.returnKeyCode, "\r", in: mounted)
        #expect(submits == 1)
        try await press(PickyIMENSTextView.returnKeyCode, "\r", .shift, in: mounted)
        #expect(submits == 2)
        try await press(PickyIMENSTextView.returnKeyCode, "\r", .option, in: mounted)
        #expect(submits == 2)
        #expect(form.notes == "NOTES\n")
    }

    @Test func boxOfOneLineStartsNoLine() async throws {
        let form = Form()
        form.notes = "NAME"
        let mounted = try mounted(
            PickyHubTextArea(text: Binding(get: { form.notes }, set: { form.notes = $0 }), lines: 1...1, accessibilityLabel: "Name").frame(width: 400))
        defer {
            mounted.window.contentView = nil
            mounted.window.close()
        }

        try await press(PickyIMENSTextView.returnKeyCode, "\r", .option, in: mounted)
        #expect(form.notes == "NAME")
    }
}
