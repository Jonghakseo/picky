//
//  PickyHubInstalledResourcesSection.swift
//  Picky
//
//  The installed list on the Extensions and Skills tabs, grouped by where
//  each resource comes from, and the read-only list a project folder adds.
//  Rows switch a resource on or off; the ⋯ menu holds the rest.
//

import AppKit
import SwiftUI

/// What a row offers, wired by the Plugins page so modal presentation stays there.
struct PickyHubInstalledRowActions {
    var catalogDetail: (PickyHubPluginItem) -> Void
    var catalogRemove: (PickyHubPluginItem) -> Void
    var catalogUpdate: (PickyHubPluginItem) -> Void
    var catalogSetup: (PickyHubPluginItem) -> Void
    var catalogRemoveDuplicates: (PickyHubPluginItem) -> Void
    var viewCronJobs: () -> Void
    var openSubagentRoles: () -> Void = {}
    var resourceDetail: (PickyPluginResource) -> Void
    var resourceUpdate: (PickyPluginResource) -> Void
    var resourceRemove: (PickyPluginResource) -> Void
    var resourceTrash: (PickyPluginResource) -> Void
}

/// The installed list of one tab.
struct PickyHubInstalledResourcesSection: View {
    let kind: PickyPluginResourceKind
    @ObservedObject var catalog: PickyHubPluginCatalogViewModel
    /// Owned by the page, which expands a group before scrolling to a problem in it.
    @Binding var collapsedGroups: Set<String>
    let actions: PickyHubInstalledRowActions

    private var installed: PickyHubInstalledResourcesViewModel? { catalog.installed }

    private var allGroups: [PickyHubInstalledGroup] {
        PickyHubInstalledPresentation.groups(
            kind: kind, resources: installed?.resources ?? [], catalogItems: catalog.items,
            agentDir: installed?.agentDir, query: "", subagents: catalog.subagents?.state
        )
    }

    var groups: [PickyHubInstalledGroup] {
        PickyHubInstalledPresentation.groups(
            kind: kind, resources: installed?.resources ?? [], catalogItems: catalog.items,
            agentDir: installed?.agentDir, query: catalog.query, subagents: catalog.subagents?.state
        )
    }

    var body: some View {
        let visible = groups
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            header
            if let installed, installed.isLoading, !installed.hasLoaded {
                PickyHubLoadingRow(message: "hub.plugins.installed.loading")
            }
            if let installed, let loadError = installed.loadError {
                PickyHubInlineStatus(tone: .error, message: loadError, actionTitle: "hub.plugins.feedback.retry") {
                    Task { await installed.refresh() }
                }
            }
            if visible.isEmpty, installed?.hasLoaded == true, catalog.query.isEmpty {
                Text(kind == .skill ? "hub.plugins.installed.empty.skills" : "hub.plugins.installed.empty.extensions")
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
            }
            ForEach(visible) { group in
                PickyHubInstalledGroupCard(
                    title: title(for: group),
                    count: group.rows.count,
                    folderPath: folderPath(for: group),
                    note: note(for: group),
                    isCollapsed: collapsedGroups.contains(group.id) && catalog.query.isEmpty,
                    onToggleCollapsed: { toggleCollapsed(group.id) }
                ) {
                    if group.kind == .subagentSkills, let subagents = catalog.subagents, !subagents.isEnabled {
                        PickyHubSubagentsOffNotice { Task { await subagents.setEnabled(true) } }
                    }
                    ForEach(group.rows) { row in
                        PickyHubInstalledRowView(
                            row: row, status: status(for: row), menu: menu(for: row),
                            actionTitle: row.isSubagents ? L10n.t("hub.subagents.row.settings") : nil,
                            onAction: actions.openSubagentRoles
                        ) { enabled in
                            if row.isSubagents {
                                guard let subagents = catalog.subagents else { return }
                                Task { await subagents.setEnabled(enabled) }
                                return
                            }
                            guard let resource = row.resource, let installed else { return }
                            Task { await installed.setEnabled(enabled, for: resource) }
                        }
                        .id(PickyHubInstalledRowView.scrollID(row.id))
                    }
                }
            }
        }
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
            HStack(alignment: .center, spacing: PickyHubTheme.Spacing.related) {
                Text(kind == .skill ? "hub.plugins.installed.skills" : "hub.plugins.installed.extensions")
                    .pickyFont(size: PickyHubTheme.Typography.cardTitle, weight: .semibold)
                    .tracking(-0.5)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .accessibilityAddTraits(.isHeader)
                Text(L10n.t("hub.plugins.count", Int64(allGroups.reduce(0) { $0 + $1.rows.count })))
                    .pickyFont(size: PickyHubTheme.Typography.body, weight: .regular)
                    .monospacedDigit()
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                Spacer(minLength: PickyHubTheme.Spacing.related)
                if let agentDir = installed?.agentDir {
                    PickyHubTextLink(title: "hub.plugins.installed.openPiFolder") { PickyHubFileActions.open(agentDir) }
                }
            }
            Text("hub.plugins.installed.shared")
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private func title(for group: PickyHubInstalledGroup) -> String {
        switch group.kind {
        case .catalog: L10n.t("hub.plugins.installed.group.catalog")
        case .packages: L10n.t("hub.plugins.installed.group.packages")
        case .subagentSkills: L10n.t("hub.subagents.group.title")
        case .folder: L10n.t("hub.plugins.installed.group.folder")
        }
    }

