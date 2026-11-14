//
//  PickyHubVaultGroupViews.swift
//  Picky
//
//  The group row of the Vault (인증 정보) list and the confirmation that removes what it holds (docs/vault-implementation.md 11.7).
//  A group stands for the turned-off items one import source brought in. Opening it shows them as the list's own rows, so every
//  item keeps its switch; the menu imports from the same source again or removes the turned-off items. Which items belong, and in
//  what order, is `PickyVaultListSections`.
//

import SwiftUI

// MARK: - Row

struct PickyHubVaultGroupRow: View {
    let group: PickyVaultSourceGroup
    let isExpanded: Bool
    /// The remove is under way: the menu gives way to a spinner.
    let isRemoving: Bool
    let showsDivider: Bool
    let onToggle: () -> Void
    let onImportAgain: () -> Void
    let onRemove: () -> Void

    private var countText: String { L10n.t("vault.group.count", Int64(group.count)) }

    var body: some View {
        HStack(alignment: .center, spacing: 12) { // design-token-exception: icon-to-text gap of the list's row
            Button(action: onToggle) {
                HStack(alignment: .center, spacing: 12) { // design-token-exception: icon-to-text gap of the list's row
                    Image(systemName: group.source.kind == .file ? "doc.text" : "globe")
                        .pickyFont(size: 13, weight: .medium)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        .frame(width: 30, height: 30) // design-token-exception: kind icon tile of the list's row
                        .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous).fill(PickyHubTheme.Colors.navHighlight))
                        .accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 3) { // design-token-exception: name-to-subtitle gap of the list's row
                        Text(verbatim: group.title)
                            .pickyFont(size: PickyHubTheme.Typography.body, weight: .medium)
                            .foregroundColor(PickyHubTheme.Colors.textPrimary)
                            .lineLimit(1)
                        Text(verbatim: countText)
                            .pickyFont(size: PickyHubTheme.Typography.caption)
                            .foregroundColor(PickyHubTheme.Colors.textTertiary)
                            .lineLimit(1)
                    }
                    Spacer(minLength: 8)
                    Image(systemName: isExpanded ? "chevron.down" : "chevron.right")
                        .pickyFont(size: 10, weight: .semibold)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        .frame(width: 16) // design-token-exception: chevron column as wide as the list row's
                        .accessibilityHidden(true)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(Text(verbatim: "\(group.title), \(countText)"))
            .accessibilityValue(Text(verbatim: L10n.t(isExpanded ? "vault.group.state.expanded" : "vault.group.state.collapsed")))
            .accessibilityHint(Text(verbatim: L10n.t(isExpanded ? "vault.group.collapse" : "vault.group.expand")))
            if isRemoving {
                ProgressView()
                    .controlSize(.small)
                    .frame(width: PickyHubTheme.Control.minimumHeight, height: PickyHubTheme.Control.minimumHeight)
                    .accessibilityLabel(Text(verbatim: L10n.t("vault.group.removing")))
            } else {
                PickyHubEllipsisMenu(title: L10n.t("vault.group.menu", group.title)) {
                    Button(L10n.t("vault.group.importAgain"), systemImage: "square.and.arrow.down", action: onImportAgain)
                    Button(L10n.t("vault.group.remove", Int64(group.count)), systemImage: "trash", role: .destructive, action: onRemove)
                }
            }
        }
        .padding(.horizontal, PickyHubTheme.Spacing.rowHorizontal)
        .padding(.vertical, PickyHubTheme.Spacing.rowVertical)
        .overlay(alignment: .bottom) { if showsDivider { PickyHubSettingsRowDivider() } }
    }
}

// MARK: - Remove

/// Asks before the turned-off items of a source are removed, then removes them. The count follows the list until the user confirms;
/// what goes is decided by the store at that moment, so an item turned on meanwhile stays.
struct PickyHubVaultGroupRemoveDialog: View {
    @ObservedObject var store: PickyVaultStore
    let source: PickyVaultSource
    let onCancel: () -> Void
    /// The removal began: the page marks the group, in case the user closes this window before it ends.
    let onStarted: () -> Void
    let onFinished: (PickyVaultStore.RemoveOutcome) -> Void
    /// The count shown once the removal runs, which would otherwise shrink as the Host answers.
    @State private var runningCount: Int?

    private var count: Int { runningCount ?? store.visibleItems.filter { !$0.enabled && $0.source == source }.count }

    var body: some View {
        PickyHubConfirmDialog(
            title: L10n.t("vault.group.remove.confirm.title", Int64(count)),
            message: L10n.t(source.kind == .file ? "vault.group.remove.confirm.message.file" : "vault.group.remove.confirm.message.chrome"),
            confirmTitle: L10n.t("vault.group.remove.confirm.action", Int64(count)),
            confirmTitleIsLiteral: true,
            isBusy: runningCount != nil,
            onCancel: onCancel,
            onConfirm: remove
        )
    }

    private func remove() {
        guard runningCount == nil else { return }
        runningCount = count
        onStarted()
        let store = store
        let source = source
        Task { @MainActor in
            let outcome = await store.removeDisabledItems(from: source)
            onFinished(outcome)
        }
    }
}

/// What the page says when a removal did not finish: nothing when every item it meant to remove is gone.
enum PickyVaultGroupRemovalNote {
    static func message(for outcome: PickyVaultStore.RemoveOutcome) -> String? {
        guard outcome.failed > 0 else { return nil }
        if outcome.removed > 0 {
            return L10n.t("vault.group.remove.partial", Int64(outcome.removed), Int64(outcome.failed))
        }
        return L10n.t("vault.group.remove.failed")
    }
}
