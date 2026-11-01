//
//  PickyHubPluginsPage.swift
//  Picky
//

import AppKit
import SwiftUI

struct PickyHubPluginsPage: View {
    let dependencies: PickyHubDependencies
    @ObservedObject private var catalog: PickyHubPluginCatalogViewModel
    @EnvironmentObject private var modalHost: PickyHubModalHost
    @Environment(\.pickyHubContentWidth) private var contentWidth
    @Environment(\.pickyAppFontScale) private var fontScale
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @FocusState private var searchFocused: Bool
    @FocusState private var focusedPluginControl: String?
    @State private var commandFMonitor: Any?
    @State private var section: Section = .extensions
    /// Project folders worth listing at the bottom of a tab: ones whose files add Pi resources.
    @State private var folderChoices: [String] = []
    @StateObject private var mcpServers: PickyHubMcpServersViewModel
    @StateObject private var connectors: PickyHubConnectorsViewModel
    @StateObject private var memory: PickyHubMemoryViewModel
    @StateObject private var memoryDreaming: PickyHubMemoryDreamingViewModel

    /// Extensions and skills: recommended catalog cards, then everything installed, then what one
    /// project folder adds. MCP servers come from Pi's `mcp.json`.
    private enum Section: CaseIterable {
        case services
        case extensions
        case skills
        case mcpServers
        case memory

        var titleKey: LocalizedStringKey {
            switch self {
            case .services: "hub.plugins.section.services"
            case .extensions: "hub.plugins.section.extensions"
            case .skills: "hub.plugins.section.skills"
            case .mcpServers: "hub.plugins.section.mcp"
            case .memory: "hub.plugins.section.memory"
            }
        }

        var resourceKind: PickyCuratedPlugin.ResourceKind? {
            switch self {
            case .extensions: .extension
            case .skills: .skill
            case .services, .mcpServers, .memory: nil
            }
        }

        var installedKind: PickyPluginResourceKind? {
            switch self {
            case .extensions: .extension
            case .skills: .skill
            case .services, .mcpServers, .memory: nil
            }
        }
    }

    init(dependencies: PickyHubDependencies) {
        self.dependencies = dependencies
        _catalog = ObservedObject(wrappedValue: dependencies.pluginCatalog)
        _mcpServers = StateObject(wrappedValue: PickyHubMcpServersViewModel(client: dependencies.agentClient))
        _connectors = StateObject(wrappedValue: PickyHubConnectorsViewModel(client: dependencies.agentClient))
        _memory = StateObject(wrappedValue: PickyHubMemoryViewModel(client: dependencies.agentClient))
        _memoryDreaming = StateObject(wrappedValue: PickyHubMemoryDreamingViewModel(client: dependencies.agentClient))
    }

    private var gridColumns: [GridItem] {
        Array(
            repeating: GridItem(.flexible(), spacing: PickyHubTheme.Spacing.field),
            count: PickyHubGridPolicy.columnCount(for: contentWidth, minimumCardWidth: PickyHubTheme.Layout.cardMinWidth * fontScale, spacing: PickyHubTheme.Spacing.field)
        )
    }