    /// The skills that come with subagents say so while the feature is on; while it is off, the notice above them says what is wrong.
    private func note(for group: PickyHubInstalledGroup) -> String? {
        guard group.kind == .subagentSkills, catalog.subagents?.isEnabled != false else { return nil }
        return L10n.t("hub.subagents.group.installedWith")
    }

    private func folderPath(for group: PickyHubInstalledGroup) -> String? {
        if case .folder(let path) = group.kind { return path }
        return nil
    }

    private func toggleCollapsed(_ id: String) {
        if collapsedGroups.contains(id) { collapsedGroups.remove(id) } else { collapsedGroups.insert(id) }
    }

    func status(for row: PickyHubInstalledRow) -> PickyHubInstalledRowStatus {
        PickyHubInstalledRowStatus.make(row: row, catalog: catalog)
    }

    private func menu(for row: PickyHubInstalledRow) -> [PickyHubInstalledMenuEntry] {
        PickyHubInstalledMenuEntry.entries(for: row, status: status(for: row), catalog: catalog, actions: actions)
    }
}

/// Busy, state label, and messages for one row, from the catalog and the installed list.
struct PickyHubInstalledRowStatus: Equatable {
    enum Label: Equatable {
        case failed
        case shadowed
        case off
        case update
        case catalogState(String, PickyHubInlineStatusTone)
    }

    struct Message: Equatable {
        let tone: PickyHubInlineStatusTone
        let text: String
    }

    var isBusy = false
    /// The row belongs to a feature that is switched off, so it cannot be used whatever its own switch says.
    var isUnavailable = false
    var hasUpdate = false
    var label: Label?
    var messages: [Message] = []
    /// Which skill Pi uses instead, named the way the list shows it.
    var shadowText: String?

    @MainActor
    static func make(row: PickyHubInstalledRow, catalog: PickyHubPluginCatalogViewModel) -> PickyHubInstalledRowStatus {
        var status = PickyHubInstalledRowStatus()
        let installed = catalog.installed
        let resource = row.resource
        if row.isSubagents {
            status.isBusy = catalog.subagents?.isTogglingEnabled ?? false
            if let problem = catalog.subagents?.toggleProblem { status.messages.append(Message(tone: .error, text: problem.message)) }
        }
        if case .subagentSkill = row.origin { status.isUnavailable = catalog.subagents?.isEnabled == false }
        if let resource {
            status.isBusy = installed?.busyIDs.contains(resource.id) ?? false
            status.hasUpdate = resource.origin == .package && resource.scope == .user
                && catalog.curated.availableUpdateSources.contains(resource.source)
        }
        if let item = row.catalogItem {
            status.isBusy = status.isBusy || item.isBusy
            status.hasUpdate = item.hasUpdate
            if let explanation = item.statusExplanation {
                status.messages.append(Message(tone: item.statusTone, text: explanation))
            }
            if let progress = item.progressMessage {
                status.messages.append(Message(tone: .neutral, text: progress))
            } else if let error = item.errorMessage {
                status.messages.append(Message(tone: .error, text: error))
            } else if let success = item.successMessage {
                status.messages.append(Message(tone: .success, text: success))
            }
        } else if let resource {
            if let external = catalog.item(id: resource.id) {
                status.isBusy = status.isBusy || external.isBusy
                if let error = external.errorMessage { status.messages.append(Message(tone: .error, text: error)) }
            }
        }
        if let resource, let error = installed?.errorsByID[resource.id] {
            status.messages.append(Message(tone: .error, text: error))
        }
        if let shadow = resource?.shadowedBy {
            status.shadowText = L10n.t("hub.plugins.installed.shadowedBy", winnerName(shadow, catalog: catalog))
        }
        status.label = label(for: row, hasUpdate: status.hasUpdate)
        return status
    }

