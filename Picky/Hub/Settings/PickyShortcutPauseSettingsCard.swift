//
//  PickyShortcutPauseSettingsCard.swift
//  Picky
//
//  Settings for "Pause Shortcuts" (PickyShortcutPause.swift), under the Shortcuts card: pause now, pause by itself
//  during full-screen games, and the apps that pause whenever they are in front. The controller stores the rules as
//  they change, so the card has no draft and no Save.
//

import AppKit
import SwiftUI
import UniformTypeIdentifiers

struct PickyShortcutPauseSettingsCard: View {
    @ObservedObject var pause: PickyShortcutPauseController

    private var settings: PickyShortcutPauseSettings { pause.settings }

    var body: some View {
        PickyHubSettingsCard("settings.shortcutPause.title") {
            PickyHubSettingsRow(
                titleText: Text(l10n: "settings.shortcutPause.now.title"),
                detailText: Text(verbatim: pauseNowDetail)
            ) {
                Toggle(L10n.t("settings.shortcutPause.now.title"), isOn: Binding(
                    get: { pause.isPaused },
                    set: { $0 ? pause.pause() : pause.resume() }
                ))
                .labelsHidden()
                .toggleStyle(.pickySwitch(.hub))
            }
            PickyHubSettingsRow(title: "settings.shortcutPause.games.title", detail: "settings.shortcutPause.games.detail") {
                Toggle(L10n.t("settings.shortcutPause.games.title"), isOn: Binding(
                    get: { settings.pausesDuringGames },
                    set: { isOn in change { $0.pausesDuringGames = isOn } }
                ))
                .labelsHidden()
                .toggleStyle(.pickySwitch(.hub))
            }
            PickyHubSettingsRow(
                title: "settings.shortcutPause.apps.title",
                detail: "settings.shortcutPause.apps.detail",
                showsDivider: !settings.apps.isEmpty
            ) {
                PickyHubButton(title: "settings.shortcutPause.apps.add", role: .secondary, systemImage: "plus", action: addApp)
            }
            ForEach(settings.apps) { app in
                PickyHubSettingsRowContent(showsDivider: app.id != settings.apps.last?.id) {
                    appRow(app)
                }
            }
        }
    }

    /// While paused the row says why, so a pause the app in front caused does not read as one the user made.
    private var pauseNowDetail: String {
        switch pause.cause {
        case nil: L10n.t("settings.shortcutPause.now.detail")
        case .manual: L10n.t("settings.shortcutPause.now.detail.manual")
        case .automatic(let appName): L10n.t("settings.shortcutPause.now.detail.automatic", appName)
        }
    }

    private func appRow(_ app: PickyShortcutPauseApp) -> some View {
        HStack(spacing: PickyHubTheme.Spacing.related) {
            // An app that is no longer installed keeps its row, with a plain mark in the icon's place.
            Group {
                if let icon = Self.icon(for: app) {
                    Image(nsImage: icon).resizable()
                } else {
                    Image(systemName: "app.dashed")
                        .pickyFont(size: PickyHubTheme.Typography.body, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                }
            }
            .frame(width: DS.Spacing.space5, height: DS.Spacing.space5)
            .accessibilityHidden(true)
            Text(verbatim: app.name)
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                .lineLimit(1)
                .truncationMode(.middle)
            Spacer(minLength: PickyHubTheme.Spacing.related)
            Button {
                change { $0.apps.removeAll { $0.bundleID == app.bundleID } }
            } label: {
                Image(systemName: "xmark")
                    .pickyFont(size: PickyHubTheme.Typography.glyphMark, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .frame(width: DS.Spacing.space6, height: DS.Spacing.space6)
                    .contentShape(Rectangle())
            }
            .buttonStyle(PickyHubPressStyle())
            .help(L10n.t("settings.shortcutPause.apps.remove", app.name))
            .accessibilityLabel(L10n.t("settings.shortcutPause.apps.remove", app.name))
        }
    }

    private func change(_ mutate: (inout PickyShortcutPauseSettings) -> Void) {
        var updated = settings
        mutate(&updated)
        pause.update(updated)
    }

    private func addApp() {
        let panel = NSOpenPanel()
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = true
        panel.allowedContentTypes = [.applicationBundle]
        panel.directoryURL = URL(fileURLWithPath: "/Applications", isDirectory: true)
        panel.prompt = L10n.t("settings.shortcutPause.apps.choose")
        guard PickyHUDPanelLevels.runModal(panel) == .OK else { return }
        let chosen = panel.urls.compactMap(PickyShortcutPauseFrontAppProbe.app(at:))
        change { settings in
            for app in chosen where !settings.apps.contains(where: { $0.bundleID == app.bundleID }) {
                settings.apps.append(app)
            }
        }
    }

    private static func icon(for app: PickyShortcutPauseApp) -> NSImage? {
        NSWorkspace.shared.urlForApplication(withBundleIdentifier: app.bundleID).map { NSWorkspace.shared.icon(forFile: $0.path) }
    }
}
