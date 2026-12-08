//
//  PickyHubVaultComponents.swift
//  Picky
//
//  The small pieces of the Vault (인증 정보) page and its dialogs: the segmented control, the labelled field, the plain text
//  and secret fields, the summary box, a use-log line, and the item list's row. Sizes and colors come from the proposal
//  (.agents/skills/picky-swift-ui-mockup/references/vault/VaultMockup.swift); the static faces drawn there are real controls here.
//

import SwiftUI

// MARK: - Segmented control

/// A track with the selected option raised: the tabs above the list and the "who may use it" choice.
struct PickyHubVaultSegmentedControl<Value: Hashable>: View {
    struct Option: Identifiable {
        let value: Value
        let title: String
        /// False draws the segment off and VoiceOver reads it as unavailable; it cannot be chosen.
        var isEnabled = true
        var id: String { title }
    }

    let options: [Option]
    @Binding var selection: Value
    let accessibilityLabel: String

    var body: some View {
        HStack(spacing: 2) { // design-token-exception: gap between segments inside the track, as in the Hub's other segmented controls
            ForEach(options) { option in
                segment(option)
            }
        }
        .padding(3) // design-token-exception: segmented-control track inset, sized so the selected segment sits 3pt inside the track radius
        .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control + 2, style: .continuous).fill(PickyHubTheme.Colors.navHighlight))
        .fixedSize()
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text(verbatim: accessibilityLabel))
    }

    private func segment(_ option: Option) -> some View {
        let isSelected = option.value == selection
        return Button { selection = option.value } label: {
            Text(verbatim: option.title)
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: isSelected ? .semibold : .medium)
                .monospacedDigit()
                .foregroundColor(isSelected ? PickyHubTheme.Colors.textPrimary : PickyHubTheme.Colors.textSecondary)
                .lineLimit(1)
                .padding(.horizontal, DS.Spacing.space3)
                .frame(height: 26) // design-token-exception: segment height inside the 32pt control track
                .background(
                    RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous)
                        .fill(isSelected ? PickyHubTheme.Colors.modal : Color.clear)
                        .shadow(color: isSelected ? PickyHubTheme.Shadow.subtleColor : .clear, radius: 3, y: 1) // design-token-exception: selected segment lift; the card shadow token is too large for a 26pt segment
                )
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!option.isEnabled)
        .opacity(option.isEnabled ? 1 : PickyHubTheme.Control.disabledOpacity)
        .accessibilityAddTraits(isSelected ? [.isSelected] : [])
    }
}

// MARK: - Fields

/// A label, the control, and an optional hint under it.
struct PickyHubVaultField<Content: View>: View {
    let title: String
    var hint: String?
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
            Text(verbatim: title)
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
            content
            if let hint {
                Text(verbatim: hint)
                    .pickyFont(size: PickyHubTheme.Typography.caption)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }
}

/// A one-line text field in the Hub's input chrome. `secure` hides what is typed; `monospaced` is for addresses and names of headers.
struct PickyHubVaultTextField: View {
    @Binding var text: String
    var placeholder = ""
    let accessibilityLabel: String
    var monospaced = false
    var isInvalid = false
    @FocusState private var isFocused: Bool

    var body: some View {
        TextField("", text: $text, prompt: Text(verbatim: placeholder))
            .textFieldStyle(.plain)
            .pickyFont(size: PickyHubTheme.Typography.bodySmall, design: monospaced ? .monospaced : .default)
            .foregroundColor(PickyHubTheme.Colors.textPrimary)
            .focused($isFocused)
            .accessibilityLabel(Text(verbatim: accessibilityLabel))
            .pickyHubInputChrome(isFocused: isFocused, isInvalid: isInvalid)
    }
}

/// The token field: hidden while typed, with an eye that shows it for a look at what was pasted.
struct PickyHubVaultSecretField: View {
    @Binding var text: String
    let placeholder: String
    let accessibilityLabel: String
    @State private var isRevealed = false
    @FocusState private var isFocused: Bool

