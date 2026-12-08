//
//  PickyHubInstalledResources.swift
//  Picky
//
//  The installed half of each Plugins tab: everything Pi loads from the
//  user's agent directory, grouped by where it came from, plus the resources
//  one project folder adds. Catalog plugins keep their catalog actions;
//  other packages and local folders get on/off, update, and removal here.
//

import Combine
import Foundation

/// One row of the installed list.
struct PickyHubInstalledRow: Identifiable, Equatable {
    enum Origin: Equatable {
        /// A catalog or bundled plugin. Update, removal, and setup go through the catalog.
        case catalog(PickyHubPluginItem)
        /// A package installed outside the catalog.
        case package
        /// A folder or file inside the user's extension or skill folders.
        case local
        /// A resource only one project folder loads. Shown read-only.
        case folder
        /// Picky's subagent feature: one row for the role settings and the switch of the whole feature.
        case subagents(enabled: Bool)
        /// One of the skills that come with subagents. It keeps its own switch and details but cannot be removed from here.
        case subagentSkill
    }

    let id: String
    let origin: Origin
    /// The daemon's resource; nil for a catalog plugin the listing has not reported.
    let resource: PickyPluginResource?
    let title: String
    let summary: String?
    let systemImage: String
    let version: String?

    var isEnabled: Bool {
        if case .subagents(let enabled) = origin { return enabled }
        return resource?.enabled ?? true
    }
    /// Folder resources follow the folder's own files, and a catalog plugin without a listed
    /// resource has nothing to address yet. Cron is part of Picky and cannot be turned off (the daemon refuses it too).
    /// The subagent row has no resource: its switch belongs to the daemon's subagent setting.
    var canToggle: Bool {
        if case .subagents = origin { return true }
        return resource?.scope == .user && resource?.kind != nil && !isRequiredByPicky
    }
    var isSubagents: Bool {
        if case .subagents = origin { return true }
        return false
    }
    /// Picky itself depends on this plugin, so the row has neither a switch nor a remove entry and says why.
    var isRequiredByPicky: Bool { catalogItem?.plugin.kind == .cron }
    var catalogItem: PickyHubPluginItem? {
        if case .catalog(let item) = origin { return item }
        return nil
    }
}

struct PickyHubInstalledGroup: Identifiable, Equatable {
    enum Kind: Hashable {
        case catalog
        case packages
        /// The skills that come with subagents.
        case subagentSkills
        /// Local resources from one `extensions` or `skills` folder.
        case folder(String)
    }

    let kind: Kind
    let rows: [PickyHubInstalledRow]

    var id: String {
        switch kind {
        case .catalog: "catalog"
        case .packages: "packages"
        case .subagentSkills: "subagent-skills"
        case .folder(let path): "folder:\(path)"
        }
    }
}

