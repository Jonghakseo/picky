//
//  PickyHubThemeRow.swift
//  Picky
//
//  Settings > General: the theme in use and the way back to Picky's own look.
//

import SwiftUI

/// Shown only while a theme is applied. A theme comes from an agent or the `picky ui-theme-apply` command,
/// so this row is where someone who does not use either can undo it.
struct PickyHubThemeRow: View {
    let settingsStore: PickySettingsStore
    var themeStore: PickyThemeStore = .shared
    @EnvironmentObject private var modalHost: PickyHubModalHost
    @State private var resetFailed = false

    var body: some View {
        // Reading the store here makes the row appear and leave with the theme, whoever applied it.
        if let theme = themeStore.document {
            PickyHubSettingsRow(title: "hub.settings.theme", controlMaxWidth: 420) {
                HStack(spacing: PickyHubTheme.Spacing.field) {
                    if resetFailed {
                        PickyHubSettingsStatusText(text: Text(l10n: "hub.settings.theme.reset.failed"), tone: PickyHubTheme.Colors.danger)
                    } else {
                        PickyHubSettingsStatusText(text: Text(verbatim: theme.name ?? L10n.t("hub.settings.theme.unnamed")))
                    }
                    PickyHubButton(title: "hub.settings.theme.reset", role: .secondary, action: confirmReset)
                }
            }
        }
    }

    private func confirmReset() {
        modalHost.present(width: 430, accessibilityLabel: L10n.t("hub.settings.theme.reset.dialog.title")) {
            PickyHubConfirmDialog(
                title: L10n.t("hub.settings.theme.reset.dialog.title"),
                message: L10n.t("hub.settings.theme.reset.dialog.message"),
                confirmTitle: "hub.settings.theme.reset.dialog.confirm",
                onCancel: { modalHost.dismiss() },
                onConfirm: {
                    modalHost.dismiss()
                    reset()
                }
            )
        }
    }

    private func reset() {
        resetFailed = false
        Task {
            do {
                try await PickyThemeController(settingsStore: settingsStore, themeStore: themeStore).reset()
            } catch {
                resetFailed = true
            }
        }
    }
}
