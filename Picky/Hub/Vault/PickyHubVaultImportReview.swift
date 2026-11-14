//
//  PickyHubVaultImportReview.swift
//  Picky
//
//  The step before anything is written (docs/vault-implementation.md 11.3): what was read, sorted into new logins, passwords to
//  update, logins that are already the same, and logins Vault cannot keep. Rows with nothing in them are hidden. The updates and the
//  ones that cannot be kept unfold to name each login (site and username, never a password) and, for the latter, why. Nothing is
//  chosen one by one: new logins come in switched off, and turning on is what picks them (docs/vault-plan.md 5).
//

import SwiftUI

struct PickyHubVaultImportReview: View {
    @ObservedObject var model: PickyVaultImportModel
    let onCancel: () -> Void
    /// The list that is unfolded. One at a time: two lists would push the dialog's buttons off the screen.
    @State private var expanded: Section?

    enum Section: Hashable { case updates, skipped }

    /// `expanded`: the list that starts unfolded (a render of the window with a list open).
    init(model: PickyVaultImportModel, onCancel: @escaping () -> Void, expanded: Section? = nil) {
        self.model = model
        self.onCancel = onCancel
        _expanded = State(initialValue: expanded)
    }

    /// How many names an unfolded list shows before it says how many more there are.
    private static let shownRows = 200
    /// Rows the unfolded list shows at their own height before it starts to scroll.
    private static let unscrolledRows = 4