enum PickyHubInstalledPresentation {
    /// Groups the user's installed resources of one kind: catalog plugins, other packages, the skills
    /// that come with subagents, then one group per local folder, with the agent directory's folders first.
    /// `subagents` is the daemon's subagent state; the extension list shows its row once that has loaded.
    static func groups(
        kind: PickyPluginResourceKind,
        resources: [PickyPluginResource],
        catalogItems: [PickyHubPluginItem],
        agentDir: String?,
        query: String,
        subagents: PickySubagentsState? = nil
    ) -> [PickyHubInstalledGroup] {
        let catalogKind: PickyCuratedPlugin.ResourceKind = kind == .skill ? .skill : .extension
        let kindItems = catalogItems.filter { $0.plugin.resourceKind == catalogKind && $0.externalResourceID == nil }
        let userResources = resources.filter { $0.kind == kind && $0.scope == .user }
        var claimed = Set<String>()
        var catalogRows: [PickyHubInstalledRow] = []
        for item in kindItems where item.isInstalled {
            let linked = userResources.first { matches($0, item) }
            if let linked { claimed.insert(linked.id) }
            catalogRows.append(PickyHubInstalledRow(
                id: item.id,
                origin: .catalog(item),
                resource: linked,
                title: item.title,
                summary: item.summary,
                systemImage: item.metadata.systemImage,
                version: item.installedVersion ?? linked?.version
            ))
        }
        if kind == .extension, let subagents {
            catalogRows.append(PickyHubInstalledRow(
                id: "subagents",
                origin: .subagents(enabled: subagents.enabled),
                resource: nil,
                title: L10n.t("hub.subagents.row.title"),
                summary: PickySubagentRolePresentation.rowSummary(roleCount: subagents.roles.count),
                systemImage: "person.2.wave.2",
                version: nil
            ))
        }
        // Picky's own folders belong to their catalog entries even while the catalog shows them
        // as not installed, for example a developer symlink.
        let bundledNames = Set(kindItems.filter { $0.bundledStatus != nil }.map(\.id))
        let packageRows = userResources
            .filter { $0.origin == .package && !claimed.contains($0.id) }
            .map { row(for: $0, origin: .package) }
        // Picky's copy of a subagent skill and the user's own folder of the same name both land in the subagent group.
        let subagentSkillRows = userResources
            .filter { isSubagentSkill($0) && !claimed.contains($0.id) }
            .map { row(for: $0, origin: .subagentSkill) }
        let localRows = userResources
            .filter { $0.origin == .local && !claimed.contains($0.id) && !bundledNames.contains(lastComponent($0.path)) && !isSubagentSkill($0) }
            .map { row(for: $0, origin: .local) }

        var groups: [PickyHubInstalledGroup] = []
        let needle = normalized(query)
        func append(_ kind: PickyHubInstalledGroup.Kind, _ rows: [PickyHubInstalledRow]) {
            let visible = rows.filter { matches($0, needle: needle) }.sorted { titleOrder($0, $1) }
            if !visible.isEmpty { groups.append(PickyHubInstalledGroup(kind: kind, rows: visible)) }
        }
        append(.catalog, catalogRows)
        append(.packages, packageRows)
        append(.subagentSkills, subagentSkillRows)
        let folders = Dictionary(grouping: localRows) { folderKey(for: $0.resource) }
        let agentPrefix = agentDir.map { $0.hasSuffix("/") ? $0 : $0 + "/" }
        for folder in folders.keys.sorted(by: { left, right in
            let leftInAgent = agentPrefix.map(left.hasPrefix) ?? false
            let rightInAgent = agentPrefix.map(right.hasPrefix) ?? false
            return leftInAgent != rightInAgent ? leftInAgent : left < right
        }) {
            append(.folder(folder), folders[folder] ?? [])
        }
        return groups
    }

    /// A skill that comes with subagents: the folder is named after one of them, whoever put it there.
    static func isSubagentSkill(_ resource: PickyPluginResource) -> Bool {
        resource.kind == .skill && resource.scope == .user && resource.origin == .local
            && PickySkillInstaller.subagentSkills.contains(lastComponent(resource.path))
    }

    /// Read-only rows for the resources one project folder adds.
    static func folderRows(kind: PickyPluginResourceKind, resources: [PickyPluginResource], query: String) -> [PickyHubInstalledRow] {
        let needle = normalized(query)
        return resources
            .filter { $0.kind == kind }
            .map { row(for: $0, origin: .folder) }
            .filter { matches($0, needle: needle) }
            .sorted { titleOrder($0, $1) }
    }

    /// Extensions Pi could not load and skills it skipped for a name collision, among the user's own.
    static func problemCounts(kind: PickyPluginResourceKind, resources: [PickyPluginResource]) -> (failed: Int, shadowed: Int) {
        let own = resources.filter { $0.kind == kind && $0.scope == .user && $0.enabled }
        return (own.filter { $0.loadError != nil }.count, own.filter { $0.shadowedBy != nil }.count)
    }