    var body: some View {
        HStack(spacing: PickyHubTheme.Spacing.related) {
            Group {
                if isRevealed {
                    TextField("", text: $text, prompt: Text(verbatim: placeholder))
                } else {
                    SecureField("", text: $text, prompt: Text(verbatim: placeholder))
                }
            }
            .textFieldStyle(.plain)
            .pickyFont(size: PickyHubTheme.Typography.bodySmall, design: .monospaced)
            .foregroundColor(PickyHubTheme.Colors.textPrimary)
            .focused($isFocused)
            .accessibilityLabel(Text(verbatim: accessibilityLabel))
            Button { isRevealed.toggle() } label: {
                Image(systemName: isRevealed ? "eye.slash" : "eye")
                    .pickyFont(size: 11)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help(L10n.t(isRevealed ? "vault.field.token.hide" : "vault.field.token.show"))
            .accessibilityLabel(Text(verbatim: L10n.t(isRevealed ? "vault.field.token.hide" : "vault.field.token.show")))
        }
        .pickyHubInputChrome(isFocused: isFocused)
    }
}

/// A box of several lines: one entry per line (the hosts and the paths, monospaced), or a sentence or two of plain text (the note).
struct PickyHubVaultLinesField: View {
    @Binding var text: String
    let placeholder: String
    let accessibilityLabel: String
    var isInvalid = false
    var monospaced = true
    /// Lines of room before the box scrolls: a list of hosts is a few lines, a role's instructions are dozens.
    var minHeight: CGFloat = 56
    var maxHeight: CGFloat = 96
    /// Asks for `maxHeight` and takes less when offered less. The Hub's modal scrolls and offers no height, so there the box is
    /// `maxHeight` high and a dialog taller than the window scrolls. Only for a form with one such box: offered a height, several
    /// share it unevenly, and one ends up squeezed under its placeholder while another grows.
    var fillsSpareHeight = false
    /// Takes the cursor when the box appears: the user opened the form to write in this one.
    var focusesOnAppear = false
    @FocusState private var isFocused: Bool

    var body: some View {
        TextEditor(text: $text)
            .scrollContentBackground(.hidden)
            .pickyFont(size: PickyHubTheme.Typography.bodySmall, design: monospaced ? .monospaced : .default)
            .foregroundColor(PickyHubTheme.Colors.textPrimary)
            .focused($isFocused)
            .frame(minHeight: minHeight, idealHeight: fillsSpareHeight ? maxHeight : nil, maxHeight: maxHeight)
            .onAppear { if focusesOnAppear { isFocused = true } }
            .overlay(alignment: .topLeading) {
                if text.isEmpty {
                    Text(verbatim: placeholder)
                        .pickyFont(size: PickyHubTheme.Typography.bodySmall, design: monospaced ? .monospaced : .default)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        .padding(.leading, 5) // design-token-exception: TextEditor's own text inset, so the placeholder lines up with typed text
                        .allowsHitTesting(false)
                }
            }
            .accessibilityLabel(Text(verbatim: accessibilityLabel))
            .pickyHubInputChrome(isFocused: isFocused, isInvalid: isInvalid, isMultiline: true)
            // The chrome's frame has only a lower bound, so offered less height than the editor needs it takes the offer and the
            // editor spills out of it: in the Hub's modal the Vault edit form's first box came out one control high, with its
            // placeholder and text over the label above it, while the note box took the rest. Each box keeps its own height.
            .fixedSize(horizontal: false, vertical: !fillsSpareHeight)
    }
}

/// The note on when to use an item (docs/vault-implementation.md 16), which agents read at every turn. The Add dialog and the detail
/// dialog's edit form share it.
struct PickyHubVaultNoteField: View {
    @Binding var values: PickyVaultFormValues
    /// The first thing the user has to fix, so the box is outlined when it is the note.
    var issue: PickyVaultFormIssue?
    var focusesOnAppear = false

