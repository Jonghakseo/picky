//
//  PickyHubUpdateCheckControl.swift
//  Picky
//
//  Settings > Updates > New version: the shared update button with the result
//  of the latest check beside it, so a check started here reports here.
//

import SwiftUI

struct PickyHubUpdateCheckControl: View {
    @ObservedObject var updaterController: PickyUpdaterController
    @ObservedObject private var localeManager = LocaleManager.shared
    @Environment(\.pickyHubContentWidth) private var contentWidth
    @Environment(\.pickyAppFontScale) private var fontScale

    private var status: PickyUpdateCheckStatus? {
        PickyUpdateCheckStatus.make(state: updaterController.dashboardUpdate, lastCheckDate: updaterController.lastUpdateCheckDate)
    }

    var body: some View {
        let status = status
        Group {
            if PickyHubSettingsLayout.stacksRows(contentWidth: contentWidth, fontScale: fontScale) {
                // The row drops its control under the labels; the result reads under the button.
                VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                    button(status: status)
                    statusLine(status)
                }
            } else {
                HStack(spacing: PickyHubTheme.Spacing.field) {
                    statusLine(status)
                    button(status: status)
                }
            }
        }
    }

    private func button(status: PickyUpdateCheckStatus?) -> some View {
        let action = updaterController.updateButtonAction
        let title = (status?.isFailure == true && action != nil) ? "hub.common.retry" : updaterController.updateButtonTitleKey
        let isInstall = action == .startUpdate || action == .installReadyUpdate
        return PickyHubButton(
            title: title,
            role: isInstall ? .primary : .secondary,
            isEnabled: updaterController.canRunUpdateButtonAction,
            action: updaterController.runUpdateButtonAction
        )
    }

    @ViewBuilder
    private func statusLine(_ status: PickyUpdateCheckStatus?) -> some View {
        if let status {
            let text = status.settingsText(
                currentVersion: Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "?",
                now: Date(),
                locale: localeManager.effectiveLocale
            )
            HStack(spacing: 6) {
                if status.tone == .progress {
                    ProgressView().controlSize(.mini)
                } else if let symbol = Self.symbol(for: status.tone) {
                    Image(systemName: symbol)
                        .accessibilityHidden(true)
                }
                Text(verbatim: text)
                    .lineLimit(1)
            }
            .pickyFont(size: PickyHubTheme.Typography.caption, weight: status.tone == .neutral ? .regular : .medium)
            .foregroundColor(Self.color(for: status.tone))
            .fixedSize()
            .accessibilityElement(children: .combine)
        }
    }

    static func symbol(for tone: PickyUpdateCheckStatus.Tone) -> String? {
        switch tone {
        case .success: "checkmark.circle.fill"
        case .danger: "exclamationmark.circle.fill"
        case .action: "arrow.down.circle.fill"
        case .neutral, .progress: nil
        }
    }

    static func color(for tone: PickyUpdateCheckStatus.Tone) -> Color {
        switch tone {
        case .neutral: PickyHubTheme.Colors.textTertiary
        case .progress: PickyHubTheme.Colors.textSecondary
        case .success: PickyHubTheme.Colors.success
        case .danger: PickyHubTheme.Colors.danger
        case .action: PickyHubTheme.Colors.action
        }
    }
}