    /// "Picky recommended · Excalidraw" for a listed winner, else its abbreviated path.
    @MainActor
    private static func winnerName(_ shadow: PickyPluginResource.Shadow, catalog: PickyHubPluginCatalogViewModel) -> String {
        let resources = (catalog.installed?.resources ?? []) + (catalog.installed?.folderListing?.resources ?? [])
        guard let winner = resources.first(where: { shadow.path == $0.path || shadow.path.hasPrefix($0.path + "/") }) else {
            return PickyHubFileActions.abbreviated(shadow.path)
        }
        if let item = catalog.items.first(where: { $0.externalResourceID == nil && PickyHubInstalledPresentation.matches(winner, $0) }) {
            return "\(L10n.t("hub.plugins.installed.group.catalog")) · \(item.title)"
        }
        let group = winner.scope == .project ? "hub.plugins.folder.group"
            : winner.origin == .package ? "hub.plugins.installed.group.packages" : "hub.plugins.installed.group.folder"
        return "\(L10n.t(group)) · \(PickyHubInstalledPresentation.displayName(for: winner))"
    }

    private static func label(for row: PickyHubInstalledRow, hasUpdate: Bool) -> Label? {
        if case .subagents(let enabled) = row.origin { return enabled ? nil : .off }
        if let resource = row.resource {
            if resource.enabled, resource.loadError != nil { return .failed }
            if resource.enabled, resource.shadowedBy != nil { return .shadowed }
            if !resource.enabled { return .off }
        }
        if let item = row.catalogItem, item.statusExplanation != nil {
            return .catalogState(item.statusLabel, item.statusTone)
        }
        return hasUpdate ? .update : nil
    }
}

/// One item of a row's ⋯ menu.
struct PickyHubInstalledMenuEntry: Identifiable {
    let id: String
    let title: String
    let isDestructive: Bool
    let action: () -> Void

    @MainActor
    static func entries(
        for row: PickyHubInstalledRow,
        status: PickyHubInstalledRowStatus,
        catalog: PickyHubPluginCatalogViewModel,
        actions: PickyHubInstalledRowActions
    ) -> [PickyHubInstalledMenuEntry] {
        var entries: [PickyHubInstalledMenuEntry] = []
        func add(_ id: String, _ key: String, destructive: Bool = false, _ action: @escaping () -> Void) {
            entries.append(PickyHubInstalledMenuEntry(id: id, title: L10n.t(key), isDestructive: destructive, action: action))
        }
        let resource = row.resource
        switch row.origin {
        case .catalog(let item):
            add("detail", "hub.plugins.card.detail") { actions.catalogDetail(item) }
            if item.allowsBulkUpdate { add("update", "hub.plugins.card.update") { actions.catalogUpdate(item) } }
            if item.plugin.kind == .cron {
                add("cronJobs", "hub.plugins.card.viewJobs") { actions.viewCronJobs() }
                add("cronSetup", "hub.plugins.card.setupDaemon") { actions.catalogSetup(item) }
            }
            if item.canRemoveDuplicates { add("duplicates", "hub.plugins.duplicate.remove") { actions.catalogRemoveDuplicates(item) } }
            if let resource, resource.loadError != nil {
                add("reload", "hub.plugins.installed.action.reload") { catalog.installed?.reloadPlugins() }
            }
            if let resource { add("finder", "hub.plugins.installed.action.showInFinder") { PickyHubFileActions.reveal(resource.path) } }
            if item.canRemove { add("remove", "hub.plugins.card.remove", destructive: true) { actions.catalogRemove(item) } }
        case .subagents:
            break
        case .package, .local, .folder, .subagentSkill:
            guard let resource else { return entries }
            add("detail", "hub.plugins.card.detail") { actions.resourceDetail(resource) }
            if status.hasUpdate { add("update", "hub.plugins.card.update") { actions.resourceUpdate(resource) } }
            if resource.loadError != nil {
                add("reload", "hub.plugins.installed.action.reload") { catalog.installed?.reloadPlugins() }
            }
            add("finder", "hub.plugins.installed.action.showInFinder") { PickyHubFileActions.reveal(resource.path) }
            // A subagent skill is part of the feature: its switch turns it off, and nothing here deletes it.
            let removal: PickyPluginResource.Removal = row.origin == .subagentSkill ? .none : resource.removal
            switch removal {
            case .package: add("remove", "hub.plugins.card.remove", destructive: true) { actions.resourceRemove(resource) }
            case .trash: add("trash", "hub.plugins.installed.action.trash", destructive: true) { actions.resourceTrash(resource) }
            case .none: break
            }
        }
        return entries
    }
}