    var body: some View {
        PickyHubVaultField(title: L10n.t("vault.field.note"), hint: L10n.t("vault.field.note.hint")) {
            PickyHubVaultLinesField(
                text: $values.noteText,
                placeholder: L10n.t(values.kind == .login ? "vault.field.note.placeholder.login" : "vault.field.note.placeholder.token"),
                accessibilityLabel: L10n.t("vault.field.note"),
                isInvalid: issue == .noteTooLong || issue == .noteHoldsValue,
                monospaced: false,
                focusesOnAppear: focusesOnAppear
            )
        }
    }
}

// MARK: - Summary

struct PickyHubVaultSummaryBox<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) { content }
            .padding(14) // design-token-exception: summary box inset between the dialog's compact rows and card padding, as in the MCP dialogs
            .frame(maxWidth: .infinity, alignment: .leading)
            .pickyHubCard(radius: PickyHubTheme.Radius.control, fill: PickyHubTheme.Colors.surface)
    }
}

struct PickyHubVaultSummaryRow<Trailing: View>: View {
    let label: String
    let value: String
    var monospaced = true
    var valueColor = PickyHubTheme.Colors.textPrimary
    @ViewBuilder var trailing: Trailing

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) { // design-token-exception: label column gap, as in the MCP dialogs' summary rows
            Text(verbatim: label)
                .pickyFont(size: PickyHubTheme.Typography.caption)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .frame(width: 72, alignment: .leading) // design-token-exception: label column wide enough for the longest label in both languages
            Text(verbatim: value)
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, design: monospaced ? .monospaced : .default)
                .foregroundColor(valueColor)
                .fixedSize(horizontal: false, vertical: true)
                .pickyHubSelectableText()
            Spacer(minLength: 0)
            trailing
        }
        .accessibilityElement(children: .contain)
    }
}

extension PickyHubVaultSummaryRow where Trailing == EmptyView {
    init(label: String, value: String, monospaced: Bool = true, valueColor: Color = PickyHubTheme.Colors.textPrimary) {
        self.init(label: label, value: value, monospaced: monospaced, valueColor: valueColor) { EmptyView() }
    }
}

struct PickyHubVaultSectionTitle: View {
    let title: String

    var body: some View {
        Text(verbatim: title)
            .pickyFont(size: PickyHubTheme.Typography.body, weight: .semibold)
            .foregroundColor(PickyHubTheme.Colors.textPrimary)
            .accessibilityAddTraits(.isHeader)
    }
}

// MARK: - Small controls

/// "OTP" beside a login's name: the login has a one-time password registered.
struct PickyHubVaultOtpBadge: View {
    var body: some View {
        Text(verbatim: L10n.t("vault.otp.badge"))
            .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
            .foregroundColor(PickyHubTheme.Colors.badgeText)
            .padding(.horizontal, DS.Spacing.space2)
            .frame(height: 18) // design-token-exception: badge height, a line taller than its caption text, one point under the result badge
            .background(Capsule(style: .continuous).fill(PickyHubTheme.Colors.navHighlight))
            .fixedSize()
            .accessibilityLabel(Text(verbatim: L10n.t("vault.otp.badge.accessibility")))
    }
}

/// A glyph-only button for a row of the summary box: show, hide, copy.
struct PickyHubVaultIconButton: View {
    let systemImage: String
    let label: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: systemImage)
                .pickyFont(size: 11)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .frame(width: 22, height: PickyHubTheme.Control.minimumHeight) // design-token-exception: hit target as wide as the glyph plus a margin
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help(label)
        .accessibilityLabel(Text(verbatim: label))
    }
}

// MARK: - Use log

/// A small tinted label beside a use: what came of it.
struct PickyHubVaultResultBadge: View {
    let text: String
    let tone: PickyVaultUseRowPresentation.Tone

    private var color: Color {
        switch tone {
        case .success: PickyHubTheme.Colors.success
        case .neutral: PickyHubTheme.Colors.badgeText
        case .warning: PickyHubTheme.Colors.warning
        }
    }