    private var isSearching: Bool {
        !catalog.query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    var body: some View {
        PickyHubPageScroll(page: .plugins) {
            ScrollViewReader { proxy in
                VStack(alignment: .leading, spacing: 0) {
                    PickyHubPageHeader(title: PickyHubPage.plugins.titleKey, subtitle: "hub.page.plugins.subtitle")

                    PickyHubPluginReloadBanner(
                        controller: dependencies.pluginReloadController,
                        onRetry: retryApplyingChanges
                    )
                    .padding(.bottom, dependencies.pluginReloadController.needsAttention ? PickyHubTheme.Spacing.field : 0)

                    if !catalog.recommendationChanges.isEmpty {
                        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
                            ForEach(catalog.recommendationChanges) { change in
                                PickyHubPluginRecommendationCard(
                                    change: change,
                                    onInstall: { catalog.installReplacement(for: change.id) },
                                    onRemove: { presentRecommendationRemoval(change) },
                                    onKeepUsing: { catalog.keepUsing(change.id) },
                                    onReplacementDetail: {
                                        guard let replacement = change.replacement else { return }
                                        presentDetail(
                                            for: replacement,
                                            restoreControl: PickyHubPluginRecommendationCard.primaryControlID(for: change.id)
                                        )
                                    },
                                    focusedControl: $focusedPluginControl
                                )
                            }
                        }
                        .padding(.bottom, PickyHubTheme.Spacing.group)
                    }

                    if let updates = catalog.updatesSection {
                        PickyHubPluginUpdatesSection(
                            updates: updates,
                            onUpdateAll: { catalog.updateAll() },
                            onUpdate: { update($0) }
                        )
                        .padding(.bottom, PickyHubTheme.Spacing.group)
                    }

                    sectionPicker
                        .padding(.bottom, PickyHubTheme.Spacing.field)

                    if let kind = section.installedKind {
                        pluginsSection(kind, scrollProxy: proxy)
                    } else if section == .services {
                        PickyHubConnectorsSection(
                            model: connectors,
                            onUseExample: useExample,
                            onAddMcpServer: addMcpServer
                        )
                    } else if section == .memory {
                        PickyHubMemorySection(model: memory, dreaming: memoryDreaming, catalog: catalog, modalHost: modalHost)
                    } else {
                        PickyHubMcpServersSection(model: mcpServers)
                    }
                }
            }
        }
        .onAppear {
            catalog.selectResourceKind(section.resourceKind)
            dropUnavailableCategory()
            catalog.refresh()
            installCommandFMonitor()
        }
        .task { await loadInstalled() }
        // The Services tab shows how many are connected before the tab is opened.
        .task { if !connectors.hasLoaded { await connectors.refresh() } }
        .onChange(of: catalog.recommendedCategories) { _, _ in dropUnavailableCategory() }
        .onPickyHubNavigatorChange(of: \.pendingPluginsTab, initial: true) { navigator, tab in
            guard let tab else { return }
            navigator.pendingPluginsTab = nil
            switch tab {
            case .services: section = .services
            case .memory: section = .memory
            }
        }
        .onDisappear { removeCommandFMonitor() }
    }

    private var sectionPicker: some View {
        HStack(spacing: PickyHubTheme.Spacing.related) {
            ForEach(Section.allCases, id: \.self) { candidate in
                PickyHubPluginCategoryChip(
                    title: candidate.titleKey,
                    isSelected: section == candidate,
                    badgeCount: candidate == .services && connectors.connectedCount > 0 ? connectors.connectedCount : nil
                ) {
                    section = candidate
                    if let kind = candidate.resourceKind {
                        catalog.selectResourceKind(kind)
                        dropUnavailableCategory()
                    }
                }
            }
        }
        .accessibilityElement(children: .contain)
    }

    /// Fills the main agent's conversation field with the example and shows it. The user sends it.
    private func useExample(_ text: String) {
        dependencies.fillConversation(withExample: text)
    }

    /// The MCP servers tab, with its add dialog open.
    private func addMcpServer() {
        section = .mcpServers
        modalHost.present(width: 560, accessibilityLabel: L10n.t("hub.mcp.add.title")) {
            PickyHubMcpAddServerDialog(model: mcpServers, onClose: { modalHost.dismiss() })
        }
    }