/// The ⋯ button of a Hub row and the menu it opens. `title` is its tooltip and accessibility name.
struct PickyHubEllipsisMenu<Items: View>: View {
    let title: String
    @ViewBuilder let items: () -> Items

    var body: some View {
        Menu {
            items()
        } label: {
            Image(systemName: "ellipsis")
                .pickyFont(size: 13, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .frame(width: PickyHubTheme.Control.minimumHeight, height: PickyHubTheme.Control.minimumHeight)
                .contentShape(Rectangle())
        }
        .menuStyle(.borderlessButton)
        .menuIndicator(.hidden)
        .fixedSize()
        .help(Text(verbatim: title))
        .accessibilityLabel(Text(verbatim: title))
    }
}

/// A rounded card with a collapsible header and divided rows, like the update list above the tabs.
struct PickyHubInstalledGroupCard<Rows: View>: View {
    let title: String
    let count: Int
    let folderPath: String?
    /// Plain words at the header's trailing edge, where a folder group shows its path.
    var note: String? = nil
    var isCollapsed = false
    var onToggleCollapsed: () -> Void = {}
    @ViewBuilder let rows: () -> Rows
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: PickyHubTheme.Spacing.related) {
                Button(action: onToggleCollapsed) {
                    HStack(spacing: PickyHubTheme.Spacing.related) {
                        Image(systemName: isCollapsed ? "chevron.right" : "chevron.down")
                            .pickyFont(size: 11, weight: .semibold)
                            .foregroundColor(PickyHubTheme.Colors.textTertiary)
                            .frame(width: 14)
                        Text(verbatim: title)
                            .pickyFont(size: PickyHubTheme.Typography.body, weight: .semibold)
                            .foregroundColor(PickyHubTheme.Colors.textPrimary)
                        Text(L10n.t("hub.plugins.count", Int64(count)))
                            .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                            .monospacedDigit()
                            .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        Spacer(minLength: 0)
                    }
                    .frame(minHeight: PickyHubTheme.Control.minimumHeight)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(Text(verbatim: "\(title), \(L10n.t("hub.plugins.count", Int64(count)))"))
                .accessibilityValue(Text(isCollapsed ? "hub.plugins.installed.group.collapsed" : "hub.plugins.installed.group.expanded"))
                if let folderPath {
                    Text(verbatim: PickyHubFileActions.abbreviated(folderPath))
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular, design: .monospaced)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                        .pickyHubSelectableText()
                    PickyHubTextLink(title: "hub.plugins.installed.group.open") { PickyHubFileActions.open(folderPath) }
                } else if let note {
                    Text(verbatim: note)
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        .lineLimit(1)
                }
            }
            .padding(.horizontal, PickyHubTheme.Spacing.cardInset)
            .padding(.vertical, DS.Spacing.space1)
            .frame(minHeight: 48)
            if !isCollapsed {
                rows()
            }
        }
        .clipShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.card, style: .continuous))
        .pickyHubCard()
        .animation(reduceMotion ? nil : PickyHubTheme.Motion.hover, value: isCollapsed)
        .accessibilityElement(children: .contain)
    }
}