    var body: some View {
        Text(verbatim: text)
            .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
            .foregroundColor(color)
            .lineLimit(1)
            .padding(.horizontal, DS.Spacing.space2)
            .frame(height: 20) // design-token-exception: badge height, a line taller than its caption text
            .background(Capsule(style: .continuous).fill(color.opacity(0.12)))
            .fixedSize()
    }
}

struct PickyHubVaultUseRow: View {
    let row: PickyVaultUseRowPresentation

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) { // design-token-exception: time column gap, as in the proposal's log rows
            Text(verbatim: PickyVaultUsePresentation.timeText(row.at))
                .pickyFont(size: PickyHubTheme.Typography.caption)
                .monospacedDigit()
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .lineLimit(1)
                .frame(width: 96, alignment: .leading) // design-token-exception: time column wide enough for "yesterday 6:11 PM"
            VStack(alignment: .leading, spacing: 2) { // design-token-exception: line gap between who and what, as in the proposal's log rows
                Text(verbatim: row.who)
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .lineLimit(1)
                Text(verbatim: row.what)
                    .pickyFont(size: PickyHubTheme.Typography.caption)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .pickyHubSelectableText()
            }
            Spacer(minLength: 8)
            PickyHubVaultResultBadge(text: row.result, tone: row.tone)
        }
        .accessibilityElement(children: .combine)
    }
}

// MARK: - List row

struct PickyHubVaultRow: View {
    let item: PickyVaultItem
    let showsDivider: Bool
    let onOpen: () -> Void
    let onToggle: (Bool) -> Void
    let onSubject: (PickyVaultSubjectChoice) -> Void
    let onApproval: (PickyVaultApprovalChoice) -> Void
    /// This Mac holds no value for the item, so no agent can use it until one is added.
    var isMissingValue = false
    /// The login has an OTP on the Host's list, but this Mac holds no key for it.
    var isMissingOtp = false
    /// The row sits inside an opened group: its content starts a step in, under the group's own row.
    var isInGroup = false
    @Environment(\.pickyAppFontScale) private var fontScale
    @Environment(\.pickyHubContentWidth) private var contentWidth

    /// The two menus sit beside the name while the page is wide enough to leave the name room to read; in a narrow window or at a
    /// large font size they move under it, so the name is never cut down to a few letters.
    private var isCompact: Bool { contentWidth < 340 + 350 * fontScale } // design-token-exception: the name column's room plus the two menus' widths at the default font size