    @ViewBuilder
    private func pluginsSection(_ kind: PickyPluginResourceKind, scrollProxy: ScrollViewProxy) -> some View {
        let recommended = catalog.recommendedItems
        let installedGroups = PickyHubInstalledPresentation.groups(
            kind: kind, resources: catalog.installed?.resources ?? [], catalogItems: catalog.items,
            agentDir: catalog.installed?.agentDir, query: catalog.query
        )
        let folderRows = PickyHubInstalledPresentation.folderRows(
            kind: kind, resources: catalog.installed?.folderListing?.resources ?? [], query: catalog.query
        )
        VStack(alignment: .leading, spacing: 0) {
            searchField(kind)
                .padding(.bottom, PickyHubTheme.Spacing.group)

            problemSummary(kind, groups: installedGroups, scrollProxy: scrollProxy)

            feedback

            if !recommended.isEmpty || !isSearching {
                recommendedSection(kind, items: recommended)
                    .padding(.bottom, PickyHubTheme.Layout.sectionSpacing)
            }

            if !installedGroups.isEmpty || !isSearching {
                PickyHubInstalledResourcesSection(
                    kind: kind,
                    catalog: catalog,
                    collapsedGroups: $collapsedGroups,
                    actions: rowActions
                )
            }

            if let installed = catalog.installed, !folderChoices.isEmpty, !folderRows.isEmpty || !isSearching {
                PickyHubFolderResourcesSection(
                    kind: kind,
                    installed: installed,
                    query: catalog.query,
                    folderChoices: folderChoices,
                    menu: { row in PickyHubInstalledMenuEntry.entries(for: row, status: PickyHubInstalledRowStatus(), catalog: catalog, actions: rowActions) }
                )
                .padding(.top, PickyHubTheme.Layout.sectionSpacing)
            }

            if isSearching, recommended.isEmpty, installedGroups.isEmpty, folderRows.isEmpty {
                PickyHubEmptyState(
                    systemImage: "magnifyingglass",
                    title: "hub.plugins.empty.title",
                    message: "hub.plugins.empty.message",
                    actionTitle: "hub.plugins.empty.clear",
                    actionSystemImage: "xmark.circle",
                    action: clearFilters
                )
            }
        }
    }

    @State private var collapsedGroups: Set<String> = []

    private func searchField(_ kind: PickyPluginResourceKind) -> some View {
        let placeholder: LocalizedStringKey = kind == .skill ? "hub.plugins.search.skills" : "hub.plugins.search.extensions"
        return HStack(spacing: PickyHubTheme.Spacing.related) {
            Image(systemName: "magnifyingglass")
                .pickyFont(size: 16, weight: .medium)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .accessibilityHidden(true)
            TextField(placeholder, text: $catalog.query)
                .textFieldStyle(.plain)
                .pickyFont(size: PickyHubTheme.Typography.body, weight: .medium)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                .focused($searchFocused)
                .accessibilityLabel(Text(placeholder))
        }
        .pickyHubInputChrome(isFocused: searchFocused)
    }

    /// Problems in the installed list stay visible even though the list starts below the recommendations.
    @ViewBuilder
    private func problemSummary(_ kind: PickyPluginResourceKind, groups: [PickyHubInstalledGroup], scrollProxy: ScrollViewProxy) -> some View {
        if let installed = catalog.installed {
            let counts = PickyHubInstalledPresentation.problemCounts(kind: kind, resources: installed.resources)
            let count = kind == .extension ? counts.failed : counts.shadowed
            if count > 0 {
                PickyHubInlineStatus(
                    tone: kind == .extension ? .error : .warning,
                    message: L10n.t(kind == .extension ? "hub.plugins.installed.problem.failed" : "hub.plugins.installed.problem.shadowed", Int64(count)),
                    actionTitle: "hub.plugins.installed.problem.show"
                ) {
                    showFirstProblem(in: groups, scrollProxy: scrollProxy)
                }
                .padding(.vertical, PickyHubTheme.Spacing.rowVertical)
                .padding(.horizontal, PickyHubTheme.Spacing.rowHorizontal)
                .pickyHubCard()
                .padding(.bottom, PickyHubTheme.Spacing.group)
            }
        }
    }

    private func showFirstProblem(in groups: [PickyHubInstalledGroup], scrollProxy: ScrollViewProxy) {
        let problem = groups.lazy.flatMap { group in group.rows.map { (group: group, row: $0) } }.first { entry in
            guard let resource = entry.row.resource, resource.enabled else { return false }
            return resource.loadError != nil || resource.shadowedBy != nil
        }
        guard let problem else { return }
        collapsedGroups.remove(problem.group.id)
        Task { @MainActor in
            withAnimation(reduceMotion ? nil : PickyHubTheme.Motion.page) {
                scrollProxy.scrollTo(PickyHubInstalledRowView.scrollID(problem.row.id), anchor: .center)
            }
        }
    }

