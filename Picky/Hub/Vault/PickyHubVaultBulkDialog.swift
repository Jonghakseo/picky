//
//  PickyHubVaultBulkDialog.swift
//  Picky
//
//  One change for every item the Vault list shows (docs/vault-implementation.md 12): whether agents may use them, who may, and
//  what happens before a use. The dialog says what it applies to (the tab, the search, and how many), each setting starts at
//  "don't change", and the confirm button carries the count. What it applies to was fixed when the dialog opened
//  (`PickyVaultBulkTarget`); the page narrows the list first to change fewer.
//

import SwiftUI

struct PickyHubVaultBulkDialog: View {
    let store: PickyVaultStore
    let target: PickyVaultBulkTarget
    let onCancel: () -> Void
    /// The change began: the page keeps the result even if this window is closed before it ends.
    let onFinished: (PickyVaultStore.UpdateOutcome) -> Void
    @State private var change: PickyVaultBulkChange
    @State private var isRunning = false

    /// `change`: what the dialog opens with (a render of the dialog with a choice made).
    init(
        store: PickyVaultStore, target: PickyVaultBulkTarget, change: PickyVaultBulkChange = PickyVaultBulkChange(),
        onCancel: @escaping () -> Void, onFinished: @escaping (PickyVaultStore.UpdateOutcome) -> Void
    ) {
        self.store = store
        self.target = target
        self.onCancel = onCancel
        self.onFinished = onFinished
        _change = State(initialValue: change)
    }

    private var turnsOnCount: Int { change.turnsOnCount(in: target) }

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            PickyHubModalHeader(title: L10n.t("vault.bulk"), onClose: isRunning ? nil : onCancel)
            targetSummary
            PickyHubSettingsRowDivider()
            PickyHubVaultField(title: L10n.t("vault.row.enabled")) {
                HStack {
                    PickyHubVaultSegmentedControl(
                        options: [
                            .init(value: Bool?.none, title: L10n.t("vault.bulk.keep")),
                            .init(value: Bool?.some(true), title: L10n.t("vault.bulk.enabled.on")),
                            .init(value: Bool?.some(false), title: L10n.t("vault.bulk.enabled.off")),
                        ],
                        selection: $change.enabled,
                        accessibilityLabel: L10n.t("vault.row.enabled")
                    )
                    Spacer(minLength: 0)
                }
            }
            PickyHubVaultField(title: L10n.t("vault.subject.label")) {
                menu(PickyHubMenuPicker(title: L10n.t("vault.subject.label"), selection: $change.subject, options: subjectOptions))
            }
            PickyHubVaultField(
                title: L10n.t("vault.approval.label"),
                hint: change.approval != nil && target.hasOtp ? L10n.t("vault.bulk.approval.otpNote") : nil
            ) {
                menu(PickyHubMenuPicker(title: L10n.t("vault.approval.label"), selection: $change.approval, options: approvalOptions))
            }
            if turnsOnCount > 0 {
                PickyHubInlineStatus(tone: .warning, message: L10n.t("vault.bulk.turnsOn", Int64(turnsOnCount)))
            }
            HStack(spacing: PickyHubTheme.Spacing.related) {
                Spacer(minLength: 0)
                PickyHubButton(title: "common.cancel", role: .secondary, isEnabled: !isRunning, action: onCancel)
                PickyHubButton(
                    title: L10n.t("vault.bulk.confirm", Int64(target.count)),
                    role: .primary,
                    isBusy: isRunning,
                    isEnabled: !change.isEmpty && !target.isEmpty,
                    titleIsLiteral: true,
                    action: apply
                )
            }
        }
        .padding(PickyHubTheme.Spacing.cardInset)
    }

    /// What the change applies to, and how to make that fewer.
    private var targetSummary: some View {
        VStack(alignment: .leading, spacing: 4) { // design-token-exception: line gap of the dialog's lead text, tighter than a field's
            Text(verbatim: [target.summary, target.foldedNote].compactMap { $0 }.joined(separator: " "))
                .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                .fixedSize(horizontal: false, vertical: true)
            Text(verbatim: L10n.t("vault.bulk.target.hint"))
                .pickyFont(size: PickyHubTheme.Typography.caption)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    /// A menu at its own width, at the row's leading edge.
    private func menu(_ picker: some View) -> some View {
        HStack {
            picker.fixedSize()
            Spacer(minLength: 0)
        }
    }

    private var subjectOptions: [PickyNativeMenuOption<PickyVaultSubjectChoice?>] {
        [PickyNativeMenuOption(value: nil, title: L10n.t("vault.bulk.keep"))]
            + PickyVaultSubjectChoice.allCases.map { PickyNativeMenuOption(value: $0, title: $0.title) }
    }

    private var approvalOptions: [PickyNativeMenuOption<PickyVaultApprovalChoice?>] {
        [PickyNativeMenuOption(value: nil, title: L10n.t("vault.bulk.keep"))]
            + PickyVaultApprovalChoice.options(for: nil).map { PickyNativeMenuOption(value: $0, title: $0.title) }
    }

    private func apply() {
        guard !isRunning, !change.isEmpty else { return }
        isRunning = true
        let store = store
        let ids = target.ids
        let patch = change.patch
        Task { @MainActor in
            let outcome = await store.updateItems(ids, patch: patch)
            onFinished(outcome)
        }
    }
}