    var body: some View {
        Group {
            if isCompact {
                VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                    HStack(alignment: .center, spacing: 12) { // design-token-exception: icon-to-text gap of the proposal's row
                        titleButton
                        enabledToggle
                        chevronButton
                    }
                    if item.enabled {
                        HStack(spacing: PickyHubTheme.Spacing.related) {
                            subjectMenu
                            approvalMenu
                        }
                        .padding(.leading, 42) // design-token-exception: lines the menus up with the name, past the 30pt icon and its 12pt gap
                    }
                }
            } else {
                HStack(alignment: .center, spacing: 12) { // design-token-exception: icon-to-text gap of the proposal's row
                    titleButton
                    if item.enabled {
                        subjectMenu.frame(width: 138 * fontScale) // design-token-exception: fits "Main agent only" in both languages at the default font size
                        approvalMenu.frame(width: 210 * fontScale) // design-token-exception: fits the longest approval choice in both languages at the default font size
                    }
                    enabledToggle
                    chevronButton
                }
            }
        }
        .padding(.leading, isInGroup ? PickyHubVaultRow.groupIndent : 0)
        .padding(.horizontal, PickyHubTheme.Spacing.rowHorizontal)
        .padding(.vertical, PickyHubTheme.Spacing.rowVertical)
        .background(isInGroup ? PickyHubTheme.Colors.surface.opacity(0.5) : Color.clear)
        .overlay(alignment: .bottom) { if showsDivider { PickyHubSettingsRowDivider() } }
        #if DEBUG
        .background {
            if PickyVaultRowDiagnostics.isEnabled {
                PickyVaultRowDiagnostics.Marker(itemID: item.id).allowsHitTesting(false)
            }
        }
        #endif
    }

    /// How far an opened group's rows start in, so they read as the group's own.
    private static let groupIndent: CGFloat = 20 // design-token-exception: a step under the group row's icon, less than the icon tile and its gap

    private var titleButton: some View {
        Button(action: onOpen) {
            HStack(alignment: .center, spacing: 12) { // design-token-exception: icon-to-text gap of the proposal's row
                Image(systemName: item.kind == .login ? "person.badge.key" : "key.horizontal")
                    .pickyFont(size: 13, weight: .medium)
                    .foregroundColor(item.enabled ? PickyHubTheme.Colors.textSecondary : PickyHubTheme.Colors.textTertiary)
                    .frame(width: 30, height: 30) // design-token-exception: kind icon tile of the proposal's row
                    .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous).fill(PickyHubTheme.Colors.navHighlight))
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 3) { // design-token-exception: name-to-subtitle gap of the proposal's row
                    HStack(spacing: 6) { // design-token-exception: glyph-to-name gap, tighter than the icon tile's gap
                        Text(verbatim: item.name)
                            .pickyFont(size: PickyHubTheme.Typography.body, weight: .medium)
                            .foregroundColor(item.enabled ? PickyHubTheme.Colors.textPrimary : PickyHubTheme.Colors.textSecondary)
                            .lineLimit(1)
                        if item.otp != nil { PickyHubVaultOtpBadge() }
                        if let missingNote = PickyVaultListPresentation.missingNote(valueMissing: isMissingValue, otpMissing: isMissingOtp) {
                            Image(systemName: "exclamationmark.triangle.fill")
                                .pickyFont(size: 11)
                                .foregroundColor(PickyHubTheme.Colors.warning)
                                .help(missingNote)
                                .accessibilityLabel(Text(verbatim: missingNote))
                        }
                    }
                    Text(verbatim: PickyVaultListPresentation.subtitle(item))
                        .pickyFont(size: PickyHubTheme.Typography.caption)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        .lineLimit(1)
                        .truncationMode(.tail)
                }
                Spacer(minLength: 8)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(verbatim: item.name))
        .accessibilityHint(Text(verbatim: L10n.t("vault.row.open")))
    }

    private var subjectMenu: some View {
        PickyHubMenuPicker(
            title: L10n.t("vault.subject.label"),
            selection: Binding(get: { PickyVaultSubjectChoice(subject: item.subject) }, set: onSubject),
            options: PickyVaultSubjectChoice.menuOptions
        )
    }

    private var approvalMenu: some View {
        PickyHubMenuPicker(
            title: L10n.t("vault.approval.label"),
            selection: Binding(get: { PickyVaultApprovalChoice(item: item) }, set: onApproval),
            options: PickyVaultApprovalChoice.menuOptions(for: item)
        )
    }

    private var enabledToggle: some View {
        Toggle(L10n.t("vault.row.enabled"), isOn: Binding(get: { item.enabled }, set: onToggle))
            .labelsHidden()
            .toggleStyle(.pickySwitch(.hub))
            .controlSize(.small)
            .help(L10n.t(item.enabled ? "vault.row.enabled.help.on" : "vault.row.enabled.help.off"))
    }

    private var chevronButton: some View {
        Button(action: onOpen) {
            Image(systemName: "chevron.right")
                .pickyFont(size: 10, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .frame(width: 16, height: PickyHubTheme.Control.minimumHeight) // design-token-exception: chevron hit target as wide as the glyph plus a margin
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help(L10n.t("vault.row.open"))
        .accessibilityLabel(Text(verbatim: L10n.t("vault.row.open")))
    }
}
