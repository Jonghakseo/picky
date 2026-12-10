//
//  PickyHubBackgroundHostRow.swift
//  Picky
//
//  "Keep running after quitting" in Settings > General, under the open-at-login
//  switch: the switch, what keeps it from applying yet (a restart, macOS
//  approval, a broken install), and "Restart Background Work".
//  docs/host-background-mode.md, U3.
//

import SwiftUI

/// What the row shows for the controller's state. Kept apart from the view so the
/// rules can be checked without drawing.
struct PickyBackgroundHostRowPresentation: Equatable {
    /// Only an installed release whose launcher can attach to a background Host.
    var isVisible: Bool
    var isOn: Bool
    /// Why the switch is on but this run's Host still ends with the app, if it does.
    var statusKey: String?
    var showsOpenLoginItems: Bool
    var showsRestart: Bool
    /// Turning off stops the background Host and interrupts its work, so it asks first.
    var confirmsTurnOff: Bool

    static func resolve(
        availability: PickyBackgroundHostAvailability,
        isWiredToLauncher: Bool = true,
        isEnabled: Bool,
        agentStatus: PickyBackgroundHostAgentStatus,
        hostRunsInBackground: Bool
    ) -> Self {
        let statusKey: String? = if !isEnabled {
            nil
        } else {
            switch agentStatus {
            case .requiresApproval: "settings.general.backgroundHost.requiresApproval"
            case .notFound: "settings.general.backgroundHost.notFound"
            case .enabled, .notRegistered: hostRunsInBackground ? nil : "settings.general.backgroundHost.pendingRestart"
            }
        }
        return Self(
            isVisible: availability == .available && isWiredToLauncher,
            isOn: isEnabled,
            statusKey: statusKey,
            showsOpenLoginItems: isEnabled && agentStatus == .requiresApproval,
            showsRestart: hostRunsInBackground,
            confirmsTurnOff: hostRunsInBackground
        )
    }
}

struct PickyHubBackgroundHostRow: View {
    @ObservedObject var controller: PickyBackgroundHostController
    @State private var isTurnOffConfirmationPresented = false
    @State private var isRestartConfirmationPresented = false

    private var presentation: PickyBackgroundHostRowPresentation {
        .resolve(
            availability: controller.availability,
            isWiredToLauncher: controller.isWiredToLauncher,
            isEnabled: controller.isEnabled,
            agentStatus: controller.agentStatus,
            hostRunsInBackground: controller.hostRunsInBackground
        )
    }

    var body: some View {
        let presentation = presentation
        if presentation.isVisible {
            VStack(alignment: .leading, spacing: 0) {
                PickyHubSettingsRow(
                    title: "settings.general.backgroundHost.toggle",
                    detail: "settings.general.backgroundHost.note",
                    showsDivider: !hasFollowUp(presentation)
                ) {
                    Toggle(L10n.t("settings.general.backgroundHost.toggle"), isOn: Binding(
                        get: { presentation.isOn },
                        set: { change(to: $0, presentation: presentation) }
                    ))
                    .labelsHidden()
                    .toggleStyle(.pickySwitch(.hub))
                    .disabled(controller.isBusy)
                }
                if hasFollowUp(presentation) {
                    PickyHubSettingsRowContent {
                        followUp(presentation)
                    }
                }
            }
            .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
                controller.refresh()
            }
            .alert(L10n.t("settings.general.backgroundHost.turnOffConfirm.title"), isPresented: $isTurnOffConfirmationPresented) {
                Button(L10n.t("common.cancel"), role: .cancel) {}
                Button(L10n.t("settings.general.backgroundHost.turnOff"), role: .destructive) {
                    Task { await controller.setEnabled(false) }
                }
            } message: {
                Text(l10n: "settings.general.backgroundHost.turnOffConfirm.body")
            }
            .alert(L10n.t("settings.general.backgroundHost.restartConfirm.title"), isPresented: $isRestartConfirmationPresented) {
                Button(L10n.t("common.cancel"), role: .cancel) {}
                Button(L10n.t("settings.general.backgroundHost.restart")) {
                    Task { await controller.restartHost() }
                }
            } message: {
                Text(l10n: "settings.general.backgroundHost.restartConfirm.body")
            }
        }
    }

    @ViewBuilder
    private func followUp(_ presentation: PickyBackgroundHostRowPresentation) -> some View {
        if let statusKey = presentation.statusKey {
            note(Text(l10n: PickyL10nKey(statusKey)), color: PickyHubTheme.Colors.textSecondary)
        }
        if presentation.showsOpenLoginItems {
            PickyHubButton(
                title: "settings.general.openAtLogin.openLoginItems",
                role: .secondary,
                systemImage: "gear",
                action: controller.openSystemLoginItems
            )
        }
        if presentation.showsRestart {
            HStack(alignment: .center, spacing: PickyHubTheme.Spacing.field) {
                PickyHubButton(
                    title: "settings.general.backgroundHost.restart",
                    role: .secondary,
                    systemImage: "arrow.clockwise",
                    isBusy: controller.isBusy,
                    isEnabled: !controller.isBusy
                ) {
                    isRestartConfirmationPresented = true
                }
                note(Text(l10n: "settings.general.backgroundHost.restartNote"), color: PickyHubTheme.Colors.textSecondary)
            }
        }
        if controller.stopFailed {
            note(Text(l10n: "hub.menu.stopBackgroundFailed.title"), color: PickyHubTheme.Colors.danger)
        }
        if let error = controller.lastError {
            note(Text(L10n.t("settings.general.backgroundHost.error", error)), color: PickyHubTheme.Colors.danger)
        }
    }

    private func note(_ text: Text, color: Color) -> some View {
        text
            .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
            .foregroundColor(color)
            .fixedSize(horizontal: false, vertical: true)
            .pickyHubSelectableText()
    }

    private func hasFollowUp(_ presentation: PickyBackgroundHostRowPresentation) -> Bool {
        presentation.statusKey != nil || presentation.showsOpenLoginItems || presentation.showsRestart
            || controller.lastError != nil || controller.stopFailed
    }

    private func change(to isOn: Bool, presentation: PickyBackgroundHostRowPresentation) {
        if !isOn, presentation.confirmsTurnOff {
            isTurnOffConfirmationPresented = true
            return
        }
        Task { await controller.setEnabled(isOn) }
    }
}