    static func row(for resource: PickyPluginResource, origin: PickyHubInstalledRow.Origin) -> PickyHubInstalledRow {
        PickyHubInstalledRow(
            id: resource.id,
            origin: origin,
            resource: resource,
            title: displayName(for: resource),
            summary: summary(for: resource),
            systemImage: resource.kind == .skill ? "book.closed" : "puzzlepiece.extension",
            version: resource.version
        )
    }

    /// `@scope/pi-extension-open-pr` reads as `open-pr`; a skill package with one skill uses its name.
    static func displayName(for resource: PickyPluginResource) -> String {
        guard resource.origin == .package else { return resource.name }
        if resource.kind == .skill, resource.skills.count == 1 { return resource.name }
        var name = resource.packageName ?? resource.name
        if name.hasPrefix("@"), let slash = name.firstIndex(of: "/") {
            name = String(name[name.index(after: slash)...])
        }
        for prefix in ["pi-extension-", "pi-skill-"] where name.hasPrefix(prefix) && name.count > prefix.count {
            name.removeFirst(prefix.count)
        }
        return name
    }

    /// The description when there is one, otherwise what the live session saw it register.
    static func summary(for resource: PickyPluginResource) -> String? {
        if let description = resource.description, !description.isEmpty { return description }
        if !resource.commands.isEmpty {
            return L10n.t("hub.plugins.installed.provides.commands", list(resource.commands.map { "/\($0)" }))
        }
        if !resource.tools.isEmpty { return L10n.t("hub.plugins.installed.provides.tools", list(resource.tools)) }
        if !resource.events.isEmpty { return L10n.t("hub.plugins.installed.provides.events", list(resource.events)) }
        return nil
    }

    /// Catalog packages match by npm identity, so a pinned `@1.2.3` source still counts.
    /// Picky's bundled entries are folders named after the catalog entry.
    static func matches(_ resource: PickyPluginResource, _ item: PickyHubPluginItem) -> Bool {
        if item.bundledStatus != nil {
            return resource.origin == .local && lastComponent(resource.path) == item.id
        }
        return resource.origin == .package
            && PickyCuratedPluginInstaller.npmPackageIdentity(resource.source)
                == PickyCuratedPluginInstaller.npmPackageIdentity(item.plugin.source)
    }

    private static func folderKey(for resource: PickyPluginResource?) -> String {
        guard let resource else { return "" }
        return resource.baseDir ?? (resource.path as NSString).deletingLastPathComponent
    }

    private static func list(_ names: [String]) -> String {
        let shown = names.prefix(3).joined(separator: ", ")
        return names.count > 3 ? shown + " …" : shown
    }

    private static func lastComponent(_ path: String) -> String {
        (path as NSString).lastPathComponent
    }

    private static func normalized(_ query: String) -> String {
        query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    }

    private static func titleOrder(_ left: PickyHubInstalledRow, _ right: PickyHubInstalledRow) -> Bool {
        left.title.localizedStandardCompare(right.title) == .orderedAscending
    }

    private static func matches(_ row: PickyHubInstalledRow, needle: String) -> Bool {
        guard !needle.isEmpty else { return true }
        var haystack = [row.title, row.summary ?? ""]
        if let resource = row.resource {
            haystack += [resource.name, resource.packageName ?? "", resource.path]
            haystack += resource.commands + resource.tools + resource.skills
        }
        if let item = row.catalogItem { haystack += [item.id, item.plugin.commandName] }
        return haystack.joined(separator: " ").lowercased().contains(needle)
    }
}

/// Lists installed resources from agentd and changes the ones outside the catalog.
@MainActor
final class PickyHubInstalledResourcesViewModel: ObservableObject {
    struct Feedback: Equatable {
        let message: String
        let isError: Bool
    }

    @Published private(set) var resources: [PickyPluginResource] = []
    @Published private(set) var folderListing: PickyPluginResourceListEvent.Folder?
    @Published private(set) var agentDir: String?
    /// The main agent's session supplied load errors and registrations.
    @Published private(set) var isLive = false
    @Published private(set) var isLoading = false
    @Published private(set) var hasLoaded = false
    @Published private(set) var loadError: String?
    /// Resources with a change in flight.
    @Published private(set) var busyIDs: Set<String> = []
    /// The latest failure of a change made from a row, by resource id.
    @Published private(set) var errorsByID: [String: String] = [:]
    @Published private(set) var selectedFolder: String?
    @Published var feedback: Feedback?
    /// Package removals and updates, reported once each so the catalog can show their outcome.
    @Published private(set) var mutationOutcome: PickyCuratedPluginsViewModel.MutationOutcome?

