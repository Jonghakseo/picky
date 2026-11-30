//
//  PickySettingsFieldChrome.swift
//  Picky
//
//  Text field frame for the settings views shared by the Hub and the
//  standalone Companion panel. Inside the Hub every settings field uses the
//  shared Hub input frame, so path, key, and name fields on one page look
//  alike. The standalone panel keeps its compact HUD field; Hub styling never
//  changes a shared view's global default (docs/hub-component-rules.md).
//

import SwiftUI

struct PickySettingsFieldChrome: ViewModifier {
    let usesHubChrome: Bool
    var isInvalid = false
    var isMultiline = false
    @FocusState private var isFocused: Bool

    func body(content: Content) -> some View {
        if usesHubChrome {
            content
                .focused($isFocused)
                .pickyHubInputChrome(isFocused: isFocused, isInvalid: isInvalid, isMultiline: isMultiline)
        } else {
            content
                .padding(.horizontal, 9) // design-token-exception: the standalone Companion panel keeps its compact HUD field inset
                .padding(.vertical, DS.Spacing.space2)
                .background(
                    RoundedRectangle(cornerRadius: DS.CornerRadius.medium, style: .continuous)
                        .stroke(
                            isInvalid ? DS.Colors.destructiveText : DS.Colors.borderSubtle.opacity(0.6),
                            lineWidth: isInvalid ? 1 : 0.5
                        )
                )
        }
    }
}

extension View {
    func pickySettingsFieldChrome(usesHubChrome: Bool, isInvalid: Bool = false, isMultiline: Bool = false) -> some View {
        modifier(PickySettingsFieldChrome(usesHubChrome: usesHubChrome, isInvalid: isInvalid, isMultiline: isMultiline))
    }
}

/// A settings box that grows with its text (a list of words), in the frame its page uses.
struct PickySettingsTextArea: View {
    @Binding var text: String
    let placeholder: String
    let lines: ClosedRange<Int>
    let accessibilityLabel: String
    let usesHubChrome: Bool
    var onSubmit: (() -> Void)? = nil
    @State private var isFocused = false

    /// The supporting role's size before the app's font scale.
    private static let fontSize: CGFloat = 12

    var body: some View {
        if usesHubChrome {
            PickyHubTextArea(
                text: $text, placeholder: placeholder, lines: lines, accessibilityLabel: accessibilityLabel, keepsVerticalInset: true,
                fontSize: Self.fontSize, fontWeight: .medium, textColor: PickyHubTheme.Colors.textSecondary, onSubmit: onSubmit)
        } else {
            PickyGrowingTextEditor(
                text: $text, placeholder: placeholder, lines: lines, fontSize: Self.fontSize, fontWeight: .medium,
                textColor: PickyHubTheme.Colors.textSecondary, placeholderColor: PickyHubTheme.Colors.textTertiary,
                accessibilityLabel: accessibilityLabel, isFocused: $isFocused, onSubmit: onSubmit)
                .pickySettingsFieldChrome(usesHubChrome: false, isMultiline: true)
        }
    }
}
