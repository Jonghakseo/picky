//
//  PickyHubInstalledResourceDetailDialog.swift
//  Picky
//
//  Details of an installed package or folder outside the catalog: what it
//  registered in the live session, where it lives, and who loads it.
//

import SwiftUI

struct PickyHubInstalledResourceDetailDialog: View {
    let initialResource: PickyPluginResource
    @ObservedObject var catalog: PickyHubPluginCatalogViewModel
    @ObservedObject var installed: PickyHubInstalledResourcesViewModel
    let onUpdate: (PickyPluginResource) -> Void
    let onRemove: (PickyPluginResource) -> Void
    let onTrash: (PickyPluginResource) -> Void
    @EnvironmentObject private var modalHost: PickyHubModalHost

    /// The latest listing of the same resource, so a toggle or reload shows here too.
    private var resource: PickyPluginResource {
        (installed.resources + (installed.folderListing?.resources ?? []))
            .first { $0.id == initialResource.id && $0.kind == initialResource.kind } ?? initialResource
    }

    var body: some View {
        let resource = resource
        let row = PickyHubInstalledPresentation.row(for: resource, origin: resource.scope == .user
            ? (resource.origin == .package ? .package : PickyHubInstalledPresentation.isSubagentSkill(resource) ? .subagentSkill : .local) : .folder)
        let status = PickyHubInstalledRowStatus.make(row: row, catalog: catalog)
        VStack(alignment: .leading, spacing: 0) {
            PickyHubModalHeader(meta: meta(resource), title: row.title, onClose: { modalHost.dismiss() })

            if let description = resource.description {
                Text(verbatim: description)
                    .pickyFont(size: PickyHubTheme.Typography.body, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .pickyHubSelectableText()
                    .padding(.top, PickyHubTheme.Spacing.field)
            }

            if resource.enabled, let error = resource.loadError {
                failureCard(error).padding(.top, PickyHubTheme.Spacing.field)
            } else if resource.enabled, let shadowText = status.shadowText {
                PickyHubInlineStatus(tone: .warning, message: shadowText).padding(.top, PickyHubTheme.Spacing.field)
            }

            let provides = providedItems(resource)
            if !provides.isEmpty {
                sectionTitle("hub.plugins.installed.detail.provides").padding(.top, PickyHubTheme.Spacing.group)
                VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                    ForEach(provides, id: \.label) { item in
                        HStack(alignment: .firstTextBaseline, spacing: PickyHubTheme.Spacing.related) {
                            Text(verbatim: item.label)
                                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                                .frame(minWidth: 48, alignment: .leading)
                            Text(verbatim: item.value)
                                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular, design: .monospaced)
                                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                                .fixedSize(horizontal: false, vertical: true)
                                .pickyHubSelectableText()
                        }
                    }
                }
                .padding(.top, PickyHubTheme.Spacing.related)
            }

            sectionTitle("hub.plugins.installed.detail.location").padding(.top, PickyHubTheme.Spacing.group)
            VStack(alignment: .leading, spacing: 4) {
                Text(verbatim: PickyHubFileActions.abbreviated(resource.path))
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular, design: .monospaced)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .pickyHubSelectableText()
                if resource.origin == .package {
                    Text(verbatim: resource.source)
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular, design: .monospaced)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        .fixedSize(horizontal: false, vertical: true)
                        .pickyHubSelectableText()
                }
            }
            .padding(.top, PickyHubTheme.Spacing.related)
            PickyHubButton(title: "hub.plugins.installed.action.showInFinder", role: .secondary, systemImage: "folder") {
                PickyHubFileActions.reveal(resource.path)
            }
            .fixedSize()
            .padding(.top, PickyHubTheme.Spacing.related)

            sectionTitle("hub.plugins.installed.detail.scope").padding(.top, PickyHubTheme.Spacing.group)
            Text(resource.scope == .user ? "hub.plugins.installed.detail.scope.user" : "hub.plugins.installed.detail.scope.folder")
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, PickyHubTheme.Spacing.related)

            ForEach(Array(status.messages.enumerated()), id: \.offset) { _, message in
                PickyHubInlineStatus(tone: message.tone, message: message.text)
                    .padding(.top, PickyHubTheme.Spacing.field)
            }

            actionRow(resource, row: row, status: status)
                .padding(.top, PickyHubTheme.Spacing.group)
                .overlay(alignment: .top) {
                    Rectangle().fill(PickyHubTheme.Colors.borderSoft).frame(height: 1)
                }
                .padding(.top, PickyHubTheme.Spacing.group)
        }
        .padding(PickyHubTheme.Spacing.cardInset)
    }

    private func meta(_ resource: PickyPluginResource) -> String {
        switch (resource.scope, resource.origin) {
        case (.project, _):
            let folder = installed.folderListing?.path ?? resource.baseDir ?? resource.path
            return "\(L10n.t("hub.plugins.folder.group")) · \(PickyHubFileActions.abbreviated(folder))"
        case (.user, .package):
            return [L10n.t("hub.plugins.installed.group.packages"), resource.version.map { "v\($0)" }]
                .compactMap { $0 }.joined(separator: " · ")
        case (.user, .local):
            let folder = resource.baseDir ?? (resource.path as NSString).deletingLastPathComponent
            return "\(L10n.t("hub.plugins.installed.group.folder")) · \(PickyHubFileActions.abbreviated(folder))"
        }
    }

    private func providedItems(_ resource: PickyPluginResource) -> [(label: String, value: String)] {
        var items: [(label: String, value: String)] = []
        if resource.kind == .skill, !resource.skills.isEmpty {
            items.append((L10n.t("hub.plugins.installed.detail.skills"), resource.skills.map { "/skill:\($0)" }.joined(separator: ", ")))
        }
        if !resource.commands.isEmpty {
            items.append((L10n.t("hub.plugins.installed.detail.commands"), resource.commands.map { "/\($0)" }.joined(separator: ", ")))
        }
        if !resource.tools.isEmpty { items.append((L10n.t("hub.plugins.installed.detail.tools"), resource.tools.joined(separator: ", "))) }
        if !resource.events.isEmpty { items.append((L10n.t("hub.plugins.installed.detail.events"), resource.events.joined(separator: ", "))) }
        return items
    }

    private func sectionTitle(_ key: LocalizedStringKey) -> some View {
        Text(key)
            .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
            .foregroundColor(PickyHubTheme.Colors.textPrimary)
            .accessibilityAddTraits(.isHeader)
    }

    private func failureCard(_ error: String) -> some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
            HStack(spacing: 6) {
                Image(systemName: "exclamationmark.triangle.fill")
                    .pickyFont(size: 12, weight: .medium)
                    .foregroundColor(PickyHubTheme.Colors.danger)
                    .accessibilityHidden(true)
                Text("hub.plugins.installed.detail.failed.title")
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.danger)
            }
            Text(verbatim: error)
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular, design: .monospaced)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                .fixedSize(horizontal: false, vertical: true)
                .pickyHubSelectableText()
            Text("hub.plugins.installed.detail.failed.hint")
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(PickyHubTheme.Spacing.field)
        .frame(maxWidth: .infinity, alignment: .leading)
        .pickyHubCard(radius: PickyHubTheme.Radius.control, fill: PickyHubTheme.Colors.dangerTint, border: PickyHubTheme.Colors.danger.opacity(0.45))
        .accessibilityElement(children: .combine)
    }

    private func actionRow(_ resource: PickyPluginResource, row: PickyHubInstalledRow, status: PickyHubInstalledRowStatus) -> some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: PickyHubTheme.Spacing.related) {
                enabledToggle(resource, row: row, status: status)
                Spacer(minLength: PickyHubTheme.Spacing.related)
                buttons(resource, status: status)
            }
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
                enabledToggle(resource, row: row, status: status)
                HStack(spacing: PickyHubTheme.Spacing.related) { buttons(resource, status: status) }
            }
        }
    }

    @ViewBuilder
    private func enabledToggle(_ resource: PickyPluginResource, row: PickyHubInstalledRow, status: PickyHubInstalledRowStatus) -> some View {
        if row.canToggle {
            Toggle(isOn: Binding(
                get: { resource.enabled },
                set: { enabled in Task { await installed.setEnabled(enabled, for: resource) } }
            )) {
                Text("hub.plugins.installed.detail.enabled")
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
            }
            .toggleStyle(.pickySwitch(.hub, showsLabel: true))
            .disabled(status.isBusy)
            .help(Text("hub.plugins.installed.toggle.help"))
            .fixedSize()
        }
    }

    @ViewBuilder
    private func buttons(_ resource: PickyPluginResource, status: PickyHubInstalledRowStatus) -> some View {
        PickyHubButton(title: "hub.plugins.detail.done", role: .secondary) { modalHost.dismiss() }
            .fixedSize()
        if status.hasUpdate {
            PickyHubButton(title: "hub.plugins.card.update", role: .secondary, isBusy: status.isBusy) { onUpdate(resource) }
                .fixedSize()
        }
        // A subagent skill is part of the feature; its switch turns it off and nothing here deletes it.
        let removal: PickyPluginResource.Removal = PickyHubInstalledPresentation.isSubagentSkill(resource) ? .none : resource.removal
        switch removal {
        case .package:
            PickyHubButton(title: "hub.plugins.card.remove", role: .danger, isEnabled: !status.isBusy) { onRemove(resource) }
                .fixedSize()
        case .trash:
            PickyHubButton(title: "hub.plugins.installed.action.trash", role: .danger, isEnabled: !status.isBusy) { onTrash(resource) }
                .fixedSize()
        case .none:
            EmptyView()
        }
        if resource.enabled, resource.loadError != nil {
            PickyHubButton(title: "hub.plugins.installed.action.reload", role: .primary) { installed.reloadPlugins() }
                .fixedSize()
        }
    }
}
