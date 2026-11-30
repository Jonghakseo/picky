//
//  PickyHubTextArea.swift
//  Picky
//
//  `PickyGrowingTextEditor` in the Hub's input chrome: the Hub's box for text that grows with what is written (an agenda, pasted
//  notes, a persona's description, a rule). Keys answer as in the Hub's text fields: Return presses the dialog's default button
//  or runs `onSubmit`, Option-Return starts a line, Tab and Shift-Tab move on.
//

import AppKit
import SwiftUI

struct PickyHubTextArea: View {
    @Binding var text: String
    var placeholder = ""
    /// The box is never shorter than the lower bound and scrolls past the upper one.
    let lines: ClosedRange<Int>
    let accessibilityLabel: String
    var isInvalid = false
    /// Whether the chrome keeps a vertical inset around the text. By default a box that starts at one line is centered in the
    /// control's height, as a one-line field is.
    var keepsVerticalInset: Bool? = nil
    /// Point size before the app's font scale.
    var fontSize: CGFloat = PickyHubTheme.Typography.bodySmall
    var fontWeight: NSFont.Weight = .regular
    var textColor: Color = PickyHubTheme.Colors.textPrimary
    var placeholderColor: Color = PickyHubTheme.Colors.textTertiary
    /// Set to true to give the box the cursor, at the end of its text. The box sets it back.
    var focusRequest: Binding<Bool>? = nil
    /// A request selects all of the text, as for a name about to be replaced.
    var selectsAllOnFocusRequest = false
    /// Return, as a text field's `onSubmit`. Without it Return goes to the dialog's default button.
    var onSubmit: (() -> Void)? = nil
    /// Escape, for a box that has something of its own to cancel (an inline form). A dialog closes on Escape by itself.
    var onCancel: (() -> Void)? = nil
    /// The cursor came or left.
    var onFocusChange: ((Bool) -> Void)? = nil

    @State private var isFocused = false

    var body: some View {
        PickyGrowingTextEditor(
            text: $text, placeholder: placeholder, lines: lines, fontSize: fontSize, fontWeight: fontWeight, textColor: textColor,
            placeholderColor: placeholderColor, accessibilityLabel: accessibilityLabel, isFocused: $isFocused,
            focusRequest: focusRequest, selectsAllOnFocusRequest: selectsAllOnFocusRequest, onSubmit: onSubmit, onCancel: onCancel)
            .pickyHubInputChrome(isFocused: isFocused, isInvalid: isInvalid, isMultiline: keepsVerticalInset ?? (lines.lowerBound > 1))
            .onChange(of: isFocused) { _, focused in onFocusChange?(focused) }
    }
}