    var body: some View {
        if let plan = model.plan {
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
                summary(plan)
                notes(plan)
                if !plan.new.isEmpty { newItemSettings }
                if model.source == .file { trashChoice }
                HStack(spacing: PickyHubTheme.Spacing.related) {
                    Spacer(minLength: 0)
                    PickyHubButton(title: "common.cancel", role: .secondary, action: onCancel)
                    PickyHubButton(
                        title: PickyVaultImportPresentation.confirmTitle(for: plan),
                        role: .primary,
                        isEnabled: !plan.isEmpty,
                        titleIsLiteral: true
                    ) { model.startImport() }
                }
            }
        }
    }

    // MARK: - Summary

    private func summary(_ plan: PickyVaultImportPlan) -> some View {
        PickyHubVaultSummaryBox {
            if model.source == .file, let file = model.fileURL {
                PickyHubVaultSummaryRow(label: L10n.t("vault.import.review.file"), value: file.lastPathComponent)
            } else if let profile = model.selectedProfile {
                PickyHubVaultSummaryRow(label: L10n.t("vault.import.review.profile"), value: PickyVaultImportPresentation.profileTitle(profile), monospaced: false)
            }
            PickyHubVaultSummaryRow(label: L10n.t("vault.import.review.read"), value: L10n.t("vault.import.review.count", Int64(plan.read)), monospaced: false)
            if !plan.new.isEmpty { count(L10n.t("vault.import.review.new"), plan.new.count) }
            if !plan.updates.isEmpty {
                count(L10n.t("vault.import.review.updates"), plan.updates.count, section: .updates)
                if expanded == .updates { list(.updates, plan: plan) }
            }
            if !plan.unchanged.isEmpty { count(L10n.t("vault.import.review.unchanged"), plan.unchanged.count) }
            if !plan.skipped.isEmpty {
                count(L10n.t("vault.import.review.skipped"), plan.skipped.count, section: .skipped)
                if expanded == .skipped { list(.skipped, plan: plan) }
            }
            if model.unreadable > 0 { count(L10n.t("vault.import.review.unreadable"), model.unreadable) }
        }
    }

    /// One line of the box: what it counts, and when the login names are worth reading, a way to unfold them.
    @ViewBuilder
    private func count(_ title: String, _ number: Int, section: Section? = nil) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) { // design-token-exception: label column gap, as in the summary rows
            Text(verbatim: title)
                .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
            Spacer(minLength: 0)
            Text(verbatim: L10n.t("vault.import.review.count", Int64(number)))
                .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                .monospacedDigit()
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
            if let section {
                Button {
                    expanded = expanded == section ? nil : section
                } label: {
                    Image(systemName: expanded == section ? "chevron.up" : "chevron.down")
                        .pickyFont(size: 10, weight: .semibold)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        .frame(width: 20, height: 20) // design-token-exception: hit area of the unfold chevron
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(Text(verbatim: title))
                .accessibilityValue(Text(verbatim: L10n.t(expanded == section ? "common.expanded" : "common.collapsed")))
            } else {
                Color.clear.frame(width: 20, height: 20) // design-token-exception: keeps the counts aligned with the rows that unfold
            }
        }
        .frame(minHeight: 22) // design-token-exception: row height of the proposal's summary rows
    }

    // MARK: - The unfolded names

    private func list(_ section: Section, plan: PickyVaultImportPlan) -> some View {
        let rows: [(title: String, detail: String)] = switch section {
        case .updates:
            plan.updates.map { ($0.name, loginLine(host: $0.host, username: $0.username)) }
        case .skipped:
            plan.skipped.map { (loginLine(host: $0.site, username: $0.username), PickyVaultImportPresentation.reason($0.reason)) }
        }
        let names = LazyVStack(alignment: .leading, spacing: 6) { // design-token-exception: row gap of the unfolded list
            ForEach(Array(rows.prefix(Self.shownRows).enumerated()), id: \.offset) { _, row in
                VStack(alignment: .leading, spacing: 1) { // design-token-exception: title-to-detail gap of a list row
                    Text(verbatim: row.title)
                        .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                        .foregroundColor(PickyHubTheme.Colors.textPrimary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                    Text(verbatim: row.detail)
                        .pickyFont(size: PickyHubTheme.Typography.caption)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityElement(children: .combine)
            }
            if rows.count > Self.shownRows {
                Text(verbatim: L10n.t("vault.import.review.more", Int64(rows.count - Self.shownRows)))
                    .pickyFont(size: PickyHubTheme.Typography.caption)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
            }
        }
        // A short list takes its own height and only a longer one scrolls. A ScrollView always takes the height it is offered, so
        // under two rows it left a blank block (VM check, 2026-11-14).
        return Group {
            if rows.count <= Self.unscrolledRows {
                names
            } else {
                ScrollView { names }
                    .frame(height: 176) // design-token-exception: about five rows, so the dialog's buttons stay on the screen
            }
        }
    }

    private func loginLine(host: String, username: String) -> String {
        username.isEmpty ? host : "\(host) · \(username)"
    }

    // MARK: - Notes under the summary

    @ViewBuilder
    private func notes(_ plan: PickyVaultImportPlan) -> some View {
        if plan.isEmpty {
            Text(verbatim: L10n.t("vault.import.review.nothing"))
                .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
        } else {
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                if !plan.new.isEmpty {
                    Text(verbatim: L10n.t("vault.import.review.off"))
                        .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                        .foregroundColor(PickyHubTheme.Colors.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if !plan.updates.isEmpty {
                    Text(verbatim: L10n.t("vault.import.review.updatesNote"))
                        .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                        .foregroundColor(PickyHubTheme.Colors.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if model.source == .chrome {
                    Text(verbatim: L10n.t("vault.import.review.again"))
                        .pickyFont(size: PickyHubTheme.Typography.caption)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }

    /// Who may use the new logins and what happens before a use, chosen once here so a few hundred rows need no change afterwards.
    private var newItemSettings: some View {
        PickyHubVaultField(title: L10n.t("vault.import.review.settings"), hint: L10n.t("vault.import.review.settings.hint")) {
            HStack(spacing: PickyHubTheme.Spacing.related) {
                PickyHubMenuPicker(title: L10n.t("vault.subject.label"), selection: $model.settings.subject, options: PickyVaultSubjectChoice.menuOptions)
                    .fixedSize()
                PickyHubMenuPicker(title: L10n.t("vault.approval.label"), selection: $model.settings.approval, options: PickyVaultApprovalChoice.menuOptions(for: nil))
                    .fixedSize()
                Spacer(minLength: 0)
            }
        }
    }

    /// The file holds every password as written, so moving it to the Trash is offered, on by default.
    private var trashChoice: some View {
        Toggle(isOn: $model.movesFileToTrash) {
            VStack(alignment: .leading, spacing: 3) { // design-token-exception: title-to-hint gap of the proposal's file choice
                Text(verbatim: L10n.t("vault.import.review.trash"))
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                Text(verbatim: L10n.t("vault.import.review.trash.hint"))
                    .pickyFont(size: PickyHubTheme.Typography.caption)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .toggleStyle(PickyHubCheckboxToggleStyle())
    }
}
