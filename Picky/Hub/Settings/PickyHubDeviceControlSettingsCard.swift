//
//  PickyHubDeviceControlSettingsCard.swift
//  Picky
//
//  The device control choices that belong to the user (docs/device-control-design.md 8.8, 8.10, 8.12):
//  how long an input waits for the mascot, whether Picky presses Allow in Chrome's own remote
//  debugging dialog, when the user counts as away so a step is finished in front (8.5.6), and which apps Picky never
//  operates. Picky does not ask before it operates an app or a Chrome page, so the block list is the
//  only per-app control. The card is hidden while the built-in tool is off, because nothing here
//  would apply.
//

import AppKit
import SwiftUI
import UniformTypeIdentifiers

/// How a blocked bundle identifier is shown. Falls back to the identifier itself when the app is not installed.
struct PickyBlockedAppDescriptor: Equatable {
    let bundleID: String
    let name: String
    let icon: NSImage?

    static func resolve(bundleID: String, workspace: NSWorkspace = .shared) -> PickyBlockedAppDescriptor {
        guard let url = workspace.urlForApplication(withBundleIdentifier: bundleID) else {
            return PickyBlockedAppDescriptor(bundleID: bundleID, name: bundleID, icon: nil)
        }
        let name = FileManager.default.displayName(atPath: url.path).replacingOccurrences(of: ".app", with: "")
        return PickyBlockedAppDescriptor(bundleID: bundleID, name: name, icon: workspace.icon(forFile: url.path))
    }

    static func == (lhs: PickyBlockedAppDescriptor, rhs: PickyBlockedAppDescriptor) -> Bool {
        lhs.bundleID == rhs.bundleID && lhs.name == rhs.name
    }
}

struct PickyHubDeviceControlSettingsCard: View {
    @ObservedObject var settingsViewModel: PickySettingsViewModel

    var body: some View {
        if !settingsViewModel.settings.disabledBuiltinTools.contains(.deviceControl) {
            PickyHubSettingsCard("settings.deviceControl.title") {
                PickyHubSettingsRow(
                    title: "settings.deviceControl.actionSpeed.title",
                    detail: "settings.deviceControl.actionSpeed.detail",
                    controlMaxWidth: PickyHubSettingsLayout.nativeMenuWidth
                ) {
                    PickyHubMenuPicker(
                        title: L10n.t("settings.deviceControl.actionSpeed.title"),
                        selection: Binding(
                            get: { settingsViewModel.settings.deviceControlActionSpeed },
                            set: { speed in
                                settingsViewModel.settings.deviceControlActionSpeed = speed
                                settingsViewModel.save()
                            }
                        ),
                        options: PickyDeviceControlActionSpeed.allCases.map { PickyNativeMenuOption(value: $0, title: L10n.t($0.titleKey)) }
                    )
                    .pickyHubSettingsMenuWidth()
                }
                PickyHubSettingsRow(
                    title: "settings.deviceControl.chromeAutoAllow.title",
                    detail: "settings.deviceControl.chromeAutoAllow.detail",
                    controlMaxWidth: PickyHubSettingsLayout.nativeMenuWidth
                ) {
                    PickyHubMenuPicker(
                        title: L10n.t("settings.deviceControl.chromeAutoAllow.title"),
                        selection: Binding(
                            get: { settingsViewModel.settings.chromeAutoAllow },
                            set: { mode in
                                settingsViewModel.settings.chromeAutoAllow = mode
                                settingsViewModel.save()
                            }
                        ),
                        options: PickyChromeAutoAllowMode.allCases.map { PickyNativeMenuOption(value: $0, title: L10n.t($0.titleKey)) }
                    )
                    .pickyHubSettingsMenuWidth()
                }
                PickyHubSettingsRow(
                    title: "settings.deviceControl.awayDelay.title",
                    detail: "settings.deviceControl.awayDelay.detail",
                    controlMaxWidth: PickyHubSettingsLayout.nativeMenuWidth
                ) {
                    PickyHubMenuPicker(
                        title: L10n.t("settings.deviceControl.awayDelay.title"),
                        selection: Binding(
                            get: { settingsViewModel.settings.deviceControlAwayDelay },
                            set: { delay in
                                settingsViewModel.settings.deviceControlAwayDelay = delay
                                settingsViewModel.save()
                            }
                        ),
                        options: PickyDeviceControlAwayDelay.allCases.map {
                            PickyNativeMenuOption(value: $0, title: L10n.t("settings.deviceControl.awayDelay.minutes", $0.rawValue))
                        }
                    )
                    .pickyHubSettingsMenuWidth()
                }
                PickyHubSettingsRow(
                    title: "settings.deviceControl.ignoreKeepAwake.title",
                    detail: "settings.deviceControl.ignoreKeepAwake.detail",
                    // The menus' slot: the explanation wraps at the same width as the rows above.
                    controlMaxWidth: PickyHubSettingsLayout.nativeMenuWidth
                ) {
                    Toggle(L10n.t("settings.deviceControl.ignoreKeepAwake.title"), isOn: Binding(
                        get: { settingsViewModel.settings.deviceControlIgnoresKeepAwakeTools },
                        set: { ignores in
                            settingsViewModel.settings.deviceControlIgnoresKeepAwakeTools = ignores
                            settingsViewModel.save()
                        }
                    ))
                    .labelsHidden()
                    .toggleStyle(.pickySwitch(.hub))
                }
                PickyHubSettingsRowContent(showsDivider: false) {
                    blockedApps
                }
            }
        }
    }

