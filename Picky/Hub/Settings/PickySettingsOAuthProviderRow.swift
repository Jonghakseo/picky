//
//  PickySettingsOAuthProviderRow.swift
//  Picky
//
//  Contents of one Settings > Connected accounts row: provider status, the
//  available sign-in methods, and the device code panel shown while a code
//  sign-in is in flight. The surrounding card chrome and the disconnect
//  confirmation stay with the settings section that owns the list.
//

import AppKit
import SwiftUI

struct PickySettingsOAuthProviderRow: View {
    @ObservedObject var controller: PickyPiOAuthLoginController
    let provider: PickyPiOAuthLoginProvider

    @State private var didCopyCode = false
    @State private var copyFeedbackGeneration = 0

    var body: some View {
        let status = controller.status(for: provider)
        let deviceCode: PickyPiOAuthDeviceCode? = {
            if case .signingIn = status { return controller.deviceCodes[provider] }
            return nil
        }()
        let failure: String? = {
            if case .failed(let message) = status { return message }
            return nil
        }()
        let hasDetails = deviceCode != nil || failure != nil
        return VStack(alignment: .leading, spacing: 0) {
            PickyHubSettingsRow(
                titleText: Text(L10n.t(provider.titleKey)),
                detailText: Text(L10n.t(provider.subtitleKey)),
                controlMaxWidth: 420,
                showsDivider: !hasDetails
            ) {
                HStack(spacing: PickyHubTheme.Spacing.related) {
                    statusText(status)
                    actions(status)
                }
            }
            if hasDetails {
                PickyHubSettingsRowContent {
                    if let deviceCode {
                        deviceCodePanel(deviceCode)
                    }
                    if let failure {
                        Text(failure)
                            .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                            .foregroundColor(DS.Colors.destructiveText)
                            .fixedSize(horizontal: false, vertical: true)
                            .pickyHubSelectableText()
                    }
                }
            }
        }
    }

    @ViewBuilder
    private func actions(_ status: PickyPiOAuthLoginStatus) -> some View {
        if case .signingIn = status {
            PickyHubButton(title: "settings.oauth.cancel", role: .secondary) {
                controller.cancel(provider: provider)
            }
        } else if case .configured = status {
            PickyHubButton(title: "settings.oauth.reconnect", role: .secondary) {
                controller.signIn(provider: provider)
            }
            PickyHubButton(title: "settings.oauth.disconnect", role: .secondary) {
                controller.requestSignOut(provider: provider)
            }
        } else {
            if provider.supportedLoginMethods.contains(.deviceCode) {
                PickyHubButton(title: "settings.oauth.signInWithCode", role: .secondary, isEnabled: !isBusy(status)) {
                    controller.signIn(provider: provider, method: .deviceCode)
                }
            }
            PickyHubButton(title: "settings.oauth.signIn", role: .primary, isEnabled: !isBusy(status)) {
                controller.signIn(provider: provider)
            }
        }
    }

