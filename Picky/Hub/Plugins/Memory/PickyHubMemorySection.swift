//
//  PickyHubMemorySection.swift
//  Picky
//
//  Memory tab of the Hub Plugins page. Memory Layer must be installed (0.6.0
//  or later) before memories can be edited here; until then the tab offers
//  the install or update in place, like the Schedule page does for Cron.
//

import SwiftUI

/// Installs older than this predate the memory/cron safety cutover
/// (agentd/src/domain/curated-package-safety.ts) and do not share the file format safely.
let pickyMemoryLayerMinimumVersion = "0.6.0"

enum PickyMemoryLayerAvailability: Equatable {
    case notInstalled
    case outdated(installed: String)
    case ready

    static func of(_ item: PickyHubPluginItem) -> PickyMemoryLayerAvailability {
        of(isInstalled: item.isInstalled, installedVersion: item.installedVersion)
    }

    /// An unknown version counts as current: the catalog blocks installing older releases.
    static func of(isInstalled: Bool, installedVersion: String?) -> PickyMemoryLayerAvailability {
        guard isInstalled else { return .notInstalled }
        if let installedVersion,
           installedVersion.compare(pickyMemoryLayerMinimumVersion, options: .numeric) == .orderedAscending {
            return .outdated(installed: installedVersion)
        }
        return .ready
    }
}

struct PickyHubMemorySection: View {
    static let pluginID = "memory-layer"

