//
//  PickyHubVaultBulkDialog.swift
//  Picky
//
//  One change for every item the Vault list shows (docs/vault-implementation.md 12): whether agents may use them, who may, and
//  what happens before a use. The dialog says what it applies to (the tab, the search, and how many), each setting starts at
//  "don't change", and the confirm button carries the count. What it applies to was fixed when the dialog opened
//  (`PickyVaultBulkTarget`); the page narrows the list first to change fewer. While the change is on its way the dialog stays:
//  the page under it is where a group's removal starts, and that reads the list this change has not reached yet.
//

import Combine
import SwiftUI

/// Runs the dialog's change and tells the modal host whether the dialog may close. The host's `canDismiss` is a plain closure and
/// the dialog's own state is view state, so the running change lives here. Esc, the backdrop, the close button, and "Cancel" all
/// ask it: while the Host has not answered, none of them closes the dialog.
@MainActor
final class PickyHubVaultBulkGate: ObservableObject {
    @Published private(set) var isRunning = false

    /// The host's `canDismiss`.
    var allowsClose: Bool { !isRunning }

    /// Sends the change for the target's items. Nil when a change is already running or there is nothing to send.
    func apply(_ change: PickyVaultBulkChange, to target: PickyVaultBulkTarget, in store: PickyVaultStore) async -> PickyVaultStore.UpdateOutcome? {
        guard !isRunning, !change.isEmpty, !target.isEmpty else { return nil }
        isRunning = true
        let outcome = await store.updateItems(target.ids, patch: change.patch)
        isRunning = false
        return outcome
    }
}

struct PickyHubVaultBulkDialog: View {
    let store: PickyVaultStore
    let target: PickyVaultBulkTarget
    @ObservedObject var gate: PickyHubVaultBulkGate
    let onCancel: () -> Void
    /// The change ended, and the dialog may close again.
    let onFinished: (PickyVaultStore.UpdateOutcome) -> Void
    @State private var change: PickyVaultBulkChange

    /// `gate`: the one the modal host asks before it closes the dialog; a render of the dialog makes its own.
    /// `change`: what the dialog opens with (a render of the dialog with a choice made).
    init(
        store: PickyVaultStore, target: PickyVaultBulkTarget, gate: PickyHubVaultBulkGate? = nil,
        change: PickyVaultBulkChange = PickyVaultBulkChange(),
        onCancel: @escaping () -> Void, onFinished: @escaping (PickyVaultStore.UpdateOutcome) -> Void
    ) {
        self.store = store
        self.target = target
        self.gate = gate ?? PickyHubVaultBulkGate()
        self.onCancel = onCancel
        self.onFinished = onFinished
        _change = State(initialValue: change)
    }

    private var isRunning: Bool { gate.isRunning }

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
            if let warning = change.turnOnWarning(in: target) {
                PickyHubInlineStatus(tone: .warning, message: warning)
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
        let gate = gate
        let store = store
        let target = target
        let change = change
        Task { @MainActor in
            guard let outcome = await gate.apply(change, to: target, in: store) else { return }
            onFinished(outcome)
        }
    }
}