    private func deviceCodePanel(_ deviceCode: PickyPiOAuthDeviceCode) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(l10n: "settings.oauth.deviceCode.instructions")
                .font(PickyHUDTypography.supporting)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)

            Text(deviceCode.userCode)
                .pickyFont(size: 18, weight: .semibold, design: .monospaced)
                .foregroundColor(DS.Colors.textPrimary)
                .pickyHubSelectableText()
                .accessibilityLabel(L10n.t("settings.oauth.deviceCode.accessibility", deviceCode.userCode))

            Text(deviceCode.verificationURL.absoluteString)
                .font(PickyHUDTypography.supporting)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .lineLimit(1)
                .truncationMode(.middle)
                .pickyHubSelectableText()

            HStack(spacing: 8) {
                Button(action: { copyCode(deviceCode.userCode) }) {
                    Label(
                        didCopyCode ? "settings.oauth.deviceCode.copied" : "settings.oauth.deviceCode.copy",
                        systemImage: didCopyCode ? "checkmark" : "doc.on.doc"
                    )
                    .font(PickyHUDTypography.statusSemibold)
                    .foregroundColor(didCopyCode ? DS.Colors.successText : DS.Colors.textSecondary)
                    .padding(.horizontal, DS.Spacing.space3)
                    .padding(.vertical, DS.Spacing.space2)
                }
                .buttonStyle(.plain)
                .hoverAffordance()

                Button(action: { NSWorkspace.shared.open(deviceCode.verificationURL) }) {
                    Label(L10n.t("settings.oauth.deviceCode.openPage"), systemImage: "arrow.up.right.square")
                        .font(PickyHUDTypography.statusSemibold)
                        .foregroundColor(DS.Colors.accentText)
                        .padding(.horizontal, DS.Spacing.space3)
                        .padding(.vertical, DS.Spacing.space2)
                }
                .buttonStyle(.plain)
                .hoverAffordance()
            }
        }
        .padding(DS.Spacing.space3)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: DS.CornerRadius.medium, style: .continuous)
                .fill(DS.Colors.accentText.opacity(0.06))
                .overlay(
                    RoundedRectangle(cornerRadius: DS.CornerRadius.medium, style: .continuous)
                        .stroke(DS.Colors.accentText.opacity(0.2), lineWidth: 0.5)
                )
        )
    }

    private func copyCode(_ userCode: String) {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(userCode, forType: .string)
        didCopyCode = true
        copyFeedbackGeneration &+= 1
        let feedbackGeneration = copyFeedbackGeneration
        Task { @MainActor in
            try? await Task.sleep(nanoseconds: 1_200_000_000)
            guard copyFeedbackGeneration == feedbackGeneration else { return }
            didCopyCode = false
        }
    }

    private func statusText(_ status: PickyPiOAuthLoginStatus) -> some View {
        let display = statusDisplay(status)
        return Text(display.text)
            .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
            .foregroundColor(display.foreground)
            .lineLimit(1)
            .truncationMode(.middle)
            .help(display.text)
    }

    private func statusDisplay(
        _ status: PickyPiOAuthLoginStatus
    ) -> (text: String, icon: String, foreground: Color, background: Color) {
        switch status {
        case .unknown, .checking:
            return (L10n.t("settings.oauth.status.checking"), "clock", DS.Colors.textTertiary, DS.Colors.textTertiary)
        case .notConfigured:
            return (L10n.t("settings.oauth.status.notConfigured"), "circle", DS.Colors.textTertiary, DS.Colors.textTertiary)
        case .configured(let source):
            let sourceText = source?.isEmpty == false ? source! : L10n.t("settings.oauth.status.stored")
            return (L10n.t("settings.oauth.status.configured", sourceText), "checkmark.circle.fill", DS.Colors.successText, DS.Colors.success)
        case .signingIn:
            if controller.deviceCodes[provider] != nil {
                return (L10n.t("settings.oauth.status.waitingForCode"), "key", DS.Colors.accentText, DS.Colors.accentText)
            }
            if controller.inFlightMethods[provider] == .deviceCode {
                return (L10n.t("settings.oauth.status.preparingCode"), "key", DS.Colors.accentText, DS.Colors.accentText)
            }
            return (L10n.t("settings.oauth.status.signingIn"), "arrow.triangle.2.circlepath", DS.Colors.accentText, DS.Colors.accentText)
        case .signingOut:
            return (L10n.t("settings.oauth.status.signingOut"), "arrow.triangle.2.circlepath", DS.Colors.textSecondary, DS.Colors.textSecondary)
        case .failed:
            return (L10n.t("settings.oauth.status.failed"), "exclamationmark.triangle.fill", DS.Colors.destructiveText, DS.Colors.destructiveText)
        }
    }

    private func isBusy(_ status: PickyPiOAuthLoginStatus) -> Bool {
        switch status {
        case .checking, .signingIn, .signingOut:
            return true
        default:
            return false
        }
    }
}