    private var blockedIDs: [String] { settingsViewModel.settings.deviceControlBlockedBundleIDs }

    private var blockedApps: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
            HStack(alignment: .firstTextBaseline, spacing: PickyHubTheme.Spacing.field) {
                VStack(alignment: .leading, spacing: DS.Spacing.space1) {
                    Text(l10n: "settings.deviceControl.blocked.title")
                        .pickyFont(size: PickyHubTheme.Typography.body, weight: .medium)
                        .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    Text(l10n: "settings.deviceControl.blocked.detail")
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: PickyHubTheme.Spacing.related)
                PickyHubButton(title: "settings.deviceControl.blocked.add", role: .secondary, systemImage: "plus", action: addApp)
            }
            if blockedIDs.isEmpty {
                Text(l10n: "settings.deviceControl.blocked.empty")
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                ForEach(blockedIDs, id: \.self) { bundleID in
                    blockedRow(PickyBlockedAppDescriptor.resolve(bundleID: bundleID))
                }
            }
        }
    }

    private func blockedRow(_ app: PickyBlockedAppDescriptor) -> some View {
        HStack(spacing: PickyHubTheme.Spacing.related) {
            if let icon = app.icon {
                Image(nsImage: icon)
                    .resizable()
                    .frame(width: PickyHubTheme.Control.minimumHeight * 0.75, height: PickyHubTheme.Control.minimumHeight * 0.75)
                    .accessibilityHidden(true)
            }
            Text(verbatim: app.name)
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                .lineLimit(1)
            Spacer(minLength: PickyHubTheme.Spacing.related)
            let removeLabel = Text(L10n.t("settings.deviceControl.blocked.remove", app.name))
            Button(action: { remove(app.bundleID) }) {
                Image(systemName: "xmark")
                    .pickyFont(size: 10, weight: .semibold)
                    .frame(width: PickyHubTheme.Control.minimumHeight, height: PickyHubTheme.Control.minimumHeight)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.borderless)
            .foregroundColor(PickyHubTheme.Colors.textTertiary)
            .help(removeLabel)
            .accessibilityLabel(removeLabel)
        }
    }

    private func remove(_ bundleID: String) {
        settingsViewModel.settings.deviceControlBlockedBundleIDs.removeAll { $0 == bundleID }
        settingsViewModel.save()
    }

    private func addApp() {
        let panel = NSOpenPanel()
        panel.title = L10n.t("settings.deviceControl.blocked.panel.title")
        panel.message = L10n.t("settings.deviceControl.blocked.panel.message")
        panel.prompt = L10n.t("settings.deviceControl.blocked.panel.prompt")
        panel.allowedContentTypes = [.applicationBundle]
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = false
        panel.directoryURL = URL(fileURLWithPath: "/Applications", isDirectory: true)
        guard PickyHUDPanelLevels.runModal(panel) == .OK, let url = panel.url, let bundleID = Bundle(url: url)?.bundleIdentifier else { return }
        guard !blockedIDs.contains(bundleID) else { return }
        settingsViewModel.settings.deviceControlBlockedBundleIDs.append(bundleID)
        settingsViewModel.save()
    }
}
