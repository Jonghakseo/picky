//
//  PickyHubVaultAddDialog.swift
//  Picky
//
//  Adds an API token to Vault: its name, the value, where it may go and how it is attached, and who may use it and how. The
//  value goes to the Keychain first and the Host is told after (PickyVaultStore.createItem); if the Host does not take the item
//  the value is deleted again, so a failed add leaves nothing behind.
//

import SwiftUI

struct PickyHubVaultAddDialog: View {
    @ObservedObject var store: PickyVaultStore
    let onClose: () -> Void
    @State private var values = PickyVaultFormValues()
    /// What to fix, set when "Add" is pressed on a form that does not pass; cleared as soon as the user edits.
    @State private var issue: PickyVaultFormIssue?
    /// Why the Host or the Keychain did not take the item.
    @State private var failure: String?
    @State private var isAdding = false
    /// The Host answered `vaultNameTaken`: the name field is outlined until the user changes something.
    @State private var nameTaken = false

    private var canSubmit: Bool {
        !values.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && !values.token.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && !values.hostsText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private var nameInvalid: Bool { issue == .nameMissing || issue == .nameTooLong || nameTaken }

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            PickyHubModalHeader(title: L10n.t("vault.add.title"), onClose: onClose)
            PickyHubVaultField(title: L10n.t("vault.field.name")) {
                PickyHubVaultTextField(text: $values.name, placeholder: "Linear API", accessibilityLabel: L10n.t("vault.field.name"), isInvalid: nameInvalid)
            }
            PickyHubVaultField(title: L10n.t("vault.field.token")) {
                PickyHubVaultSecretField(text: $values.token, placeholder: L10n.t("vault.field.token.placeholder"), accessibilityLabel: L10n.t("vault.field.token"))
            }
            PickyHubVaultTargetFields(values: $values, issue: issue)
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
                    .toggleStyle(.switch)
                    .controlSize(.small)
                    .tint(PickyHubTheme.Colors.action)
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
            let token = values.token
            Task { @MainActor in
                defer { isAdding = false }
                do {
                    try await store.createItem(item, value: token)
                    onClose()
                } catch {
                    failure = PickyVaultErrorText.message(for: error)
                    if case PickyVaultStoreError.refused(let code, _) = error, code == PickyVaultErrorCode.nameTaken { nameTaken = true }
                }
            }
        }
    }
}