    private func recommendedSection(_ kind: PickyPluginResourceKind, items: [PickyHubPluginItem]) -> some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            HStack(alignment: .firstTextBaseline, spacing: PickyHubTheme.Spacing.related) {
                Text(kind == .skill ? "hub.plugins.recommended.skills" : "hub.plugins.recommended.extensions")
                    .pickyFont(size: PickyHubTheme.Typography.cardTitle, weight: .semibold)
                    .tracking(-0.5)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .accessibilityAddTraits(.isHeader)
                if !items.isEmpty {
                    Text(L10n.t("hub.plugins.count", Int64(items.count)))
                        .pickyFont(size: PickyHubTheme.Typography.body, weight: .regular)
                        .monospacedDigit()
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                }
            }

            if items.isEmpty {
                PickyHubInlineStatus(
                    tone: .success,
                    message: L10n.t(kind == .skill ? "hub.plugins.recommended.allInstalled.skills" : "hub.plugins.recommended.allInstalled.extensions")
                )
                .padding(.vertical, PickyHubTheme.Spacing.rowVertical)
                .padding(.horizontal, PickyHubTheme.Spacing.rowHorizontal)
                .pickyHubCard()
            } else {
                if catalog.recommendedCategories.count > 1 {
                    PickyHubWrappingHStack(spacing: PickyHubTheme.Spacing.related) {
                        PickyHubPluginCategoryChip(title: "hub.plugins.category.all", isSelected: catalog.category == nil) {
                            catalog.category = nil
                        }
                        ForEach(catalog.recommendedCategories) { category in
                            PickyHubPluginCategoryChip(title: category.titleKey, isSelected: catalog.category == category) {
                                catalog.category = category
                            }
                        }
                    }
                    .accessibilityElement(children: .contain)
                    .accessibilityLabel(Text("hub.plugins.category.label"))
                }

                LazyVGrid(columns: gridColumns, alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
                    ForEach(items) { item in
                        PickyHubPluginCardView(
                            item: item,
                            onDetail: { presentDetail(for: item) },
                            onInstall: { install(item) },
                            onRemove: { presentRemovalConfirmation(for: item) },
                            onUpdate: { update(item) },
                            onViewCronJobs: { presentCronJobs(for: item) },
                            onSetupCronDaemon: { setup(item) },
                            onRemoveDuplicates: { catalog.removeDuplicates(item) },
                            focusedControl: $focusedPluginControl
                        )
                    }
                }
            }
        }
    }

    @ViewBuilder
    private var feedback: some View {
        if let feedback = catalog.feedback {
            PickyHubInlineStatus(
                tone: catalog.feedbackIsError ? .error : .success,
                message: feedback,
                actionTitle: catalog.feedbackIsError ? "hub.plugins.feedback.retry" : nil
            ) {
                catalog.retryFeedback()
            }
            .padding(.bottom, PickyHubTheme.Spacing.group)
        } else if let feedback = catalog.installed?.feedback {
            PickyHubInlineStatus(tone: feedback.isError ? .error : .success, message: feedback.message)
                .padding(.bottom, PickyHubTheme.Spacing.group)
        }
    }

    private var rowActions: PickyHubInstalledRowActions {
        PickyHubInstalledRowActions(
            catalogDetail: { presentDetail(for: $0) },
            catalogRemove: { presentRemovalConfirmation(for: $0) },
            catalogUpdate: { update($0) },
            catalogSetup: { setup($0) },
            catalogRemoveDuplicates: { catalog.removeDuplicates($0) },
            viewCronJobs: { dependencies.navigator.select(.calendar) },
            resourceDetail: { presentResourceDetail($0) },
            resourceUpdate: { resource in
                if let item = catalog.item(id: resource.id) { update(item) }
            },
            resourceRemove: { presentPackageRemoval($0) },
            resourceTrash: { presentTrash($0) }
        )
    }

    private func loadInstalled() async {
        guard let installed = catalog.installed else { return }
        folderChoices = Self.folderChoices(
            defaultCwd: dependencies.settingsViewModel.settings.defaultCwd,
            pinned: dependencies.sessionListViewModel.pinnedPickleCwds,
            recent: dependencies.sessionListViewModel.recentPickleCwds
        )
        if installed.selectedFolder.map({ !folderChoices.contains($0) }) ?? true {
            await installed.selectFolder(folderChoices.first, refresh: false)
        }
        await installed.refresh()
    }

    /// The default folder, then pinned and recent Pickle folders, keeping only folders that add
    /// their own Pi resources.
    static func folderChoices(defaultCwd: String, pinned: [String], recent: [String], limit: Int = 8) -> [String] {
        var seen = Set<String>()
        var choices: [String] = []
        for candidate in [defaultCwd] + pinned + recent {
            let path = URL(fileURLWithPath: (candidate as NSString).expandingTildeInPath).standardizedFileURL.path
            guard !candidate.isEmpty, seen.insert(path).inserted else { continue }
            var isDirectory: ObjCBool = false
            guard FileManager.default.fileExists(atPath: path, isDirectory: &isDirectory), isDirectory.boolValue,
                  PickyProjectResourceProbe.hasProjectResources(path) else { continue }
            choices.append(path)
            if choices.count == limit { break }
        }
        return choices
    }

    private func dropUnavailableCategory() {
        if let category = catalog.category, !catalog.recommendedCategories.contains(category) {
            catalog.category = nil
        }
    }

    private func clearFilters() {
        catalog.clearFilters()
        searchFocused = true
    }

    private func install(_ item: PickyHubPluginItem) {
        catalog.install(item)
    }

    private func update(_ item: PickyHubPluginItem) {
        catalog.update(item)
    }

    private func setup(_ item: PickyHubPluginItem) {
        catalog.setup(item)
    }

    private func presentDetail(for item: PickyHubPluginItem, restoreControl: String? = nil) {
        modalHost.present(width: 540, accessibilityLabel: item.title, onDismiss: {
            restoreFocus(restoreControl ?? "\(item.id).detail")
        }) {
            PickyHubPluginDetailDialog(
                item: item,
                onInstall: { install(item) },
                onRemove: { remove(item) }
            )
        }
    }

    private func presentResourceDetail(_ resource: PickyPluginResource) {
        guard let installed = catalog.installed else { return }
        modalHost.present(width: 540, accessibilityLabel: PickyHubInstalledPresentation.displayName(for: resource)) {
            PickyHubInstalledResourceDetailDialog(
                initialResource: resource,
                catalog: catalog,
                installed: installed,
                onUpdate: { resource in if let item = catalog.item(id: resource.id) { update(item) } },
                onRemove: { presentPackageRemoval($0) },
                onTrash: { presentTrash($0) }
            )
        }
    }

    private func presentRemovalConfirmation(for item: PickyHubPluginItem) {
        modalHost.present(width: 390, accessibilityLabel: L10n.t("hub.plugins.remove.confirm.title"), onDismiss: {
            restoreFocus("\(item.id).action")
        }) {
            PickyHubConfirmDialog(
                title: L10n.t("hub.plugins.remove.confirm.title"),
                message: L10n.t("hub.plugins.remove.confirm.message", item.title),
                confirmTitle: "hub.plugins.card.remove",
                onCancel: { modalHost.dismiss() },
                onConfirm: {
                    modalHost.dismiss()
                    remove(item)
                }
            )
        }
    }

    /// A package outside the catalog. Pi removes every resource it provides, so the message
    /// names what else goes with it.
    private func presentPackageRemoval(_ resource: PickyPluginResource) {
        let title = PickyHubInstalledPresentation.displayName(for: resource)
        let siblings = (catalog.installed?.resources ?? []).filter {
            $0.origin == .package && $0.source == resource.source && $0.kind != resource.kind
        }
        var message = L10n.t("hub.plugins.installed.remove.message", resource.source)
        if let skills = siblings.first(where: { $0.kind == .skill }), resource.kind == .extension {
            message += "\n" + L10n.t("hub.plugins.installed.remove.alsoSkills", Int64(max(skills.skills.count, 1)))
        } else if siblings.contains(where: { $0.kind == .extension }), resource.kind == .skill {
            message += "\n" + L10n.t("hub.plugins.installed.remove.alsoExtensions")
        }
        modalHost.present(width: 420, accessibilityLabel: L10n.t("hub.plugins.installed.remove.title", title)) {
            PickyHubConfirmDialog(
                title: L10n.t("hub.plugins.installed.remove.title", title),
                message: message,
                confirmTitle: "hub.plugins.card.remove",
                onCancel: { modalHost.dismiss() },
                onConfirm: {
                    modalHost.dismiss()
                    catalog.removeExternalPackage(resource)
                }
            )
        }
    }

    /// Only auto-discovered folders directly inside a resource folder are offered; the Trash keeps them recoverable.
    private func presentTrash(_ resource: PickyPluginResource) {
        guard let installed = catalog.installed, let path = resource.trashPath else { return }
        var isDirectory: ObjCBool = false
        let isFolder = FileManager.default.fileExists(atPath: path, isDirectory: &isDirectory) && isDirectory.boolValue
        let name = (path as NSString).lastPathComponent
        let title = L10n.t(isFolder ? "hub.plugins.installed.trash.title.folder" : "hub.plugins.installed.trash.title.file", name)
        let message = L10n.t(
            resource.kind == .skill ? "hub.plugins.installed.trash.message.skill" : "hub.plugins.installed.trash.message.extension",
            PickyHubFileActions.abbreviated(path)
        )
        modalHost.present(width: 420, accessibilityLabel: title) {
            PickyHubConfirmDialog(
                title: title,
                message: message,
                confirmTitle: "hub.plugins.installed.action.trash",
                onCancel: { modalHost.dismiss() },
                onConfirm: {
                    modalHost.dismiss()
                    Task { await installed.moveToTrash(resource) }
                }
            )
        }
    }

    /// Opens the same confirmation as a card removal. The catalog revalidates the
    /// latest installed state when the user confirms, so a stale notice cannot
    /// remove a plugin whose replacement is no longer installed.
    private func presentRecommendationRemoval(_ change: PickyHubPluginRecommendation) {
        let changeID = change.id
        modalHost.present(width: 390, accessibilityLabel: L10n.t("hub.plugins.remove.confirm.title"), onDismiss: {
            restoreFocus(PickyHubPluginRecommendationCard.primaryControlID(for: changeID))
        }) {
            PickyHubConfirmDialog(
                title: L10n.t("hub.plugins.remove.confirm.title"),
                message: L10n.t("hub.plugins.remove.confirm.message", change.current.title),
                confirmTitle: "hub.plugins.card.remove",
                onCancel: { modalHost.dismiss() },
                onConfirm: {
                    modalHost.dismiss()
                    catalog.removeReplacedPlugin(for: changeID)
                }
            )
        }
    }

    private func presentCronJobs(for item: PickyHubPluginItem) {
        dependencies.navigator.select(.calendar)
    }

    private func remove(_ item: PickyHubPluginItem) {
        catalog.remove(item)
    }

    private func retryApplyingChanges() {
        Task { await dependencies.pluginReloadController.reload() }
    }

    private func restoreFocus(_ control: String?) {
        Task { @MainActor in
            focusedPluginControl = control
        }
    }

    private func installCommandFMonitor() {
        guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return }
        guard commandFMonitor == nil else { return }
        commandFMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { event in
            guard dependencies.navigator.selectedPage == .plugins,
                  section.installedKind != nil,
                  !modalHost.isPresenting,
                  event.modifierFlags.contains(.command),
                  event.charactersIgnoringModifiers?.lowercased() == "f" else {
                return event
            }
            Task { @MainActor in searchFocused = true }
            return nil
        }
    }

    private func removeCommandFMonitor() {
        if let commandFMonitor {
            NSEvent.removeMonitor(commandFMonitor)
            self.commandFMonitor = nil
        }
    }
}

