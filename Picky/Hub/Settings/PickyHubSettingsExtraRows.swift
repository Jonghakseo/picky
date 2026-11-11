//
//  PickyHubSettingsExtraRows.swift
//  Picky
//
//  Hub settings rows that need no route-owned drafts: login at startup and
//  archived Pickles.
//

import SwiftUI

/// "Open Picky at login" as a settings row. The switch shows macOS's real
/// state, so a change made in System Settings appears when the row appears.
struct PickyHubLoginItemRow: View {
    @ObservedObject var controller: PickyLoginItemController

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            PickyHubSettingsRow(
                title: "settings.general.openAtLogin.toggle",
                detail: PickyL10nKey(controller.status == .requiresApproval
                    ? "settings.general.openAtLogin.requiresApproval"
                    : "settings.general.openAtLogin.short"),
                showsDivider: !hasFollowUp
            ) {
                Toggle(L10n.t("settings.general.openAtLogin.toggle"), isOn: Binding(
                    get: { controller.isOn },
                    set: { controller.setOpenAtLogin($0) }
                ))
                .labelsHidden()
                .toggleStyle(.switch)
                .tint(PickyHubTheme.Colors.action)
            }
            if hasFollowUp {
                PickyHubSettingsRowContent {
                    if controller.status == .requiresApproval {
                        PickyHubButton(
                            title: "settings.general.openAtLogin.openLoginItems",
                            role: .secondary,
                            systemImage: "gear",
                            action: controller.openSystemLoginItems
                        )
                    }
                    if let error = controller.lastError {
                        Text(L10n.t("settings.general.openAtLogin.error", error))
                            .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                            .foregroundColor(DS.Colors.destructiveText)
                            .fixedSize(horizontal: false, vertical: true)
                            .pickyHubSelectableText()
                    }
                }
            }
        }
        .onAppear { controller.switchDidAppear() }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
            controller.refresh()
        }
    }

    private var hasFollowUp: Bool {
        controller.status == .requiresApproval || controller.lastError != nil
    }
}

/// Automatic deletion of old archived Pickles and the archived list itself.
struct PickyHubArchiveControls: View {
    @ObservedObject var settingsViewModel: PickySettingsViewModel
    let archiveMembership: any PickySessionArchiveMembership
    let archiveCommands: any PickySessionArchiveCommands
    /// Archive management is occasional; the list opens collapsed every time.
    @State private var isListExpanded = false

    var body: some View {
        let archivedCount = archiveMembership.archivedSessionIDs.count
        PickyHubSettingsCard("hub.settings.archive.title") {
            // agentd reads this on its next launch, which is also when the purge runs.
            PickyHubSettingsRow(
                title: "settings.pickle.archiveAutoDelete.toggle",
                detail: "settings.pickle.archiveAutoDelete.note",
                showsDivider: archivedCount > 0
            ) {
                Toggle(L10n.t("settings.pickle.archiveAutoDelete.toggle"), isOn: Binding(
                    get: { settingsViewModel.settings.archivedPickleAutoDeleteEnabled },
                    set: { enabled in
                        settingsViewModel.settings.archivedPickleAutoDeleteEnabled = enabled
                        settingsViewModel.save()
                    }
                ))
                .labelsHidden()
                .toggleStyle(.switch)
                .tint(PickyHubTheme.Colors.action)
            }
            if archivedCount > 0 {
                PickyHubSettingsDisclosureRow(
                    title: Text(L10n.t("hub.settings.archive.list", archivedCount)),
                    isExpanded: $isListExpanded
                ) {
                    PickyHUDArchivedSessionsListView(
                        archiveMembership: archiveMembership,
                        commands: archiveCommands,
                        showsHeader: false
                    )
                }
            }
        }
    }
}