    private let client: any PickyAgentClient
    private let pluginReloadController: PickyPluginReloadController
    private let trashItem: (URL) throws -> Void
    private var refreshGeneration = 0
    private var cancellables: Set<AnyCancellable> = []

    init(
        client: any PickyAgentClient,
        pluginReloadController: PickyPluginReloadController,
        trashItem: @escaping (URL) throws -> Void = PickyDuplicateResourceTrash.moveToTrash
    ) {
        self.client = client
        self.pluginReloadController = pluginReloadController
        self.trashItem = trashItem
        // A finished reload means sessions picked up the change; list again for fresh load results.
        pluginReloadController.$lastResult
            .dropFirst()
            .compactMap { $0 }
            .receive(on: RunLoop.main)
            .sink { [weak self] _ in
                guard let self, self.hasLoaded else { return }
                Task { await self.refresh() }
            }
            .store(in: &cancellables)
    }

    func refresh() async {
        refreshGeneration += 1
        let generation = refreshGeneration
        isLoading = true
        let result = await PickyPluginResourceClient.list(folder: selectedFolder, client: client)
        // A later refresh owns the published state.
        guard generation == refreshGeneration else { return }
        isLoading = false
        hasLoaded = true
        switch result {
        case .success(let listing):
            loadError = nil
            resources = listing.resources
            folderListing = listing.folder
            agentDir = listing.agentDir
            isLive = listing.live
        case .failure(let failure):
            loadError = Self.message(for: failure)
        }
    }

    /// Chooses the project folder whose resources are listed, without a request when unchanged.
    func selectFolder(_ path: String?, refresh shouldRefresh: Bool = true) async {
        guard selectedFolder != path else { return }
        selectedFolder = path
        folderListing = nil
        if shouldRefresh { await refresh() }
    }

    func setEnabled(_ enabled: Bool, for resource: PickyPluginResource) async {
        guard let kind = resource.kind, resource.scope == .user, resource.enabled != enabled,
              !busyIDs.contains(resource.id) else { return }
        busyIDs.insert(resource.id)
        errorsByID[resource.id] = nil
        feedback = nil
        let result = await PickyPluginResourceClient.setEnabled(enabled, kind: kind, resourceID: resource.id, client: client)
        busyIDs.remove(resource.id)
        switch result {
        case .success:
            if let index = resources.firstIndex(where: { $0.id == resource.id }) {
                resources[index] = resources[index].withEnabled(enabled)
            }
            pluginReloadController.notePluginsChanged()
        case .failure(let failure):
            errorsByID[resource.id] = Self.toggleMessage(for: failure)
        }
        await refresh()
    }

    func moveToTrash(_ resource: PickyPluginResource) async {
        guard resource.removal == .trash, let path = resource.trashPath, !busyIDs.contains(resource.id) else { return }
        busyIDs.insert(resource.id)
        errorsByID[resource.id] = nil
        feedback = nil
        let title = PickyHubInstalledPresentation.displayName(for: resource)
        do {
            try trashItem(URL(fileURLWithPath: path))
            resources.removeAll { $0.id == resource.id }
            feedback = Feedback(message: L10n.t("hub.plugins.installed.feedback.trashed", title), isError: false)
            pluginReloadController.notePluginsChanged()
        } catch {
            errorsByID[resource.id] = L10n.t("hub.plugins.installed.error.trash")
        }
        busyIDs.remove(resource.id)
        await refresh()
    }

    /// Asks the sessions to load extensions again, for example after fixing one that failed.
    func reloadPlugins() {
        pluginReloadController.notePluginsChanged()
    }