/// A Hub-local filter layout that keeps category controls readable at narrow
/// widths and enlarged fonts instead of forcing the row to clip.
struct PickyHubWrappingHStack: Layout {
    let spacing: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout Void) -> CGSize {
        guard !subviews.isEmpty else { return .zero }

        let maximumWidth = proposal.width ?? .greatestFiniteMagnitude
        var lineWidth: CGFloat = 0
        var maximumLineWidth: CGFloat = 0
        var lineHeight: CGFloat = 0
        var totalHeight: CGFloat = 0

        for subview in subviews {
            let size = subview.sizeThatFits(.unspecified)
            let itemWidth = lineWidth == 0 ? size.width : size.width + spacing
            if lineWidth > 0, lineWidth + itemWidth > maximumWidth {
                maximumLineWidth = max(maximumLineWidth, lineWidth)
                totalHeight += lineHeight + spacing
                lineWidth = size.width
                lineHeight = size.height
            } else {
                lineWidth += itemWidth
                lineHeight = max(lineHeight, size.height)
            }
        }

        maximumLineWidth = max(maximumLineWidth, lineWidth)
        return CGSize(width: proposal.width ?? maximumLineWidth, height: totalHeight + lineHeight)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout Void) {
        var origin = bounds.origin
        var lineHeight: CGFloat = 0

        for subview in subviews {
            let size = subview.sizeThatFits(.unspecified)
            if origin.x > bounds.minX, origin.x + size.width > bounds.maxX {
                origin.x = bounds.minX
                origin.y += lineHeight + spacing
                lineHeight = 0
            }

            subview.place(at: origin, proposal: ProposedViewSize(size))
            origin.x += size.width + spacing
            lineHeight = max(lineHeight, size.height)
        }
    }
}

