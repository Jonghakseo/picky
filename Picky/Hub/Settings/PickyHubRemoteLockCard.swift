//
//  PickyHubRemoteLockCard.swift
//  Picky
//
//  The top of Hub > Remote access while a device or the Telegram owner has locked the phone and web channel
//  (docs/remote-pwa-plan.md decision 26): who, when, and from where; the paired devices, so a lost one can be revoked
//  first; and "Turn Back On", one click. Only this Mac can turn it back on.
//

import SwiftUI

struct PickyHubRemoteLockCard: View {
    @ObservedObject var controller: PickyRemoteAccessController
    @ObservedObject var lockState: PickyRemoteLockState
    let modalHost: PickyHubModalHost
    @Environment(\.locale) private var locale
    @State private var isReleasing = false

    var body: some View {
        if !lockState.isLocked, lockState.releaseUnsaved {
            // Turned back on, but not written down: a restart of the Mac would lock it again.
            PickyHubInlineStatus(tone: .warning, message: L10n.t("settings.remote.lock.releaseUnsaved"))
        }
        if let status = lockState.status, status.locked {
            card(status)
                .onChange(of: lockState.status) { _, _ in isReleasing = false }
                // Turned back on, or the hub dropped: the card goes, and a later lock must find the button ready.
                .onDisappear { isReleasing = false }
        }
    }

    private func card(_ status: PickyRemoteLockStatus) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .top, spacing: PickyHubTheme.Spacing.field) {
                Image(systemName: "lock.fill")
                    .pickyFont(size: PickyHubTheme.Typography.body, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.warning)
                    .frame(width: 18)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                    Text(l10n: "settings.remote.lock.title")
                        .pickyFont(size: PickyHubTheme.Typography.body, weight: .semibold)
                        .foregroundColor(PickyHubTheme.Colors.textPrimary)
                        .accessibilityAddTraits(.isHeader)
                    Text(PickyRemoteLockPresentation.detail(status, locale: locale))
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                        .pickyHubSelectableText()
                    Text(PickyRemoteLockPresentation.body(telegramOn: controller.settings.telegram.enabled, hasDevices: !controller.devices.isEmpty))
                        .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                    if status.unsaved {
                        PickyHubInlineStatus(tone: .warning, message: L10n.t("settings.remote.lock.unsaved"))
                    }
                }
                Spacer(minLength: PickyHubTheme.Spacing.related)
                PickyHubButton(
                    title: "settings.remote.lock.release",
                    role: .primary,
                    systemImage: "lock.open",
                    isBusy: isReleasing,
                    isEnabled: controller.isHubConnected && !isReleasing,
                    action: release
                )
            }
            .padding(.horizontal, PickyHubTheme.Spacing.rowHorizontal)
            .padding(.vertical, PickyHubTheme.Spacing.field)
            .overlay(alignment: .bottom) {
                if !controller.devices.isEmpty { PickyHubSettingsRowDivider() }
            }
            ForEach(controller.devices) { device in
                PickyHubRemoteDeviceRow(
                    device: device,
                    lastSeen: PickyHubRemoteDeviceFormatter.lastSeen(device.lastSeenAt, locale: locale),
                    revoke: { PickyHubRemoteDeviceRevoke.confirm(device, controller: controller, modalHost: modalHost) }
                )
            }
        }
        .pickyHubCard(radius: PickyHubTheme.Radius.card, border: PickyHubTheme.Colors.warning.opacity(0.6))
        .accessibilityElement(children: .contain)
    }

    private func release() {
        isReleasing = true
        controller.releaseRemoteLock()
    }
}