    @ObservedObject var model: PickyHubMemoryViewModel
    /// Held, not observed: only the cleanup card and its dialog redraw when cleanup state changes.
    let dreaming: PickyHubMemoryDreamingViewModel
    @ObservedObject var catalog: PickyHubPluginCatalogViewModel
    /// Held, not observed: observing the host re-rendered every memory row each time a dialog
    /// opened or closed, which made the dialogs lag with a long list.
    let modalHost: PickyHubModalHost
    @FocusState private var searchFocused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.group) {
            Text("hub.memory.intro")
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
                .pickyHubSelectableText()

            if let plugin = catalog.item(id: Self.pluginID) {
                switch PickyMemoryLayerAvailability.of(plugin) {
                case .notInstalled:
                    installation(plugin, outdatedVersion: nil)
                case .outdated(let version):
                    installation(plugin, outdatedVersion: version)
                case .ready:
                    installedContent
                }
            } else {
                PickyHubLoadingRow(message: "hub.memory.loading")
            }
        }
        // Agents write memories during their turns, so reload whenever the tab appears.
        .task { await model.refresh() }
    }

    // MARK: Install gate

    /// One card: what the tab needs, why, and the button. The plugin name appears once.
    private func installation(_ plugin: PickyHubPluginItem, outdatedVersion: String?) -> some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            PickyHubEmptyState(
                systemImage: outdatedVersion == nil ? "brain" : "arrow.down.circle",
                literalTitle: L10n.t(outdatedVersion == nil ? "hub.memory.install.title" : "hub.memory.update.title"),
                literalMessage: installMessage(outdatedVersion: outdatedVersion),
                literalActionTitle: L10n.t(buttonTitle(plugin: plugin, outdated: outdatedVersion != nil)),
                actionIsBusy: plugin.isBusy,
                actionIsEnabled: !plugin.isBusy && (outdatedVersion != nil || plugin.canInstall),
                action: { if outdatedVersion != nil { catalog.update(plugin) } else { catalog.install(plugin) } }
            )
            if let error = plugin.errorMessage {
                PickyHubInlineStatus(tone: .error, message: error)
            }
        }
    }

    private func installMessage(outdatedVersion: String?) -> String {
        if let outdatedVersion { return L10n.t("hub.memory.update.message", outdatedVersion) }
        let message = L10n.t("hub.memory.install.message")
        guard let count = model.snapshot?.entries.count, count > 0 else { return message }
        return message + "\n" + L10n.t("hub.memory.install.existing", count)
    }

    private func buttonTitle(plugin: PickyHubPluginItem, outdated: Bool) -> String {
        if outdated { return "hub.plugins.card.update" }
        return plugin.errorMessage == nil ? "hub.plugins.card.install" : "hub.memory.install.retry"
    }

    // MARK: Installed

    @ViewBuilder private var installedContent: some View {
        PickyHubMemoryDreamingCard(model: dreaming, onReview: presentReview, onShowApplied: presentApplied)
            .task {
                dreaming.onMemoriesChanged = { [weak model] in await model?.refresh() }
                await dreaming.observe()
            }

        toolbar

        if let loadError = model.loadError {
            PickyHubInlineStatus(tone: .error, message: L10n.t("hub.memory.loadError", loadError), actionTitle: "hub.plugins.feedback.retry") {
                Task { await model.refresh() }
            }
        }
        if let unreadable = model.snapshot?.readErrors, !unreadable.isEmpty {
            PickyHubInlineStatus(tone: .warning, message: L10n.t("hub.memory.readErrors", unreadable.joined(separator: ", ")))
        }
        if let feedback = model.feedback {
            PickyHubInlineStatus(tone: feedback.isError ? .error : .success, message: feedback.message)
        }

        if let snapshot = model.snapshot {
            let groups = model.groups
            if snapshot.entries.isEmpty {
                PickyHubEmptyState(
                    systemImage: "brain",
                    title: "hub.memory.empty.title",
                    message: "hub.memory.empty.message",
                    actionTitle: "hub.memory.add",
                    actionSystemImage: "plus",
                    action: { presentEditor(for: nil) }
                )
            } else if groups.isEmpty {
                PickyHubEmptyState(
                    systemImage: "magnifyingglass",
                    title: "hub.memory.noResults.title",
                    message: "hub.memory.noResults.message",
                    actionTitle: "hub.plugins.empty.clear",
                    action: clearFilters
                )
            } else {
                ForEach(groups) { group in
                    PickyHubMemoryGroupView(group: group) { presentDetail(for: $0) }
                }
                Text("hub.memory.agentNote")
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        } else if model.loadError == nil {
            PickyHubLoadingRow(message: "hub.memory.loading")
        }
    }

    private var toolbar: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            HStack(spacing: PickyHubTheme.Spacing.related) {
                HStack(spacing: PickyHubTheme.Spacing.related) {
                    Image(systemName: "magnifyingglass")
                        .pickyFont(size: 16, weight: .medium)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        .accessibilityHidden(true)
                    TextField("hub.memory.search", text: $model.query)
                        .textFieldStyle(.plain)
                        .pickyFont(size: PickyHubTheme.Typography.body, weight: .medium)
                        .foregroundColor(PickyHubTheme.Colors.textPrimary)
                        .focused($searchFocused)
                        .accessibilityLabel(Text("hub.memory.search"))
                }
                .pickyHubInputChrome(isFocused: searchFocused)
                PickyHubButton(title: "hub.memory.add", role: .primary, systemImage: "plus") { presentEditor(for: nil) }
                    .fixedSize()
            }
            HStack(spacing: PickyHubTheme.Spacing.field) {
                PickyHubMenuPicker(title: L10n.t("hub.memory.filter.scope"), selection: $model.scopeFilter, options: scopeOptions)
                    .fixedSize()
                PickyHubMenuPicker(title: L10n.t("hub.memory.filter.tier"), selection: $model.tierFilter, options: tierOptions)
                    .fixedSize()
                Spacer(minLength: 0)
                PickyHubButton(title: "hub.stats.refresh", role: .secondary, systemImage: "arrow.clockwise", isBusy: model.isLoading) {
                    Task { await model.refresh() }
                }
                .fixedSize()
            }
        }
    }

    private var scopeOptions: [PickyNativeMenuOption<PickyMemoryScopeFilter>] {
        let entries = model.snapshot?.entries ?? []
        var options = [
            PickyNativeMenuOption(value: PickyMemoryScopeFilter.all, title: L10n.t("hub.memory.filter.scope.all", entries.count)),
            PickyNativeMenuOption(value: .user, title: L10n.t("hub.memory.filter.scope.option", L10n.t("hub.memory.scope.user"), entries.filter { $0.scope == .user }.count)),
        ]
        for project in model.snapshot?.projects ?? [] {
            let count = entries.filter { $0.scope == .project && $0.projectId == project.projectId }.count
            options.append(PickyNativeMenuOption(value: .project(project.projectId), title: L10n.t("hub.memory.filter.scope.option", project.displayName, count)))
        }
        return options
    }

    private var tierOptions: [PickyNativeMenuOption<PickyMemoryTier?>] {
        [PickyNativeMenuOption(value: nil, title: L10n.t("hub.memory.filter.tier.all"))]
            + PickyMemoryTier.allCases.map { PickyNativeMenuOption(value: $0, title: $0.title) }
    }

    private func clearFilters() {
        model.query = ""
        model.scopeFilter = .all
        model.tierFilter = nil
    }

    // MARK: Dialogs

    private func presentDetail(for entry: PickyMemoryEntry) {
        modalHost.present(width: 560, accessibilityLabel: entry.title) {
            PickyHubMemoryDetailDialog(
                entry: entry,
                scopeName: model.displayName(forProject: entry.scope == .project ? entry.projectId : nil),
                filePath: model.snapshot.map { filePath(for: entry, baseDir: $0.baseDir) },
                onClose: { modalHost.dismiss() },
                onEdit: { presentEditor(for: entry) },
                onDelete: { presentDeleteConfirmation(for: entry) }
            )
        }
    }

    private func presentReview(_ proposal: PickyMemoryDreamProposal) {
        modalHost.present(width: 640, accessibilityLabel: L10n.t("hub.memory.dreaming.review.title")) {
            PickyHubMemoryDreamingReviewDialog(
                model: dreaming,
                proposal: proposal,
                displayName: { model.displayName(forProject: $0) },
                onClose: { modalHost.dismiss() }
            )
        }
    }

    private func presentApplied(_ undo: PickyMemoryDreamUndo) {
        modalHost.present(width: 640, accessibilityLabel: L10n.t("hub.memory.dreaming.applied.title")) {
            PickyHubMemoryDreamingAppliedDialog(
                model: dreaming,
                undo: undo,
                displayName: { model.displayName(forProject: $0) },
                onClose: { modalHost.dismiss() }
            )
        }
    }

    private func presentEditor(for entry: PickyMemoryEntry?) {
        let defaultProject: String? = {
            if case .project(let id) = model.scopeFilter { return id }
            return nil
        }()
        let draft = entry.map {
            PickyMemoryDraft(scope: $0.scope, projectId: $0.projectId, topic: $0.topic, title: $0.title, content: $0.content, tier: $0.tier)
        } ?? PickyMemoryDraft(scope: defaultProject == nil ? .user : .project, projectId: defaultProject, topic: "general", title: "", content: "", tier: .profile)
        modalHost.present(width: 560, accessibilityLabel: L10n.t(entry == nil ? "hub.memory.editor.addTitle" : "hub.memory.editor.editTitle")) {
            PickyHubMemoryEditorDialog(
                model: model,
                original: entry,
                draft: draft,
                projects: model.snapshot?.projects ?? [],
                onClose: { modalHost.dismiss() }
            )
        }
    }

    private func presentDeleteConfirmation(for entry: PickyMemoryEntry) {
        modalHost.present(width: 420, accessibilityLabel: L10n.t("hub.memory.delete.title")) {
            PickyHubConfirmDialog(
                title: L10n.t("hub.memory.delete.title"),
                message: L10n.t("hub.memory.delete.message", entry.title),
                confirmTitle: "hub.plugins.card.remove",
                onCancel: { modalHost.dismiss() },
                onConfirm: {
                    modalHost.dismiss()
                    Task { await model.delete(entry) }
                }
            )
        }
    }

    private func filePath(for entry: PickyMemoryEntry, baseDir: String) -> String {
        let directory = entry.scope == .project ? "projects/\(entry.projectId ?? "")" : "user"
        let path = "\(baseDir)/\(directory)/\(entry.topic).md"
        let home = NSHomeDirectory()
        return path.hasPrefix(home + "/") ? "~" + path.dropFirst(home.count) : path
    }
}