    /// Uninstalls a package through Pi's package manager. The outcome arrives as `mutationOutcome`.
    @discardableResult
    func removePackage(_ resource: PickyPluginResource) -> Bool {
        runPackageChange(resource) { [pluginReloadController] in
            await pluginReloadController.removeCuratedPackage(source: resource.source)
        }
    }

    @discardableResult
    func updatePackage(_ resource: PickyPluginResource) -> Bool {
        runPackageChange(resource) { [pluginReloadController] in
            await pluginReloadController.updateCuratedPackage(source: resource.source)
        }
    }

    private func runPackageChange(
        _ resource: PickyPluginResource,
        operation: @escaping () async -> Result<Void, PickyCuratedPluginInstaller.CommandError>
    ) -> Bool {
        guard resource.removal == .package, !busyIDs.contains(resource.id) else { return false }
        busyIDs.insert(resource.id)
        errorsByID[resource.id] = nil
        feedback = nil
        Task { [weak self] in
            let result = await operation()
            guard let self else { return }
            self.busyIDs.remove(resource.id)
            switch result {
            case .success:
                self.pluginReloadController.notePluginsChanged()
            case .failure(let error):
                if error.packageChanged { self.pluginReloadController.notePluginsChanged() }
            }
            self.mutationOutcome = PickyCuratedPluginsViewModel.MutationOutcome(pluginID: resource.id, result: result)
            await self.refresh()
        }
        return true
    }

    private static func toggleMessage(for failure: PickyPluginResourceClient.Failure) -> String {
        switch failure {
        case .rejected(.notFound, _):
            return L10n.t("hub.plugins.installed.error.notFound")
        case .rejected, .failed:
            return L10n.t("hub.plugins.installed.error.toggle")
        case .timedOut:
            return L10n.t("hub.plugins.error.timeout")
        case .disconnected:
            return L10n.t("hub.plugins.error.disconnected")
        }
    }

    private static func message(for failure: PickyPluginResourceClient.Failure) -> String {
        switch failure {
        case .rejected, .failed:
            return L10n.t("hub.plugins.installed.error.load")
        case .timedOut:
            return L10n.t("hub.plugins.error.timeout")
        case .disconnected:
            return L10n.t("hub.plugins.error.disconnected")
        }
    }
}

/// Folders worth offering in the folder-only section: ones whose own files add Pi resources.
/// Pi finds `.agents/skills` in parent folders too; the home folder's copy is the user's own.
enum PickyProjectResourceProbe {
    static func hasProjectResources(
        _ folder: String,
        homePath: String = FileManager.default.homeDirectoryForCurrentUser.path,
        fileManager: FileManager = .default
    ) -> Bool {
        let root = URL(fileURLWithPath: folder, isDirectory: true).standardizedFileURL
        let pi = root.appendingPathComponent(".pi", isDirectory: true)
        for entry in ["extensions", "skills", "settings.json"] where fileManager.fileExists(atPath: pi.appendingPathComponent(entry).path) {
            return true
        }
        let home = URL(fileURLWithPath: homePath, isDirectory: true).standardizedFileURL.path
        var directory = root
        for _ in 0..<12 {
            guard directory.path != home, directory.path != "/" else { return false }
            if fileManager.fileExists(atPath: directory.appendingPathComponent(".agents/skills").path) { return true }
            if fileManager.fileExists(atPath: directory.appendingPathComponent(".git").path) { return false }
            directory.deleteLastPathComponent()
        }
        return false
    }
}

extension PickyPluginResource {
    func withEnabled(_ enabled: Bool) -> PickyPluginResource {
        PickyPluginResource(
            id: id, kind: kind, origin: origin, scope: scope, source: source, name: name,
            packageName: packageName, version: version, description: description, path: path, baseDir: baseDir,
            enabled: enabled, skills: skills, tools: tools, commands: commands, events: events,
            loadError: loadError, shadowedBy: shadowedBy, removal: removal, trashPath: trashPath
        )
    }
}