struct PickyHubPluginCategoryChip: View {
    let title: LocalizedStringKey
    let isSelected: Bool
    /// A count shown after the title, such as the services connected. Nil shows none.
    var badgeCount: Int? = nil
    let action: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var isHovering = false
    @FocusState private var isFocused: Bool

    private var accessibilityValue: String {
        let selection = L10n.t(isSelected ? "hub.plugins.category.selected" : "hub.plugins.category.notSelected")
        guard let badgeCount else { return selection }
        return L10n.t("hub.plugins.section.services.connectedCount", Int64(badgeCount)) + ", " + selection
    }

    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                Text(title)
                if let badgeCount {
                    Text(verbatim: "\(badgeCount)")
                        .pickyFont(size: 11, weight: .semibold)
                        .monospacedDigit()
                        .foregroundColor(isSelected ? PickyHubTheme.Colors.textOnAction.opacity(0.85) : PickyHubTheme.Colors.textTertiary)
                }
            }
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                .foregroundColor(isSelected ? PickyHubTheme.Colors.textOnAction : (isHovering ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.textSecondary))
                .padding(.horizontal, PickyHubTheme.Control.horizontalInset)
                .frame(minHeight: PickyHubTheme.Control.minimumHeight)
                .background(
                    Capsule(style: .continuous)
                        .fill(isSelected ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.canvas)
                )
                .overlay(
                    Capsule(style: .continuous)
                        .stroke(isSelected || isHovering ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.border, lineWidth: 1)
                )
        }
        .buttonStyle(PickyHubPressStyle())
        .focused($isFocused)
        .pickyHubFocusRing(isFocused: isFocused, cornerRadius: PickyHubTheme.Radius.pill)
        .onHover { isHovering = $0 }
        .animation(reduceMotion ? nil : PickyHubTheme.Motion.hover, value: isHovering)
        .accessibilityAddTraits(isSelected ? .isSelected : [])
        .accessibilityLabel(Text(title))
        .accessibilityValue(Text(accessibilityValue))
    }
}