extension PickyMemoryTier {
    var title: String {
        switch self {
        case .profile: L10n.t("hub.memory.tier.profile")
        case .log: L10n.t("hub.memory.tier.log")
        case .note: L10n.t("hub.memory.tier.note")
        }
    }
}

// MARK: - List

private struct PickyHubMemoryGroupView: View {
    let group: PickyMemoryGroup
    let onOpen: (PickyMemoryEntry) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
            HStack(alignment: .firstTextBaseline, spacing: PickyHubTheme.Spacing.related) {
                Text(verbatim: title)
                    .pickyFont(size: PickyHubTheme.Typography.cardTitle, weight: .semibold)
                    .tracking(-0.5)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .lineLimit(1)
                    .accessibilityAddTraits(.isHeader)
                Text(caption)
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .lineLimit(1)
                Spacer(minLength: PickyHubTheme.Spacing.related)
                Text(verbatim: L10n.t("hub.memory.count", group.entries.count))
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .monospacedDigit()
            }
            // Lazy so a long list only builds the rows near the viewport.
            LazyVStack(spacing: 0) {
                ForEach(Array(group.entries.enumerated()), id: \.offset) { index, entry in
                    if index > 0 {
                        Rectangle().fill(PickyHubTheme.Colors.borderSoft).frame(height: 1)
                    }
                    PickyHubMemoryRow(entry: entry) { onOpen(entry) }
                }
            }
            .pickyHubCard(fill: PickyHubTheme.Colors.canvas)
            .clipShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.card, style: .continuous))
        }
    }

    private var title: String {
        switch group.kind {
        case .user: L10n.t("hub.memory.scope.user")
        case .project(let project): project.displayName
        }
    }

    private var caption: LocalizedStringKey {
        switch group.kind {
        case .user: "hub.memory.scope.user.caption"
        case .project: "hub.memory.scope.project.caption"
        }
    }
}

