//
//  PickyLoginItemSettingRow.swift
//  Picky
//
//  "Open Picky at login" switch shared by Hub settings and the first-run
//  checklist. The switch shows macOS's real state, so a change made in System
//  Settings appears here when the row appears again.
//

import SwiftUI

struct PickyLoginItemSettingRow: View {
    enum Style {
        /// Matches the other rows of the settings page.
        case settings
        /// Matches the dashboard's first-run checklist (Hub type scale).
        case hubChecklist
    }

    @ObservedObject var controller: PickyLoginItemController
    var style: Style = .settings
    var noteColor: Color = DS.Colors.textSecondary

    var body: some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space1) {
            HStack {
                Text(l10n: "settings.general.openAtLogin.toggle")
                    .modifier(TitleStyle(style: style))
                Spacer(minLength: 8)
                Toggle(L10n.t("settings.general.openAtLogin.toggle"), isOn: Binding(
                    get: { controller.isOn },
                    set: { controller.setOpenAtLogin($0) }
                ))
                .labelsHidden()
                .toggleStyle(.switch)
                .tint(DS.Colors.accent)
                .controlSize(.small)
            }
            Text(l10n: noteKey)
                .modifier(NoteStyle(style: style))
                .foregroundColor(style == .hubChecklist ? PickyHubTheme.Colors.textSecondary : noteColor)
                .fixedSize(horizontal: false, vertical: true)
                .pickyHubSelectableText()
            if controller.status == .requiresApproval {
                Button(L10n.t("settings.general.openAtLogin.openLoginItems")) { controller.openSystemLoginItems() }
                    .buttonStyle(.link)
                    .modifier(NoteStyle(style: style))
            }
            if let error = controller.lastError {
                Text(L10n.t("settings.general.openAtLogin.error", error))
                    .modifier(NoteStyle(style: style))
                    .foregroundColor(DS.Colors.destructiveText)
                    .fixedSize(horizontal: false, vertical: true)
                    .pickyHubSelectableText()
            }
        }
        .onAppear { controller.switchDidAppear() }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
            controller.refresh()
        }
    }

    private struct TitleStyle: ViewModifier {
        let style: Style
        func body(content: Content) -> some View {
            switch style {
            case .settings:
                content.font(PickyHUDTypography.labelMedium).foregroundColor(DS.Colors.textPrimary)
            case .hubChecklist:
                content
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
            }
        }
    }

    private struct NoteStyle: ViewModifier {
        let style: Style
        func body(content: Content) -> some View {
            switch style {
            case .settings: content.font(PickyHUDTypography.supporting)
            case .hubChecklist: content.pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
            }
        }
    }

    private var noteKey: PickyL10nKey {
        controller.status == .requiresApproval
            ? "settings.general.openAtLogin.requiresApproval"
            : "settings.general.openAtLogin.note"
    }
}
