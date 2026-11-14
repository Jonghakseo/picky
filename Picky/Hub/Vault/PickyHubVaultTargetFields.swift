//
//  PickyHubVaultTargetFields.swift
//  Picky
//
//  The fields that say where a token may go and how it is attached: the hosts, the header, and the optional limits on methods and
//  paths. The Add dialog and the detail dialog's edit form share them, so a token is described the same way when it is created and
//  when it is changed.
//

import SwiftUI

struct PickyHubVaultTargetFields: View {
    @Binding var values: PickyVaultFormValues
    /// The first thing the user has to fix, so the field it concerns is outlined.
    var issue: PickyVaultFormIssue?
    @State private var showsLimits: Bool

    init(values: Binding<PickyVaultFormValues>, issue: PickyVaultFormIssue? = nil) {
        _values = values
        self.issue = issue
        // An item that already has limits opens with them showing.
        _showsLimits = State(initialValue: !values.wrappedValue.methods.isEmpty || !values.wrappedValue.pathsText.isEmpty)
    }

    private var hostsInvalid: Bool {
        switch issue {
        case .hostsMissing, .hostsTooMany, .hostInvalid: true
        default: false
        }
    }

    private var headerInvalid: Bool { issue == .headerInvalid || issue == .prefixInvalid }

    private var pathsInvalid: Bool {
        if case .pathInvalid = issue { return true }
        return false
    }

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            PickyHubVaultField(title: L10n.t("vault.field.hosts.optional"), hint: L10n.t("vault.field.hosts.hint")) {
                PickyHubVaultLinesField(
                    text: $values.hostsText,
                    placeholder: "api.example.com",
                    accessibilityLabel: L10n.t("vault.field.hosts.optional"),
                    isInvalid: hostsInvalid
                )
            }
            PickyHubVaultField(title: L10n.t("vault.field.attach")) {
                VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                    HStack(spacing: PickyHubTheme.Spacing.related) {
                        PickyHubMenuPicker(
                            title: L10n.t("vault.field.attach"),
                            selection: $values.headerPreset,
                            options: PickyVaultHeaderPreset.allCases.map { PickyNativeMenuOption(value: $0, title: $0.title) }
                        )
                        .fixedSize()
                        Spacer(minLength: 0)
                    }
                    if values.headerPreset == .custom {
                        HStack(alignment: .top, spacing: PickyHubTheme.Spacing.field) {
                            PickyHubVaultField(title: L10n.t("vault.field.attach.header")) {
                                PickyHubVaultTextField(text: $values.customHeader, placeholder: "X-API-Key", accessibilityLabel: L10n.t("vault.field.attach.header"), monospaced: true, isInvalid: issue == .headerInvalid)
                            }
                            PickyHubVaultField(title: L10n.t("vault.field.attach.prefix"), hint: L10n.t("vault.field.attach.prefix.hint")) {
                                PickyHubVaultTextField(text: $values.customPrefix, placeholder: "Bearer ", accessibilityLabel: L10n.t("vault.field.attach.prefix"), monospaced: true, isInvalid: issue == .prefixInvalid)
                            }
                        }
                    }
                }
            }
            limits
        }
        .onChange(of: issue) { _, newIssue in
            // An outlined path field has to be on screen.
            if case .pathInvalid? = newIssue { showsLimits = true }
        }
    }

    // MARK: Limits

    @ViewBuilder
    private var limits: some View {
        PickyHubTextLink(title: showsLimits ? "vault.field.limits.hide" : "vault.field.limits.show") { showsLimits.toggle() }
            .padding(.leading, -DS.Spacing.space1) // the link's own inset, so its text lines up with the fields
        if showsLimits {
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
                PickyHubVaultField(title: L10n.t("vault.field.methods"), hint: L10n.t("vault.field.methods.hint")) {
                    HStack(spacing: PickyHubTheme.Spacing.related) {
                        ForEach(PickyVaultFormPolicy.allMethods, id: \.self) { method in
                            PickyHubVaultMethodChip(method: method, isOn: values.methods.contains(method)) {
                                if values.methods.contains(method) { values.methods.remove(method) } else { values.methods.insert(method) }
                            }
                        }
                        Spacer(minLength: 0)
                    }
                }
                PickyHubVaultField(title: L10n.t("vault.field.paths"), hint: L10n.t("vault.field.paths.hint")) {
                    PickyHubVaultLinesField(text: $values.pathsText, placeholder: "/api/0/", accessibilityLabel: L10n.t("vault.field.paths"), isInvalid: pathsInvalid)
                }
            }
        }
    }
}

/// One method of the limit row: on means the token may be used for that method.
private struct PickyHubVaultMethodChip: View {
    let method: String
    let isOn: Bool
    let action: () -> Void
    @State private var isHovering = false

    var body: some View {
        Button(action: action) {
            Text(verbatim: method)
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium, design: .monospaced)
                .foregroundColor(isOn ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.textSecondary)
                .padding(.horizontal, PickyHubTheme.Control.horizontalInset)
                .frame(minHeight: PickyHubTheme.Control.minimumHeight)
                .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous)
                    .fill(isOn ? PickyHubTheme.Colors.actionTint : (isHovering ? PickyHubTheme.Colors.navHighlight : PickyHubTheme.Colors.canvas)))
                .overlay(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous)
                    .stroke(isOn ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.border, lineWidth: 1))
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { isHovering = $0 }
        .accessibilityAddTraits(isOn ? [.isSelected] : [])
    }
}

/// The fields that say which sites a web login belongs to and who it is: the sites and the username. The Add dialog and the detail
/// dialog's edit form share them, as they do `PickyHubVaultTargetFields` for a token.
struct PickyHubVaultLoginFields: View {
    @Binding var values: PickyVaultFormValues
    /// The first thing the user has to fix, so the field it concerns is outlined.
    var issue: PickyVaultFormIssue?

    private var sitesInvalid: Bool {
        switch issue {
        case .hostsMissing, .hostsTooMany, .hostInvalid, .hostNeedsDot: true
        default: false
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            PickyHubVaultField(title: L10n.t("vault.field.sites"), hint: L10n.t("vault.field.sites.hint")) {
                PickyHubVaultLinesField(
                    text: $values.hostsText,
                    placeholder: "github.com",
                    accessibilityLabel: L10n.t("vault.field.sites"),
                    isInvalid: sitesInvalid
                )
            }
            PickyHubVaultField(title: L10n.t("vault.field.username")) {
                PickyHubVaultTextField(
                    text: $values.username,
                    placeholder: "me@example.com",
                    accessibilityLabel: L10n.t("vault.field.username"),
                    isInvalid: issue == .usernameTooLong
                )
            }
        }
    }
}
