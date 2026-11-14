//
//  PickyHubVaultAddDialog.swift
//  Picky
//
//  Adds a web login or an API token to Vault: its name, the value (a password, or the token), where it may go (the sites of a login,
//  or where a token goes and how it is attached), who may use it and how, and a note on when to use it. The value goes to the Keychain first and the Host is
//  told after (PickyVaultStore.createItem); if the Host does not take the item the value is deleted again, so a failed add leaves
//  nothing behind. A login's OTP is added from its detail afterwards.
//

import SwiftUI

struct PickyHubVaultAddDialog: View {
    @ObservedObject var store: PickyVaultStore
    let onClose: () -> Void
    @State private var values: PickyVaultFormValues
    /// What to fix, set when "Add" is pressed on a form that does not pass; cleared as soon as the user edits.
    @State private var issue: PickyVaultFormIssue?
    /// Why the Host or the Keychain did not take the item.
    @State private var failure: String?
    @State private var isAdding = false
    /// The Host answered `vaultNameTaken`: the name field is outlined until the user changes something.
    @State private var nameTaken = false

    /// `startsAs`: the kind the dialog opens on. A web login is the usual one.
    init(store: PickyVaultStore, startsAs kind: PickyVaultKind = .login, onClose: @escaping () -> Void) {
        self.store = store
        self.onClose = onClose
        var form = PickyVaultFormValues()
        form.kind = kind
        _values = State(initialValue: form)
    }

    private var isLogin: Bool { values.kind == .login }

    private var canSubmit: Bool {
        let hasValue = isLogin
            ? !values.password.isEmpty
            : !values.token.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        // A login belongs to a site. A token may be kept without a destination.
        let hasPlace = !isLogin || !values.hostsText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        return !values.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && hasValue && hasPlace
    }

    private var nameInvalid: Bool { issue == .nameMissing || issue == .nameTooLong || nameTaken }

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            PickyHubModalHeader(title: L10n.t("vault.add.title"), onClose: onClose)
            HStack {
                PickyHubVaultSegmentedControl(
                    options: [
                        .init(value: PickyVaultKind.login, title: L10n.t("vault.kind.login")),
                        .init(value: PickyVaultKind.token, title: L10n.t("vault.kind.token")),
                    ],
                    selection: $values.kind,
                    accessibilityLabel: L10n.t("vault.kind.label")
                )
                Spacer(minLength: 0)
            }
            PickyHubVaultField(title: L10n.t("vault.field.name")) {
                PickyHubVaultTextField(text: $values.name, placeholder: isLogin ? "GitHub" : "Linear API", accessibilityLabel: L10n.t("vault.field.name"), isInvalid: nameInvalid)
            }
            if isLogin {
                PickyHubVaultLoginFields(values: $values, issue: issue)
                PickyHubVaultField(title: L10n.t("vault.field.password")) {
                    PickyHubVaultSecretField(text: $values.password, placeholder: L10n.t("vault.field.password.placeholder"), accessibilityLabel: L10n.t("vault.field.password"))
                }
            } else {
                PickyHubVaultField(title: L10n.t("vault.field.token")) {
                    PickyHubVaultSecretField(text: $values.token, placeholder: L10n.t("vault.field.token.placeholder"), accessibilityLabel: L10n.t("vault.field.token"))
                }
                PickyHubVaultTargetFields(values: $values, issue: issue)
            }
            PickyHubSettingsRowDivider()
            agentUse
            if let message = issue?.message ?? failure {
                PickyHubInlineStatus(tone: .error, message: message)
            }
            HStack(spacing: PickyHubTheme.Spacing.related) {
                Spacer(minLength: 0)
                PickyHubButton(title: "common.cancel", role: .secondary, isEnabled: !isAdding, action: onClose)
                PickyHubButton(title: "vault.add.confirm", role: .primary, isBusy: isAdding, isEnabled: canSubmit, action: submit)
            }
        }
        .padding(PickyHubTheme.Spacing.cardInset)
        .onChange(of: values) { _, _ in
            issue = nil
            failure = nil
            nameTaken = false
        }
    }

    /// Who may use the token and how, with the switch for the whole item. The detail dialog changes them later.
    private var agentUse: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
            HStack(alignment: .top, spacing: PickyHubTheme.Spacing.field) {
                VStack(alignment: .leading, spacing: 2) { // design-token-exception: title-to-hint gap of the proposal's row
                    Text(verbatim: L10n.t("vault.agentUse.title"))
                        .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
                        .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    Text(verbatim: L10n.t("vault.add.agentUse.hint"))
                        .pickyFont(size: PickyHubTheme.Typography.caption)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
                Toggle(L10n.t("vault.agentUse.title"), isOn: $values.enabled)
                    .labelsHidden()
                    .toggleStyle(.pickySwitch(.hub))
                    .controlSize(.small)
            }
            HStack(spacing: PickyHubTheme.Spacing.related) {
                PickyHubMenuPicker(title: L10n.t("vault.subject.label"), selection: $values.subject, options: PickyVaultSubjectChoice.menuOptions)
                    .fixedSize()
                PickyHubMenuPicker(
                    title: L10n.t("vault.approval.label"),
                    selection: $values.approval,
                    options: PickyVaultApprovalChoice.menuOptions(for: nil)
                )
                .fixedSize()
                Spacer(minLength: 0)
            }
            PickyHubVaultNoteField(values: $values, issue: issue)
        }
    }

    private func submit() {
        switch values.newItem() {
        case .failure(let found):
            issue = found
        case .success(let item):
            issue = nil
            failure = nil
            isAdding = true
            let value = isLogin ? values.password : values.token
            Task { @MainActor in
                defer { isAdding = false }
                do {
                    try await store.createItem(item, value: value)
                    onClose()
                } catch {
                    failure = PickyVaultErrorText.message(for: error)
                    if case PickyVaultStoreError.refused(let code, _) = error, code == PickyVaultErrorCode.nameTaken { nameTaken = true }
                }
            }
        }
    }
}