private struct PickyHubMemoryRow: View {
    let entry: PickyMemoryEntry
    let onOpen: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var isHovering = false
    @FocusState private var isFocused: Bool

    var body: some View {
        Button(action: onOpen) {
            HStack(alignment: .top, spacing: PickyHubTheme.Spacing.field) {
                VStack(alignment: .leading, spacing: DS.Spacing.space1) {
                    HStack(spacing: PickyHubTheme.Spacing.related) {
                        Text(verbatim: entry.title)
                            .pickyFont(size: PickyHubTheme.Typography.body, weight: .semibold)
                            .foregroundColor(PickyHubTheme.Colors.textPrimary)
                            .lineLimit(1)
                        PickyHubMemoryTierBadge(tier: entry.tier)
                    }
                    Text(verbatim: entry.content)
                        .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textSecondary)
                        .lineLimit(1)
                    Text(verbatim: entry.topic)
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        .lineLimit(1)
                }
                Spacer(minLength: 0)
                Image(systemName: "chevron.right")
                    .pickyFont(size: 11, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .padding(.top, DS.Spacing.space1)
                    .accessibilityHidden(true)
            }
            .padding(.horizontal, PickyHubTheme.Spacing.rowHorizontal)
            .padding(.vertical, PickyHubTheme.Spacing.rowVertical)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(isHovering ? PickyHubTheme.Colors.navHighlight.opacity(0.6) : Color.clear)
            .contentShape(Rectangle())
        }
        .buttonStyle(PickyHubPressStyle())
        .focused($isFocused)
        .pickyHubFocusRing(isFocused: isFocused, cornerRadius: PickyHubTheme.Radius.control)
        .onHover { isHovering = $0 }
        .animation(reduceMotion ? nil : PickyHubTheme.Motion.hover, value: isHovering)
        .help(Text(verbatim: entry.title))
        .accessibilityLabel(Text(verbatim: "\(entry.title), \(entry.tier.title)"))
        .accessibilityHint(Text("hub.memory.row.accessibilityHint"))
    }
}

struct PickyHubMemoryTierBadge: View {
    let tier: PickyMemoryTier

