//
//  PickyHubRemoteDevicesSection.swift
//  Picky
//
//  Pairing a phone and managing the phones already paired. The pairing sheet is
//  a hub modal so `Esc` and the backdrop cancel the code the same way the
//  cancel button does.
//

import SwiftUI

struct PickyHubRemoteDevicesSection: View {
    @ObservedObject var settingsViewModel: PickySettingsViewModel
    @ObservedObject var controller: PickyRemoteAccessController
    let modalHost: PickyHubModalHost
    @Environment(\.locale) private var locale

    private var availability: PickyHubRemotePairingAvailability {
        PickyHubRemotePairingAvailability.resolve(
            isRunning: controller.isRunning,
            isHubConnected: controller.isHubConnected,
            entrance: controller.settings.entrance,
            publicURL: controller.publicURL
        )
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            PickyHubSubsectionTitle(title: "settings.remote.devices")
            PickyHubSettingsList {
                PickyHubSettingsRow(
                    title: "settings.remote.pair",
                    detail: PickyL10nKey(availability.detailKey)
                ) {
                    PickyHubButton(
                        title: "settings.remote.pair.action",
                        role: .primary,
                        systemImage: "qrcode",
                        isEnabled: availability.isAvailable,
                        action: presentPairingSheet
                    )
                }
                trustedNetworkRow
                if controller.devices.isEmpty {
                    PickyHubRemoteRowMessage(
                        tone: .neutral,
                        message: L10n.t("settings.remote.devices.empty")
                    )
                } else {
                    ForEach(controller.devices) { device in
                        PickyHubRemoteDeviceRow(
                            device: device,
                            lastSeen: PickyHubRemoteDeviceFormatter.lastSeen(device.lastSeenAt, locale: locale),
                            revoke: { confirmRevoke(device) }
                        )
                    }
                }
            }
        }
    }

    // MARK: - Trusted network

    private var remote: PickyRemoteAccessSettings { settingsViewModel.settings.remoteAccess }

    /// Pairing from the user's tailnet or this Mac's own browser without Connect on the Mac (decision 25). Off by
    /// default; the Cloudflare entrance always asks, so the switch reads off there and says why.
    private var trustedNetworkRow: some View {
        let offered = remote.offersTrustedNetworkPairing
        return PickyHubSettingsRow(
            title: "settings.remote.trustedNetwork",
            detail: offered ? "settings.remote.trustedNetwork.detail" : "settings.remote.trustedNetwork.cloudflare"
        ) {
            Toggle(L10n.t("settings.remote.trustedNetwork"), isOn: Binding(
                get: { offered && remote.trustedNetworkPairing },
                set: { trusted in
                    settingsViewModel.settings.remoteAccess.trustedNetworkPairing = trusted
                    settingsViewModel.save()
                }
            ))
            .labelsHidden()
            .toggleStyle(.pickySwitch(.hub))
            .disabled(!offered)
        }
    }

    // MARK: - Pairing

    private func presentPairingSheet() {
        controller.startPairing()
        modalHost.present(
            accessibilityLabel: L10n.t("settings.remote.pair.title"),
            onWillDismiss: {
                // Closing the sheet is how a user abandons a live code. Once
                // the code is spent, there is nothing to cancel; only the
                // result needs clearing so the next open starts fresh.
                // A device waiting for Connect is not connected by closing the sheet: the request ends with it.
                if case .waiting = controller.pairing {
                    controller.cancelPairing()
                } else if controller.pairing.isAwaitingDevice {
                    controller.cancelPairing()
                } else {
                    controller.dismissPairingResult()
                }
            }
        ) {
            PickyHubRemotePairingSheet(
                controller: controller,
                onClose: { modalHost.dismiss() }
            )
        }
    }

    private func confirmRevoke(_ device: PickyRemoteDevice) {
        modalHost.present(
            width: 430,
            accessibilityLabel: L10n.t("settings.remote.devices.revoke.title", device.name)
        ) {
            PickyHubConfirmDialog(
                title: L10n.t("settings.remote.devices.revoke.title", device.name),
                message: L10n.t("settings.remote.devices.revoke.message"),
                confirmTitle: "settings.remote.devices.revoke.confirm",
                onCancel: { modalHost.dismiss() },
                onConfirm: {
                    controller.revokeDevice(id: device.id)
                    modalHost.dismiss()
                }
            )
        }
    }
}

private struct PickyHubRemoteDeviceRow: View {
    let device: PickyRemoteDevice
    let lastSeen: String
    let revoke: () -> Void

    private var meta: String {
        let origin = L10n.t(device.isLocal ? "settings.remote.devices.local" : "settings.remote.devices.remote")
        let presence = device.online ? L10n.t("settings.remote.devices.online") : lastSeen
        let push = device.pushEnabled
            ? L10n.t("settings.remote.devices.push.on")
            : L10n.t("settings.remote.devices.push.off")
        return "\(origin) · \(presence) · \(push)"
    }

    var body: some View {
        HStack(alignment: .center, spacing: PickyHubTheme.Spacing.field) {
            Image(systemName: device.isLocal ? "laptopcomputer" : "iphone")
                .pickyFont(size: PickyHubTheme.Typography.body, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .frame(width: 18)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                HStack(spacing: PickyHubTheme.Spacing.related) {
                    Circle()
                        .fill(device.online ? PickyHubTheme.Colors.success : PickyHubTheme.Colors.muted)
                        .frame(
                            width: PickyHubRemoteLayout.onlineDotSide,
                            height: PickyHubRemoteLayout.onlineDotSide
                        )
                        .accessibilityHidden(true)
                    Text(device.name)
                        .pickyFont(size: PickyHubTheme.Typography.body, weight: .medium)
                        .foregroundColor(PickyHubTheme.Colors.textPrimary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }
                Text(meta)
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: PickyHubTheme.Spacing.related)
            PickyHubButton(title: "settings.remote.devices.revoke", role: .danger, action: revoke)
        }
        .padding(.horizontal, PickyHubTheme.Spacing.rowHorizontal)
        .padding(.vertical, PickyHubTheme.Spacing.rowVertical)
        .overlay(alignment: .bottom) { Divider().overlay(PickyHubTheme.Colors.borderSoft) }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text("\(device.name), \(meta)"))
    }
}
