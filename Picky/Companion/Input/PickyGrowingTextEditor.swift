//
//  PickyGrowingTextEditor.swift
//  Picky
//
//  A box the user writes in that grows with its text between `lines` and scrolls past them, without a frame of its own: what
//  `TextField(axis: .vertical)` was used for. Keys answer as in a text field: Return submits, Option-Return starts a line, Tab
//  and Shift-Tab move on.
//
//  It is a text view because a text field typesets its whole string every time SwiftUI asks its size, which is several times
//  for each key. A text view lays out only the paragraph that changed and answers its size from that layout, so a long pasted
//  text costs what a short one does (the 2026-11 long pasted text case in docs/perf-profiling.md). The architecture guard
//  keeps vertical text fields out of `Picky/`.
//

import AppKit
import SwiftUI

struct PickyGrowingTextEditor: View {
    @Binding var text: String
    var placeholder = ""
    /// The box is never shorter than the lower bound and scrolls past the upper one.
    let lines: ClosedRange<Int>
    /// Point size before the app's font scale.
    let fontSize: CGFloat
    var fontWeight: NSFont.Weight = .regular
    let textColor: Color
    let placeholderColor: Color
    let accessibilityLabel: String
    /// Whether the box has the cursor. The box writes it, for a focus ring or to save when the cursor leaves.
    @Binding var isFocused: Bool
    /// Set to true to give the box the cursor. The box sets it back.
    var focusRequest: Binding<Bool>? = nil
    /// A request selects all of the text, as for a name about to be replaced; otherwise the cursor goes to its end.
    var selectsAllOnFocusRequest = false
    /// Return, as a text field's `onSubmit`. Without it Return goes to the form's default button.
    var onSubmit: (() -> Void)? = nil
    /// Escape, for a box that has something of its own to cancel. Without it Escape goes on to what encloses the box.
    var onCancel: (() -> Void)? = nil
    /// For paragraphs: Return starts a line and Command-Return calls `onSubmit`, as in the review window's comment
    /// editor. While an input method composes, Return commits and starts the line, and Command-Return only commits.
    var returnStartsLine = false

    /// Read only to make SwiftUI ask the editor's size again after its text wrapped differently at a new width.
    @State private var measuredHeight: CGFloat = 0
    @State private var selection: NSRange?
    @Environment(\.pickyAppFontScale) private var fontScale
    @Environment(\.isEnabled) private var isEnabled

    private static let lineMeasure = NSLayoutManager()

    var body: some View {
        let font = NSFont.systemFont(ofSize: fontSize * fontScale, weight: fontWeight)
        let lineHeight = Self.lineMeasure.defaultLineHeight(for: font)
        let _ = measuredHeight
        PickyIMETextView(
            text: $text,
            isFocused: $isFocused,
            isEditable: isEnabled,
            font: font,
            textColor: NSColor(textColor),
            insertionPointColor: .textInsertionPointColor,
            textContainerInsetHeight: 0,
            selectionOverride: $selection,
            onMeasuredContentHeight: { measuredHeight = $0 },
            fittingHeight: (lineHeight * CGFloat(lines.lowerBound))...(lineHeight * CGFloat(lines.upperBound)),
            routesMarkedTextReturnToReturnHandler: true,
            formFieldKeys: PickyFormFieldKeys(onSubmit: onSubmit, allowsNewLine: lines.upperBound > 1, returnStartsLine: returnStartsLine),
            onEscape: {
                guard let onCancel else { return false }
                onCancel()
                return true
            }
        )
        .overlay(alignment: .topLeading) {
            if text.isEmpty, !placeholder.isEmpty {
                Text(verbatim: placeholder)
                    .pickyFont(size: fontSize, weight: Font.Weight(fontWeight))
                    .foregroundColor(placeholderColor)
                    .lineLimit(lines.upperBound)
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
            }
        }
        .accessibilityLabel(Text(verbatim: accessibilityLabel))
        .onChange(of: focusRequest?.wrappedValue == true, initial: true) { _, requested in
            guard requested else { return }
            focusRequest?.wrappedValue = false
            // The text view has no window during the update that puts it on screen, so it takes the cursor on the next one.
            Task { @MainActor in
                await Task.yield()
                let length = text.utf16.count
                selection = selectsAllOnFocusRequest ? NSRange(location: 0, length: length) : NSRange(location: length, length: 0)
                isFocused = true
            }
        }
    }
}

private extension Font.Weight {
    init(_ weight: NSFont.Weight) {
        switch weight {
        case .ultraLight: self = .ultraLight
        case .thin: self = .thin
        case .light: self = .light
        case .medium: self = .medium
        case .semibold: self = .semibold
        case .bold: self = .bold
        case .heavy: self = .heavy
        case .black: self = .black
        default: self = .regular
        }
    }
}