    var body: some View {
        let isCore = tier == .profile
        Text(verbatim: tier.title)
            .pickyFont(size: 11, weight: .semibold)
            .foregroundColor(isCore ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.badgeText)
            .padding(.horizontal, DS.Spacing.space2)
            .padding(.vertical, DS.Spacing.space1 / 2)
            .background(Capsule().fill(isCore ? PickyHubTheme.Colors.actionTint : PickyHubTheme.Colors.navHighlight))
            .overlay(Capsule().strokeBorder(isCore ? PickyHubTheme.Colors.action.opacity(0.3) : PickyHubTheme.Colors.border, lineWidth: 1))
            .clipShape(Capsule())
            .fixedSize()
    }
}

// MARK: - Detail

struct PickyHubMemoryDetailDialog: View {
    let entry: PickyMemoryEntry
    let scopeName: String
    let filePath: String?
    let onClose: () -> Void
    let onEdit: () -> Void
    let onDelete: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            PickyHubModalHeader(meta: "\(scopeName) · \(entry.topic)", title: entry.title, onClose: onClose)
            HStack(spacing: PickyHubTheme.Spacing.related) {
                PickyHubMemoryTierBadge(tier: entry.tier)
                Text("hub.memory.tier.hint.short")
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
            }
            ScrollView {
                Text(verbatim: entry.content)
                    .pickyFont(size: PickyHubTheme.Typography.body, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .lineSpacing(3)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .pickyHubSelectableText()
                    .padding(PickyHubTheme.Spacing.field)
            }
            .frame(maxHeight: 320)
            .fixedSize(horizontal: false, vertical: true)
            .pickyHubCard(radius: PickyHubTheme.Radius.control)
            if let filePath {
                Text(verbatim: filePath)
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular, design: .monospaced)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .lineLimit(1)
                    .truncationMode(.middle)
                    .pickyHubSelectableText()
            }
            HStack(spacing: PickyHubTheme.Spacing.related) {
                PickyHubButton(title: "hub.plugins.card.remove", role: .danger, systemImage: "trash", action: onDelete)
                Spacer(minLength: 0)
                PickyHubButton(title: "hub.memory.edit", role: .secondary, systemImage: "pencil", action: onEdit)
            }
        }
        .padding(PickyHubTheme.Spacing.cardInset)
    }
}

// MARK: - Editor

struct PickyHubMemoryEditorDialog: View {
    @ObservedObject var model: PickyHubMemoryViewModel
    let original: PickyMemoryEntry?
    @State var draft: PickyMemoryDraft
    let projects: [PickyMemoryProject]
    let onClose: () -> Void
    @State private var error: String?
    @State private var isSaving = false
    @FocusState private var focusedField: Field?

    private enum Field: Hashable { case title, content, topic }

    init(model: PickyHubMemoryViewModel, original: PickyMemoryEntry?, draft: PickyMemoryDraft, projects: [PickyMemoryProject], onClose: @escaping () -> Void) {
        self.model = model
        self.original = original
        _draft = State(initialValue: draft)
        self.projects = projects
        self.onClose = onClose
    }

    private var canSave: Bool {
        !draft.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && !draft.content.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && !isSaving
    }

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            PickyHubModalHeader(title: L10n.t(original == nil ? "hub.memory.editor.addTitle" : "hub.memory.editor.editTitle"), onClose: onClose)