struct PickyHubInstalledRowView: View {
    let row: PickyHubInstalledRow
    let status: PickyHubInstalledRowStatus
    let menu: [PickyHubInstalledMenuEntry]
    /// A button beside the switch for the one thing the row opens, such as the subagent roles.
    var actionTitle: String? = nil
    var onAction: () -> Void = {}
    var onToggle: (Bool) -> Void = { _ in }

    static func scrollID(_ rowID: String) -> String { "installed-row:\(rowID)" }
    @State private var isHovering = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Rectangle().fill(PickyHubTheme.Colors.borderSoft).frame(height: 1)
            HStack(alignment: .center, spacing: PickyHubTheme.Spacing.field) {
                iconTile
                VStack(alignment: .leading, spacing: 3) {
                    ViewThatFits(in: .horizontal) {
                        HStack(alignment: .firstTextBaseline, spacing: PickyHubTheme.Spacing.related) {
                            title.lineLimit(1)
                            version
                            requiredBadge
                            stateLabel
                        }
                        VStack(alignment: .leading, spacing: 4) {
                            HStack(alignment: .firstTextBaseline, spacing: PickyHubTheme.Spacing.related) {
                                title.fixedSize(horizontal: false, vertical: true)
                                version
                            }
                            HStack(spacing: PickyHubTheme.Spacing.related) {
                                requiredBadge
                                stateLabel
                            }
                        }
                    }
                    secondLine
                    requiredReason
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                trailing
            }
            .padding(.vertical, PickyHubTheme.Spacing.rowVertical)
            .padding(.horizontal, PickyHubTheme.Spacing.cardInset)
            if !status.messages.isEmpty {
                VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                    ForEach(Array(status.messages.enumerated()), id: \.offset) { _, message in
                        PickyHubInlineStatus(tone: message.tone, message: message.text)
                    }
                }
                .padding(.leading, PickyHubTheme.Spacing.cardInset + 34 + PickyHubTheme.Spacing.field)
                .padding(.trailing, PickyHubTheme.Spacing.cardInset)
                .padding(.bottom, PickyHubTheme.Spacing.rowVertical)
            }
        }
        .background(isHovering ? PickyHubTheme.Colors.navHighlight : Color.clear)
        .onHover { isHovering = $0 }
        .animation(reduceMotion ? nil : PickyHubTheme.Motion.hover, value: isHovering)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text(verbatim: row.title))
    }

    private var iconTile: some View {
        Image(systemName: row.systemImage)
            .pickyFont(size: 15, weight: .medium)
            .foregroundColor(PickyHubTheme.Colors.textSecondary)
            .frame(width: 34, height: 34)
            .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.nav, style: .continuous).fill(PickyHubTheme.Colors.canvas))
            .overlay(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.nav, style: .continuous).stroke(PickyHubTheme.Colors.borderSoft, lineWidth: 1))
            .opacity(appearsEnabled ? 1 : PickyHubTheme.Control.disabledOpacity)
            .accessibilityHidden(true)
    }

    private var title: some View {
        Text(verbatim: row.title)
            .pickyFont(size: PickyHubTheme.Typography.body, weight: .medium)
            .foregroundColor(appearsEnabled ? PickyHubTheme.Colors.textPrimary : PickyHubTheme.Colors.textSecondary)
    }

    private var appearsEnabled: Bool { row.isEnabled && !status.isUnavailable }

    @ViewBuilder private var version: some View {
        if let version = row.version {
            Text(verbatim: "v\(version)")
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                .monospacedDigit()
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .fixedSize()
                .pickyHubSelectableText()
        }
    }

    /// Cron: the badge next to the title and the line under the summary say why the row has no switch.
    @ViewBuilder private var requiredBadge: some View {
        if row.isRequiredByPicky {
            HStack(spacing: 4) {
                Image(systemName: "lock.fill")
                    .pickyFont(size: 9, weight: .medium) // design-token-exception: lock glyph sized to the 12pt caption beside it
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .accessibilityHidden(true)
                Text("hub.plugins.installed.required.badge")
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
            }
            .padding(.horizontal, 7) // design-token-exception: badge inset sized to the 12pt caption, between space1 and space2
            .padding(.vertical, 2) // design-token-exception: keeps the badge no taller than the title's line
            .background(Capsule().fill(PickyHubTheme.Colors.canvas))
            .overlay(Capsule().stroke(PickyHubTheme.Colors.border, lineWidth: 1))
            .fixedSize()
            .accessibilityElement(children: .combine)
        }
    }

    @ViewBuilder private var requiredReason: some View {
        if row.isRequiredByPicky {
            Text("hub.plugins.installed.required.reason")
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    @ViewBuilder private var stateLabel: some View {
        if let label = status.label {
            let spec = Self.spec(for: label)
            HStack(spacing: 4) {
                Image(systemName: spec.icon)
                    .pickyFont(size: 11, weight: .medium)
                    .foregroundColor(spec.color)
                    .accessibilityHidden(true)
                Text(verbatim: spec.text)
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
            }
            .fixedSize()
            .accessibilityElement(children: .combine)
        }
    }

    @ViewBuilder private var secondLine: some View {
        if let resource = row.resource, resource.enabled, let error = resource.loadError {
            Text(verbatim: error)
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular, design: .monospaced)
                .foregroundColor(PickyHubTheme.Colors.danger)
                .lineLimit(2)
                .pickyHubSelectableText()
        } else if let resource = row.resource, resource.enabled, let shadowText = status.shadowText {
            Text(verbatim: shadowText)
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .lineLimit(2)
                .truncationMode(.middle)
                .pickyHubSelectableText()
        } else if let summary = row.summary {
            Text(verbatim: summary)
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .lineLimit(1)
                .pickyHubSelectableText()
        }
    }

    private var trailing: some View {
        HStack(spacing: PickyHubTheme.Spacing.related) {
            if status.isBusy {
                ProgressView()
                    .controlSize(.small)
                    .accessibilityLabel(Text("hub.plugins.detail.actionInProgress"))
            } else if row.canToggle {
                if let actionTitle {
                    PickyHubButton(title: actionTitle, role: .secondary, systemImage: "slider.horizontal.3", titleIsLiteral: true, action: onAction)
                }
                Toggle("", isOn: Binding(get: { row.isEnabled }, set: onToggle))
                    .labelsHidden()
                    .toggleStyle(.pickySwitch(.hub))
                    .controlSize(.small)
                    .help(Text("hub.plugins.installed.toggle.help"))
                    .accessibilityLabel(Text(L10n.t("hub.plugins.installed.toggle.accessibility", row.title)))
            }
            if !menu.isEmpty {
                PickyHubEllipsisMenu(title: L10n.t("hub.plugins.installed.more", row.title)) {
                    ForEach(menu) { entry in
                        Button(role: entry.isDestructive ? .destructive : nil, action: entry.action) {
                            Text(verbatim: entry.title)
                        }
                    }
                }
            }
        }
    }

    private static func spec(for label: PickyHubInstalledRowStatus.Label) -> (icon: String, text: String, color: Color) {
        switch label {
        case .failed: ("exclamationmark.triangle.fill", L10n.t("hub.plugins.installed.state.failed"), PickyHubTheme.Colors.danger)
        case .shadowed: ("exclamationmark.circle", L10n.t("hub.plugins.installed.state.shadowed"), PickyHubTheme.Colors.warning)
        case .off: ("pause.circle", L10n.t("hub.plugins.installed.state.off"), PickyHubTheme.Colors.textTertiary)
        case .update: ("arrow.down.circle", L10n.t("status.extensions.state.outdated"), PickyHubTheme.Colors.action)
        case .catalogState(let text, let tone):
            switch tone {
            case .error: ("exclamationmark.triangle.fill", text, PickyHubTheme.Colors.danger)
            case .warning: ("exclamationmark.circle", text, PickyHubTheme.Colors.warning)
            case .success: ("checkmark.circle.fill", text, PickyHubTheme.Colors.success)
            case .neutral: ("info.circle", text, PickyHubTheme.Colors.textTertiary)
            }
        }
    }
}

