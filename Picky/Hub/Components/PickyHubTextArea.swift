//
//  PickyHubTextArea.swift
//  Picky
//
//  A box in the Hub's input chrome for text that can run long: pasted notes, a persona's description. It grows with its text
//  between `lines` and scrolls past them. Keys answer as in the Hub's text fields: Return presses the dialog's default button,
//  Option-Return starts a line, Tab and Shift-Tab move on.
//
//  It is a text view because `TextField(axis: .vertical)` typesets its whole string every time SwiftUI asks its size, which is
//  several times for one change anywhere in the dialog. A text view lays out only the paragraph that changed and answers its
//  size from that layout. Keep text the user may paste out of a vertical text field.
//

import AppKit
import SwiftUI

struct PickyHubTextArea: View {
    @Binding var text: String
    var placeholder = ""
    /// The box is never shorter than the lower bound and scrolls past the upper one.
    let lines: ClosedRange<Int>
    let accessibilityLabel: String
    /// Set to true to give the box the cursor, at the end of its text. The box sets it back.
    var focusRequest: Binding<Bool>? = nil
    /// Escape, for a box that has something of its own to cancel (an inline form). A dialog closes on Escape by itself.
    var onCancel: (() -> Void)? = nil

    @State private var isFocused = false
    /// Read only to make SwiftUI ask the editor's size again after its text wrapped differently at a new width.
    @State private var measuredHeight: CGFloat = 0
    @State private var selection: NSRange?
    @Environment(\.pickyAppFontScale) private var fontScale
    @Environment(\.isEnabled) private var isEnabled

    private static let lineMeasure = NSLayoutManager()

    var body: some View {
        let font = NSFont.systemFont(ofSize: PickyHubTheme.Typography.bodySmall * fontScale)
        let lineHeight = Self.lineMeasure.defaultLineHeight(for: font)
        let _ = measuredHeight
        PickyIMETextView(
            text: $text,
            isFocused: $isFocused,
            isEditable: isEnabled,
            font: font,
            textColor: NSColor(PickyHubTheme.Colors.textPrimary),
            insertionPointColor: .textInsertionPointColor,
            textContainerInsetHeight: 0,
            selectionOverride: $selection,
            onMeasuredContentHeight: { measuredHeight = $0 },
            fittingHeight: (lineHeight * CGFloat(lines.lowerBound))...(lineHeight * CGFloat(lines.upperBound)),
            routesMarkedTextReturnToReturnHandler: true,
            formFieldKeys: true,
            onEscape: {
                guard let onCancel else { return false }
                onCancel()
                return true
            }
        )
        .overlay(alignment: .topLeading) {
            if text.isEmpty, !placeholder.isEmpty {
                Text(verbatim: placeholder)
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .lineLimit(lines.upperBound)
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
            }
        }
        .accessibilityLabel(Text(verbatim: accessibilityLabel))
        .pickyHubInputChrome(isFocused: isFocused, isMultiline: true)
        .onChange(of: focusRequest?.wrappedValue == true, initial: true) { _, requested in
            guard requested else { return }
            focusRequest?.wrappedValue = false
            // The text view has no window during the update that puts it on screen, so it takes the cursor on the next one.
            Task { @MainActor in
                await Task.yield()
                selection = NSRange(location: text.utf16.count, length: 0)
                isFocused = true
            }
        }
    }
}