            field("hub.memory.editor.title") {
                TextField("", text: $draft.title)
                    .textFieldStyle(.plain)
                    .pickyFont(size: PickyHubTheme.Typography.body, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .focused($focusedField, equals: .title)
                    .accessibilityLabel(Text("hub.memory.editor.title"))
                    .pickyHubInputChrome(isFocused: focusedField == .title)
            }

            field("hub.memory.editor.content") {
                ZStack(alignment: .topLeading) {
                    if draft.content.isEmpty {
                        Text("hub.memory.editor.content.placeholder")
                            .pickyFont(size: PickyHubTheme.Typography.body, weight: .regular)
                            .foregroundColor(PickyHubTheme.Colors.textTertiary)
                            .padding(.horizontal, 5) // design-token-exception: TextEditor's NSTextView line fragment padding, so the placeholder sits where typed text starts
                            .allowsHitTesting(false)
                    }
                    TextEditor(text: $draft.content)
                        .pickyFont(size: PickyHubTheme.Typography.body, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textPrimary)
                        .scrollContentBackground(.hidden)
                        .focused($focusedField, equals: .content)
                        .accessibilityLabel(Text("hub.memory.editor.content"))
                }
                .padding(PickyHubTheme.Spacing.related)
                .frame(minHeight: 110, maxHeight: 220)
                .pickyHubCard(radius: PickyHubTheme.Radius.control, fill: PickyHubTheme.Colors.canvas)
                .pickyHubFocusRing(isFocused: focusedField == .content, cornerRadius: PickyHubTheme.Radius.control)
            }

            HStack(alignment: .top, spacing: PickyHubTheme.Spacing.group) {
                field("hub.memory.editor.scope") {
                    PickyHubMenuPicker(title: L10n.t("hub.memory.editor.scope"), selection: scopeSelection, options: scopeOptions)
                        .fixedSize()
                }
                field("hub.memory.editor.tier") {
                    PickyHubMenuPicker(title: L10n.t("hub.memory.editor.tier"), selection: $draft.tier, options: PickyMemoryTier.allCases.map { PickyNativeMenuOption(value: $0, title: $0.title) })
                        .fixedSize()
                }
                Spacer(minLength: 0)
            }
            Text("hub.memory.tier.hint")
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .fixedSize(horizontal: false, vertical: true)

            field("hub.memory.editor.topic") {
                TextField("", text: $draft.topic, prompt: Text(verbatim: "general"))
                    .textFieldStyle(.plain)
                    .pickyFont(size: PickyHubTheme.Typography.body, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .focused($focusedField, equals: .topic)
                    .accessibilityLabel(Text("hub.memory.editor.topic"))
                    .frame(maxWidth: PickyHubTheme.Control.maximumFieldWidth)
                    .pickyHubInputChrome(isFocused: focusedField == .topic)
                    .frame(maxWidth: PickyHubTheme.Control.maximumFieldWidth, alignment: .leading)
                Text("hub.memory.editor.topic.hint")
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .fixedSize(horizontal: false, vertical: true)
            }

            if let error {
                PickyHubInlineStatus(tone: .error, message: error)
            }

            HStack(spacing: PickyHubTheme.Spacing.related) {
                Spacer(minLength: 0)
                PickyHubButton(title: "common.cancel", role: .secondary, isEnabled: !isSaving, action: onClose)
                PickyHubButton(title: "hub.memory.editor.save", role: .primary, isBusy: isSaving, isEnabled: canSave, action: submit)
            }
        }
        .padding(PickyHubTheme.Spacing.cardInset)
        .onAppear { focusedField = original == nil ? .title : .content }
    }

    /// `nil` is every project; otherwise one project ID.
    private var scopeSelection: Binding<String?> {
        Binding(
            get: { draft.scope == .project ? draft.projectId : nil },
            set: { projectID in
                draft.scope = projectID == nil ? .user : .project
                draft.projectId = projectID
            }
        )
    }

    private var scopeOptions: [PickyNativeMenuOption<String?>] {
        var options = [PickyNativeMenuOption<String?>(value: nil, title: L10n.t("hub.memory.editor.scope.user"))]
        options += projects.map { PickyNativeMenuOption(value: $0.projectId, title: L10n.t("hub.memory.editor.scope.project", $0.displayName)) }
        // An entry from a project the list no longer reports keeps its own option.
        if draft.scope == .project, let projectID = draft.projectId, !projects.contains(where: { $0.projectId == projectID }) {
            options.append(PickyNativeMenuOption(value: projectID, title: L10n.t("hub.memory.editor.scope.project", projectID)))
        }
        return options
    }

    private func field<Content: View>(_ title: LocalizedStringKey, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title)
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
            content()
        }
    }

    private func submit() {
        guard canSave else { return }
        error = nil
        isSaving = true
        Task {
            let failure = await model.save(draft, replacing: original)
            isSaving = false
            if let failure {
                error = failure
            } else {
                onClose()
            }
        }
    }
}