/// The read-only list one project folder adds, with a picker among folders that have any.
struct PickyHubFolderResourcesSection: View {
    let kind: PickyPluginResourceKind
    @ObservedObject var installed: PickyHubInstalledResourcesViewModel
    let query: String
    let folderChoices: [String]
    let menu: (PickyHubInstalledRow) -> [PickyHubInstalledMenuEntry]

    var rows: [PickyHubInstalledRow] {
        PickyHubInstalledPresentation.folderRows(kind: kind, resources: installed.folderListing?.resources ?? [], query: query)
    }

    var body: some View {
        let rows = rows
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                Text(kind == .skill ? "hub.plugins.folder.title.skills" : "hub.plugins.folder.title.extensions")
                    .pickyFont(size: PickyHubTheme.Typography.cardTitle, weight: .semibold)
                    .tracking(-0.5)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .accessibilityAddTraits(.isHeader)
                Text("hub.plugins.folder.description")
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
                HStack(spacing: PickyHubTheme.Spacing.related) {
                    Text("hub.plugins.folder.picker")
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    PickyHubMenuPicker(
                        title: L10n.t("hub.plugins.folder.picker"),
                        selection: Binding(
                            get: { installed.selectedFolder ?? folderChoices.first ?? "" },
                            set: { folder in Task { await installed.selectFolder(folder) } }
                        ),
                        options: folderChoices.map { PickyNativeMenuOption(value: $0, title: PickyHubFileActions.abbreviated($0)) }
                    )
                    .frame(maxWidth: 280)
                }
                .padding(.top, PickyHubTheme.Spacing.related)
            }
            if rows.isEmpty {
                Text(kind == .skill ? "hub.plugins.folder.empty.skills" : "hub.plugins.folder.empty.extensions")
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
            } else {
                ForEach(groupedRows(rows), id: \.path) { group in
                    PickyHubInstalledGroupCard(title: relativeTitle(group.path), count: group.rows.count, folderPath: nil) {
                        ForEach(group.rows) { row in
                            PickyHubInstalledRowView(row: row, status: PickyHubInstalledRowStatus(), menu: menu(row))
                        }
                    }
                }
            }
        }
    }

    private func groupedRows(_ rows: [PickyHubInstalledRow]) -> [(path: String, rows: [PickyHubInstalledRow])] {
        let grouped = Dictionary(grouping: rows) { $0.resource?.baseDir ?? (($0.resource?.path ?? "") as NSString).deletingLastPathComponent }
        return grouped.keys.sorted().map { (path: $0, rows: grouped[$0] ?? []) }
    }

    /// `.agents/skills` inside the chosen folder, or the abbreviated path for a parent folder's copy.
    private func relativeTitle(_ path: String) -> String {
        guard let folder = installed.folderListing?.path else { return PickyHubFileActions.abbreviated(path) }
        let prefix = folder.hasSuffix("/") ? folder : folder + "/"
        return path.hasPrefix(prefix) ? String(path.dropFirst(prefix.count)) : PickyHubFileActions.abbreviated(path)
    }
}

/// Finder and path display helpers. Effects are skipped outside the running app.
enum PickyHubFileActions {
    static func reveal(_ path: String) {
        guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return }
        NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: path)])
    }

    static func open(_ path: String) {
        guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return }
        NSWorkspace.shared.open(URL(fileURLWithPath: path, isDirectory: true))
    }

    static func abbreviated(_ path: String) -> String {
        (path as NSString).abbreviatingWithTildeInPath
    }
}

/// Above the subagent skills while the feature is off: they cannot be used, and one action turns it back on.
struct PickyHubSubagentsOffNotice: View {
    let onTurnOn: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Rectangle().fill(PickyHubTheme.Colors.borderSoft).frame(height: 1)
            HStack(spacing: PickyHubTheme.Spacing.related) {
                PickyHubInlineStatus(tone: .warning, message: L10n.t("hub.subagents.group.off"))
                Spacer(minLength: 0)
                PickyHubTextLink(title: "hub.subagents.group.turnOn", action: onTurnOn)
            }
            .padding(.vertical, PickyHubTheme.Spacing.rowVertical)
            .padding(.horizontal, PickyHubTheme.Spacing.cardInset)
        }
    }
}
