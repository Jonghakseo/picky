//
//  CompanionPanelExtensionsView.swift
//  Picky
//
//  Plugin manager tab. Hosts the bundled Pi extensions section (install /
//  uninstall) plus a placeholder section for curated third-party plugins. A
//  reload banner sits at the very top of the page: it appears when the user
//  has installed/uninstalled a plugin since the last reload and disappears
//  when the daemon confirms via the `pluginsReloaded` broadcast.
//

import Combine
import SwiftUI

struct PickyCuratedPlugin: Identifiable {
    enum Kind: Equatable {
        case standard
        case cron
    }

    /// What the package adds to Pi. Hub lists extensions and skills on separate tabs.
    enum ResourceKind: Equatable, CaseIterable {
        /// Tools, commands, or event hooks loaded as code.
        case `extension`
        /// Instructions loaded on demand with `/skill:<name>`.
        case skill
    }

    let id: String
    let titleKey: String
    let descriptionKey: String
    let commandName: String
    let source: String
    let kind: Kind
    let resourceKind: ResourceKind
    /// Localized one-time setup for external tools the plugin needs, if any.
    let setupKey: String?
    /// agentd knows which tools/skills this package provides and can detect other copies.
    let checksDuplicates: Bool
    /// Package sources this plugin takes over. Installing it removes them first, since agentd
    /// refuses to install next to them.
    let replacesSources: [String]

    init(
        id: String,
        titleKey: String,
        descriptionKey: String,
        commandName: String,
        source: String,
        kind: Kind = .standard,
        resourceKind: ResourceKind? = nil,
        setupKey: String? = nil,
        checksDuplicates: Bool = false,
        replacesSources: [String] = []
    ) {
        self.id = id
        self.titleKey = titleKey
        self.descriptionKey = descriptionKey
        self.commandName = commandName
        self.source = source
        self.kind = kind
        // Curated npm packages follow the `pi-skill-*` / `pi-extension-*` naming.
        self.resourceKind = resourceKind ?? (source.contains("/pi-skill-") ? .skill : .extension)
        self.setupKey = setupKey
        self.checksDuplicates = checksDuplicates
        self.replacesSources = replacesSources
    }

    static let diffReview = PickyCuratedPlugin(
        id: "diff-review",
        titleKey: "extensions.curated.diffReview.title",
        descriptionKey: "extensions.curated.diffReview.description",
        commandName: "/diff-review",
        source: "npm:@ryan_nookpi/pi-extension-diff-review"
    )

    static let askUserQuestion = PickyCuratedPlugin(
        id: "ask-user-question",
        titleKey: "extensions.curated.askUserQuestion.title",
        descriptionKey: "extensions.curated.askUserQuestion.description",
        commandName: "ask_user_question",
        source: "npm:@ryan_nookpi/pi-extension-ask-user-question"
    )

    static let generativeUI = PickyCuratedPlugin(
        id: "generative-ui",
        titleKey: "extensions.curated.generativeUI.title",
        descriptionKey: "extensions.curated.generativeUI.description",
        commandName: "show_widget",
        source: "npm:@ryan_nookpi/pi-extension-generative-ui"
    )

    static let autoName = PickyCuratedPlugin(
        id: "auto-name",
        titleKey: "extensions.curated.autoName.title",
        descriptionKey: "extensions.curated.autoName.description",
        commandName: "auto-name",
        source: "npm:@ryan_nookpi/pi-extension-auto-name"
    )

    static let delayedAction = PickyCuratedPlugin(
        id: "delayed-action",
        titleKey: "extensions.curated.delayedAction.title",
        descriptionKey: "extensions.curated.delayedAction.description",
        commandName: "/delay",
        source: "npm:@ryan_nookpi/pi-extension-delayed-action"
    )

    static let cron = PickyCuratedPlugin(
        id: "cron",
        titleKey: "extensions.curated.cron.title",
        descriptionKey: "extensions.curated.cron.description",
        commandName: "cron",
        source: "npm:@ryan_nookpi/pi-extension-cron",
        kind: .cron
    )

    static let memoryLayer = PickyCuratedPlugin(
        id: "memory-layer",
        titleKey: "extensions.curated.memoryLayer.title",
        descriptionKey: "extensions.curated.memoryLayer.description",
        commandName: "memory_remember",
        source: "npm:@ryan_nookpi/pi-extension-memory-layer"
    )

    static let todoWriteOverlay = PickyCuratedPlugin(
        id: "todo-write-overlay",
        titleKey: "extensions.curated.todoWriteOverlay.title",
        descriptionKey: "extensions.curated.todoWriteOverlay.description",
        commandName: "todo_write",
        source: "npm:@ryan_nookpi/pi-extension-todo-write-overlay"
    )

    static let subagent = PickyCuratedPlugin(
        id: "subagent",
        titleKey: "extensions.curated.subagent.title",
        descriptionKey: "extensions.curated.subagent.description",
        commandName: "subagent",
        source: "npm:@ryan_nookpi/pi-extension-subagent"
    )

    static let clipboard = PickyCuratedPlugin(
        id: "clipboard",
        titleKey: "extensions.curated.clipboard.title",
        descriptionKey: "extensions.curated.clipboard.description",
        commandName: "clipboard",
        source: "npm:@ryan_nookpi/pi-extension-clipboard"
    )

    static let crossAgent = PickyCuratedPlugin(
        id: "cross-agent",
        titleKey: "extensions.curated.crossAgent.title",
        descriptionKey: "extensions.curated.crossAgent.description",
        commandName: "cross-agent",
        source: "npm:@ryan_nookpi/pi-extension-cross-agent"
    )

    static let claudeHooksBridge = PickyCuratedPlugin(
        id: "claude-hooks-bridge",
        titleKey: "extensions.curated.claudeHooksBridge.title",
        descriptionKey: "extensions.curated.claudeHooksBridge.description",
        commandName: "claude-hooks-bridge",
        source: "npm:@ryan_nookpi/pi-extension-claude-hooks-bridge"
    )

    static let webAccess = PickyCuratedPlugin(
        id: "web-access",
        titleKey: "extensions.curated.webAccess.title",
        descriptionKey: "extensions.curated.webAccess.description",
        commandName: "web_search",
        source: "npm:@ryan_nookpi/pi-extension-web-access",
        setupKey: "extensions.curated.webAccess.setup",
        checksDuplicates: true
    )

    static let vccKo = PickyCuratedPlugin(
        id: "vcc-ko",
        titleKey: "extensions.curated.vccKo.title",
        descriptionKey: "extensions.curated.vccKo.description",
        commandName: "session_recall",
        source: "npm:@ryan_nookpi/pi-extension-vcc-ko",
        checksDuplicates: true
    )

    /// Retired: Pickles ship this capability. Kept so existing installs see the advice to remove it.
    static let bashAsync = PickyCuratedPlugin(
        id: "bash-async",
        titleKey: "extensions.curated.bashAsync.title",
        descriptionKey: "extensions.curated.bashAsync.description",
        commandName: "bash_async",
        source: "npm:@ryan_nookpi/pi-extension-bash-async"
    )

    /// Retired: Pickles bundle Enhanced Bash. Kept so existing installs see the advice to remove it.
    static let enhancedBash = PickyCuratedPlugin(
        id: "enhanced-bash",
        titleKey: "extensions.curated.enhancedBash.title",
        descriptionKey: "extensions.curated.enhancedBash.description",
        commandName: "bash",
        source: "npm:@ryan_nookpi/pi-extension-enhanced-bash",
        checksDuplicates: true,
        replacesSources: [PickyCuratedPlugin.bashAsync.source]
    )

    static let skillCreator = PickyCuratedPlugin(
        id: "skill-creator",
        titleKey: "extensions.curated.skillCreator.title",
        descriptionKey: "extensions.curated.skillCreator.description",
        commandName: "/skill:skill-creator",
        source: "npm:@ryan_nookpi/pi-skill-skill-creator",
        setupKey: "extensions.curated.skillCreator.setup",
        checksDuplicates: true
    )

    static let excalidraw = PickyCuratedPlugin(
        id: "excalidraw",
        titleKey: "extensions.curated.excalidraw.title",
        descriptionKey: "extensions.curated.excalidraw.description",
        commandName: "/skill:excalidraw",
        source: "npm:@ryan_nookpi/pi-skill-excalidraw",
        setupKey: "extensions.curated.excalidraw.setup",
        checksDuplicates: true
    )

    static let tmuxTerminal = PickyCuratedPlugin(
        id: "tmux-terminal",
        titleKey: "extensions.curated.tmuxTerminal.title",
        descriptionKey: "extensions.curated.tmuxTerminal.description",
        commandName: "/skill:tmux-terminal",
        source: "npm:@ryan_nookpi/pi-skill-tmux-terminal",
        setupKey: "extensions.curated.tmuxTerminal.setup",
        checksDuplicates: true
    )

    static let chromeCDP = PickyCuratedPlugin(
        id: "chrome-cdp",
        titleKey: "extensions.curated.chromeCDP.title",
        descriptionKey: "extensions.curated.chromeCDP.description",
        commandName: "/skill:chrome-cdp",
        source: "npm:@ryan_nookpi/pi-skill-chrome-cdp",
        setupKey: "extensions.curated.chromeCDP.setup",
        checksDuplicates: true
    )

    static let a4 = PickyCuratedPlugin(
        id: "a4",
        titleKey: "extensions.curated.a4.title",
        descriptionKey: "extensions.curated.a4.description",
        commandName: "/skill:a4",
        source: "npm:@ryan_nookpi/pi-skill-a4",
        setupKey: "extensions.curated.a4.setup",
        checksDuplicates: true
    )

    static let hairline = PickyCuratedPlugin(
        id: "hairline",
        titleKey: "extensions.curated.hairline.title",
        descriptionKey: "extensions.curated.hairline.description",
        commandName: "/skill:hairline",
        source: "npm:@ryan_nookpi/pi-skill-hairline",
        checksDuplicates: true
    )

    static let curatedDefaults: [PickyCuratedPlugin] = [
        // Retained for existing installations; Picky's built-in `ask_user_question` replaces it.
        // The Hub hides this entry when it is not installed.
        .askUserQuestion,
        // Retained for existing installations and recommendation-change advice.
        // The Hub hides this entry when it is not installed.
        .generativeUI,
        .autoName,
        .delayedAction,
        .cron,
        .memoryLayer,
        .todoWriteOverlay,
        // Retained for existing installations; Pickles bundle subagents.
        // The Hub hides this entry when it is not installed.
        .subagent,
        .clipboard,
        .crossAgent,
        .claudeHooksBridge,
        .webAccess,
        .vccKo,
        // Retained for existing installations and the advice to remove them (Pickles ship both).
        // The Hub hides these entries when they are not installed.
        .bashAsync,
        .enhancedBash,
        .skillCreator,
        .excalidraw,
        .tmuxTerminal,
        // Retained for existing installations; Picky's bundled Picky Chrome skill replaces it.
        // The Hub hides this entry when it is not installed.
        .chromeCDP,
        .a4,
        .hairline
    ]
}

@MainActor
final class PickyCuratedPluginsViewModel: ObservableObject {
    struct Row: Identifiable {
        let plugin: PickyCuratedPlugin
        var status: PickyCuratedPluginInstaller.Status
        var installedVersion: String?
        var hasUpdate: Bool
        var isBusy: Bool
        /// Other installed tools or skills with the same names. Blocks install; warns when installed.
        var conflicts: [PickyPackageConflict] = []
        /// Registry version the update moves to, when agentd resolved it.
        var latestVersion: String? = nil

        var id: String { plugin.id }
    }

    struct MutationOutcome {
        let pluginID: String
        let result: Result<Void, PickyCuratedPluginInstaller.CommandError>
    }

    @Published private(set) var rows: [Row] = []
    @Published private(set) var lastError: String?
    /// Emits each daemon-backed mutation exactly once so consumers can keep
    /// concurrent plugin outcomes attributed to their originating row.
    @Published private(set) var mutationOutcome: MutationOutcome?

    private let plugins: [PickyCuratedPlugin]
    private let statusForSource: (String) -> PickyCuratedPluginInstaller.Status
    private let installedVersionForSource: (String) -> String?
    private let trashItem: (URL) throws -> Void
    /// Configured sources Pi reported as outdated, including packages outside the catalog.
    private(set) var availableUpdateSources: Set<String> = []
    private(set) var latestVersionsBySource: [String: String] = [:]
    /// A successful registry lookup is reused for this long; later appearances
    /// re-query so a release published while Picky stays open still surfaces.
    static let updateCheckFreshness: TimeInterval = 10 * 60
    private let now: () -> Date
    private var lastSuccessfulUpdateCheck: Date?
    /// The first lookup since launch, when nothing is known yet. Later re-checks stay silent.
    @Published private(set) var isCheckingForUpdates = false
    var hasCompletedUpdateCheck: Bool { lastSuccessfulUpdateCheck != nil }
    private var conflictsBySource: [String: [PickyPackageConflict]] = [:]
    private var conflictInspectionGeneration = 0
    var onPluginStateChanged: (() -> Void)?

    init(
        plugins: [PickyCuratedPlugin] = PickyCuratedPlugin.curatedDefaults,
        statusForSource: @escaping (String) -> PickyCuratedPluginInstaller.Status = { PickyCuratedPluginInstaller.status(source: $0) },
        installedVersionForSource: @escaping (String) -> String? = { source in
            guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return nil }
            return PickyCuratedPluginInstaller.installedVersion(source: source)
        },
        trashItem: @escaping (URL) throws -> Void = PickyDuplicateResourceTrash.moveToTrash,
        now: @escaping () -> Date = Date.init
    ) {
        self.plugins = plugins
        self.statusForSource = statusForSource
        self.installedVersionForSource = installedVersionForSource
        self.trashItem = trashItem
        self.now = now
        refresh()
    }

    func refresh() {
        let busyIDs = Set(rows.filter(\.isBusy).map(\.id))
        rows = plugins.map { plugin in
            let status = statusForSource(plugin.source)
            return Row(
                plugin: plugin,
                status: status,
                installedVersion: status.isInstalled ? installedVersionForSource(plugin.source) : nil,
                hasUpdate: status.isInstalled && !status.isPinned && availableUpdateSources.contains(plugin.source),
                isBusy: busyIDs.contains(plugin.id),
                conflicts: conflictsBySource[plugin.source] ?? [],
                latestVersion: latestVersionsBySource[plugin.source]
            )
        }
    }

    @discardableResult
    func install(_ plugin: PickyCuratedPlugin, pluginReloadController: PickyPluginReloadController) -> Bool {
        mutate(plugin, operation: .install, pluginReloadController: pluginReloadController)
    }

    @discardableResult
    func remove(_ plugin: PickyCuratedPlugin, pluginReloadController: PickyPluginReloadController) -> Bool {
        mutate(plugin, operation: .remove, pluginReloadController: pluginReloadController)
    }

    @discardableResult
    func update(_ plugin: PickyCuratedPlugin, pluginReloadController: PickyPluginReloadController) -> Bool {
        mutate(plugin, operation: .update, pluginReloadController: pluginReloadController)
    }

    @discardableResult
    func setup(_ plugin: PickyCuratedPlugin, pluginReloadController: PickyPluginReloadController) -> Bool {
        mutate(plugin, operation: .setup, pluginReloadController: pluginReloadController)
    }

    func checkUpdatesIfNeeded(pluginReloadController: PickyPluginReloadController) {
        guard !isCheckingForUpdates else { return }
        if let lastSuccessfulUpdateCheck,
           now().timeIntervalSince(lastSuccessfulUpdateCheck) < Self.updateCheckFreshness {
            return
        }
        isCheckingForUpdates = true
        Task { [weak self] in
            let result = await pluginReloadController.checkCuratedPackageUpdates()
            guard let self else { return }
            self.isCheckingForUpdates = false
            guard !Task.isCancelled else { return }
            switch result {
            case .success(let updates):
                self.lastSuccessfulUpdateCheck = self.now()
                self.applyAvailableUpdates(updates.sources, latestVersions: updates.latestVersions)
            case .failure:
                break
            }
        }
    }

    /// Removes every other copy agentd marked as removable: other user packages
    /// through Pi's package manager, local folders by moving them to the Trash.
    /// Copies that need a human decision stay listed and are reported as remaining.
    @discardableResult
    func removeDuplicates(_ plugin: PickyCuratedPlugin, pluginReloadController: PickyPluginReloadController) -> Bool {
        let pluginID = plugin.id
        guard let index = rows.firstIndex(where: { $0.plugin.id == pluginID }), !rows[index].isBusy else { return false }
        let conflicts = rows[index].conflicts
        guard conflicts.contains(where: \.isRemovable) else { return false }
        rows[index].isBusy = true
        lastError = nil

        Task { [weak self] in
            var changed = false
            var failures: [String] = []
            var remaining: [String] = []
            var handled = Set<PickyPackageConflict.Removal>()
            for conflict in conflicts {
                let removal = conflict.removal ?? .manual
                guard handled.insert(removal).inserted || removal == .manual else { continue }
                switch removal {
                case .package(let source):
                    switch await pluginReloadController.removeCuratedPackage(source: source) {
                    case .success:
                        changed = true
                    case .failure(let error):
                        changed = changed || error.packageChanged
                        failures.append("\(source): \(error.localizedDescription)")
                    }
                case .trash(let path):
                    do {
                        try self?.trashItem(URL(fileURLWithPath: path))
                        changed = true
                    } catch {
                        failures.append("\(path): \(error.localizedDescription)")
                    }
                case .manual:
                    remaining.append(conflict.ownerPath)
                }
            }
            guard let self, !Task.isCancelled else { return }
            if changed { self.onPluginStateChanged?() }
            if let index = self.rows.firstIndex(where: { $0.plugin.id == pluginID }) {
                self.rows[index].isBusy = false
            }
            self.inspectConflicts(pluginReloadController: pluginReloadController)
            var messages = failures
            if !remaining.isEmpty {
                messages.append(L10n.t("hub.plugins.duplicate.manualRemaining", Array(Set(remaining)).sorted().joined(separator: "\n")))
            }
            let result: Result<Void, PickyCuratedPluginInstaller.CommandError> = messages.isEmpty
                ? .success(())
                : .failure(.failed(messages.joined(separator: "\n")))
            if case .failure(let error) = result { self.lastError = error.localizedDescription }
            self.mutationOutcome = MutationOutcome(pluginID: pluginID, result: result)
        }
        return true
    }

    /// Removes the packages `plugin` replaces, then installs it. agentd refuses the install
    /// while they remain, so a failed removal stops before installing.
    @discardableResult
    func replace(_ sources: [String], with plugin: PickyCuratedPlugin, pluginReloadController: PickyPluginReloadController) -> Bool {
        let pluginID = plugin.id
        guard !sources.isEmpty,
              let index = rows.firstIndex(where: { $0.plugin.id == pluginID }), !rows[index].isBusy else { return false }
        let identities = Set(sources.map(PickyCuratedPluginInstaller.npmPackageIdentity))
        let replacedIndices = rows.indices.filter { identities.contains(PickyCuratedPluginInstaller.npmPackageIdentity(rows[$0].plugin.source)) }
        for busy in [index] + replacedIndices { rows[busy].isBusy = true }
        lastError = nil

        Task { [weak self] in
            var removal: Result<Void, PickyCuratedPluginInstaller.CommandError> = .success(())
            var changed = false
            for source in sources {
                let result = await pluginReloadController.removeCuratedPackage(source: source)
                if case .failure(let error) = result {
                    changed = changed || error.packageChanged
                    removal = result
                    break
                }
                changed = true
            }
            guard let self, !Task.isCancelled else { return }
            if changed { self.onPluginStateChanged?() }
            for replaced in replacedIndices where self.rows.indices.contains(replaced) {
                let source = self.rows[replaced].plugin.source
                self.rows[replaced].isBusy = false
                self.rows[replaced].status = self.statusForSource(source)
                self.rows[replaced].installedVersion = self.rows[replaced].status.isInstalled ? self.installedVersionForSource(source) : nil
            }
            let result: Result<Void, PickyCuratedPluginInstaller.CommandError>
            if case .failure = removal {
                result = removal
            } else {
                result = await pluginReloadController.installCuratedPackage(source: plugin.source)
            }
            guard !Task.isCancelled else { return }
            self.applyMutationResult(pluginID: pluginID, source: plugin.source, operation: .install, result: result)
            self.inspectConflicts(pluginReloadController: pluginReloadController)
        }
        return true
    }

    /// Re-reads duplicate owners from disk. A failed lookup keeps the previous
    /// state; agentd still refuses conflicting installs on its own.
    func inspectConflicts(pluginReloadController: PickyPluginReloadController) {
        let sources = plugins.filter(\.checksDuplicates).map(\.source)
        guard !sources.isEmpty else { return }
        conflictInspectionGeneration += 1
        let generation = conflictInspectionGeneration
        Task { [weak self] in
            let result = await pluginReloadController.inspectCuratedPackageConflicts(sources: sources)
            guard let self, !Task.isCancelled, generation == self.conflictInspectionGeneration,
                  case .success(let conflicts) = result else { return }
            self.applyConflicts(conflicts, inspectedSources: sources)
        }
    }

    func applyConflicts(_ conflicts: [PickyPackageConflict], inspectedSources: [String]) {
        for source in inspectedSources { conflictsBySource[source] = [] }
        for conflict in conflicts { conflictsBySource[conflict.source, default: []].append(conflict) }
        for index in rows.indices {
            rows[index].conflicts = conflictsBySource[rows[index].plugin.source] ?? []
        }
    }

    private enum Operation {
        case install
        case remove
        case update
        case setup

        var changesPackage: Bool {
            switch self {
            case .install, .remove, .update: true
            case .setup: false
            }
        }
    }

    private func mutate(
        _ plugin: PickyCuratedPlugin,
        operation: Operation,
        pluginReloadController: PickyPluginReloadController
    ) -> Bool {
        let pluginID = plugin.id
        let source = plugin.source
        guard let index = rows.firstIndex(where: { $0.plugin.id == pluginID }), !rows[index].isBusy else { return false }
        // agentd refuses these installs too; stopping here keeps the row from flashing busy.
        if operation == .install, !rows[index].conflicts.isEmpty { return false }
        rows[index].isBusy = true
        lastError = nil

        Task { [weak self] in
            let result: Result<Void, PickyCuratedPluginInstaller.CommandError>
            switch operation {
            case .install:
                result = await pluginReloadController.installCuratedPackage(source: source)
            case .remove:
                result = await pluginReloadController.removeCuratedPackage(source: source)
            case .update:
                result = await pluginReloadController.updateCuratedPackage(source: source)
            case .setup:
                result = await pluginReloadController.setupCuratedPackage(source: source)
            }
            guard !Task.isCancelled else { return }
            self?.applyMutationResult(pluginID: pluginID, source: source, operation: operation, result: result)
            if plugin.checksDuplicates {
                self?.inspectConflicts(pluginReloadController: pluginReloadController)
            }
        }
        return true
    }

    private func applyMutationResult(
        pluginID: String,
        source: String,
        operation: Operation,
        result: Result<Void, PickyCuratedPluginInstaller.CommandError>
    ) {
        switch result {
        case .success:
            if operation.changesPackage {
                availableUpdateSources.remove(source)
                onPluginStateChanged?()
            }
            lastError = nil
        case .failure(let error):
            if error.packageChanged {
                availableUpdateSources.remove(source)
                onPluginStateChanged?()
            }
            lastError = error.localizedDescription
        }
        if let index = rows.firstIndex(where: { $0.plugin.id == pluginID }) {
            rows[index].isBusy = false
            rows[index].status = statusForSource(source)
            rows[index].installedVersion = rows[index].status.isInstalled ? installedVersionForSource(source) : nil
            rows[index].hasUpdate = rows[index].status.isInstalled && !rows[index].status.isPinned && availableUpdateSources.contains(source)
        }
        mutationOutcome = MutationOutcome(pluginID: pluginID, result: result)
    }

    /// A package outside the catalog finished updating; drop it until the next check.
    func markUpdateApplied(source: String) {
        guard availableUpdateSources.contains(source) else { return }
        objectWillChange.send()
        availableUpdateSources.remove(source)
        latestVersionsBySource[source] = nil
    }

    func applyAvailableUpdates(_ sources: Set<String>, latestVersions: [String: String] = [:]) {
        availableUpdateSources = sources
        latestVersionsBySource = latestVersions
        for index in rows.indices {
            rows[index].hasUpdate = rows[index].status.isInstalled && !rows[index].status.isPinned && sources.contains(rows[index].plugin.source)
            rows[index].latestVersion = latestVersions[rows[index].plugin.source]
        }
    }
}

struct CompanionPanelExtensionsView: View {
    private enum Route {
        case catalog
        case cronJobs
    }

    @ObservedObject var companionManager: CompanionManager
    /// Reload safety observes only the registry's running aggregate; streamed
    /// messages and other non-status changes cannot redraw this surface.
    let sessionActivity: any PickySessionRunningCountProviding
    @EnvironmentObject private var pluginReloadController: PickyPluginReloadController
    @StateObject private var curatedViewModel = PickyCuratedPluginsViewModel()
    @State private var curatedInfoPopoverPluginID: String?
    @State private var confirmPresented = false
    @State private var pendingBusySnapshot: BusySnapshot = .empty
    @State private var pendingCronRemoval: PickyCuratedPlugin?
    @State private var route: Route = .catalog

    var body: some View {
        Group {
            switch route {
            case .catalog:
                catalogContent
            case .cronJobs:
                PickyCronJobsView(onBack: { route = .catalog })
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var catalogContent: some View {
        VStack(alignment: .leading, spacing: 0) {
            reloadBanner
                .padding(.bottom, pluginReloadController.hasPendingChanges || pluginReloadController.lastResult != nil ? 12 : 0)

            CompanionPanelExtensionsSection()

            Divider()
                .background(DS.Colors.borderSubtle.opacity(0.4))
                .padding(.vertical, 14)

            curatedSection
        }
        .alert(
            L10n.t("status.extensions.reload.confirm.title"),
            isPresented: $confirmPresented,
            actions: {
                Button(L10n.t("status.extensions.reload.confirm.cancel"), role: .cancel) { }
                Button(L10n.t("status.extensions.reload.confirm.proceed"), role: .destructive) {
                    triggerReload()
                }
            },
            message: {
                Text(confirmMessage(for: pendingBusySnapshot))
            }
        )
    }

    // MARK: - Reload banner

    @ViewBuilder
    private var reloadBanner: some View {
        if pluginReloadController.hasPendingChanges {
            pendingReloadCard
        } else if let result = pluginReloadController.lastResult {
            resultCard(result: result)
        }
    }

    private var pendingReloadCard: some View {
        HStack(alignment: .center, spacing: 10) {
            Image(systemName: "arrow.triangle.2.circlepath")
                .pickyFont(size: 12, weight: .semibold)
                .foregroundColor(DS.Colors.accent)
                .frame(width: 16)

            VStack(alignment: .leading, spacing: 2) {
                Text("status.extensions.reload.banner.title")
                    .pickyFont(size: 12, weight: .semibold)
                    .foregroundColor(DS.Colors.textPrimary)
                Text("status.extensions.reload.banner.message")
                    .pickyFont(size: 10.5, weight: .medium)
                    .foregroundColor(DS.Colors.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
                if let lastError = pluginReloadController.lastError {
                    Text(lastError)
                        .pickyFont(size: 10.5, weight: .medium)
                        .foregroundColor(DS.Colors.destructiveText)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }

            Spacer(minLength: 8)

            Button(action: handleReloadTapped) {
                HStack(spacing: 5) {
                    if pluginReloadController.isReloading {
                        ProgressView()
                            .controlSize(.small)
                            .frame(width: 10, height: 10)
                    }
                    Text("status.extensions.reload.banner.button")
                }
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.small)
            .disabled(pluginReloadController.isReloading)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 9)
        .background(
            RoundedRectangle(cornerRadius: DS.CornerRadius.medium, style: .continuous)
                .fill(DS.Colors.accent.opacity(0.12))
        )
        .overlay(
            RoundedRectangle(cornerRadius: DS.CornerRadius.medium, style: .continuous)
                .stroke(DS.Colors.accent.opacity(0.32), lineWidth: 1)
        )
    }

    private func resultCard(result: PickyPluginsReloadedEvent) -> some View {
        HStack(alignment: .center, spacing: 10) {
            Image(systemName: "checkmark.circle.fill")
                .pickyFont(size: 12, weight: .semibold)
                .foregroundColor(DS.Colors.successText)
                .frame(width: 16)
            Text(resultSummary(result: result))
                .pickyFont(size: 11, weight: .medium)
                .foregroundColor(DS.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .background(
            RoundedRectangle(cornerRadius: DS.CornerRadius.medium, style: .continuous)
                .fill(DS.Colors.success.opacity(0.10))
        )
    }

    private func resultSummary(result: PickyPluginsReloadedEvent) -> String {
        // Compose a single sentence describing what reloaded. The daemon
        // already split the work into reloaded / aborted / deferred, so we
        // just stitch those counts into one human-readable line.
        var fragments: [String] = []
        if result.pickyReloaded { fragments.append(L10n.t("status.extensions.reload.result.picky")) }
        if result.pickleReloadedCount > 0 {
            fragments.append(L10n.t("status.extensions.reload.result.pickleReloaded", Int64(result.pickleReloadedCount)))
        }
        if result.pickleAbortedCount > 0 {
            fragments.append(L10n.t("status.extensions.reload.result.pickleAborted", Int64(result.pickleAbortedCount)))
        }
        if result.pickleDeferredCount > 0 {
            fragments.append(L10n.t("status.extensions.reload.result.pickleDeferred", Int64(result.pickleDeferredCount)))
        }
        if fragments.isEmpty { return L10n.t("status.extensions.reload.result.nothing") }
        return fragments.joined(separator: ", ")
    }

    // MARK: - Reload flow

    private func handleReloadTapped() {
        let snapshot = computeBusySnapshot()
        pendingBusySnapshot = snapshot
        if snapshot.hasAny {
            confirmPresented = true
        } else {
            triggerReload()
        }
    }

    private func triggerReload() {
        Task { await pluginReloadController.reload() }
    }

    private func computeBusySnapshot() -> BusySnapshot {
        // Status == .running covers both regular streaming and Pi compaction,
        // because compaction surfaces as a sub-state of `running` on the
        // Picky side. The agentd reloadPlugins method differentiates the two
        // and aborts streaming vs deferring compacting sessions.
        let runningPickles = sessionActivity.runningSessionCount
        // Main is busy when the voice machine is past idle. .listening
        // and .processing both involve in-flight work that a session.update
        // would interrupt; .responding is the audible speech the user wants to
        // cut off when they hit Reload.
        let mainBusy = companionManager.voiceState != .idle
        return BusySnapshot(runningPickles: runningPickles, mainBusy: mainBusy)
    }

    private func confirmMessage(for snapshot: BusySnapshot) -> String {
        if snapshot.runningPickles > 0 && snapshot.mainBusy {
            return L10n.t("status.extensions.reload.confirm.message.both", Int64(snapshot.runningPickles))
        } else if snapshot.runningPickles > 0 {
            return L10n.t("status.extensions.reload.confirm.message.pickles", Int64(snapshot.runningPickles))
        } else if snapshot.mainBusy {
            return L10n.t("status.extensions.reload.confirm.message.main")
        } else {
            // Shouldn't reach here (we only show confirm when snapshot.hasAny),
            // but fall back gracefully.
            return L10n.t("status.extensions.reload.confirm.message.generic")
        }
    }

    /// Curated third-party Pi packages. These are installed through agentd's
    /// bundled Pi SDK rather than copied from the app bundle, so Pi remains the
    /// source of truth for package resolution and settings updates.
    private var curatedSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("extensions.curated.heading")
                .pickyFont(size: 11, weight: .semibold)
                .foregroundColor(DS.Colors.textSecondary)
                .textCase(.uppercase)
                .tracking(0.4)

            VStack(alignment: .leading, spacing: 8) {
                ForEach(curatedViewModel.rows) { row in
                    curatedPluginRow(row)
                }
            }

            if let lastError = curatedViewModel.lastError {
                Text(lastError)
                    .pickyFont(size: 10.5, weight: .medium)
                    .foregroundColor(DS.Colors.destructiveText)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .onAppear {
            curatedViewModel.refresh()
            curatedViewModel.onPluginStateChanged = { [weak controller = pluginReloadController] in
                controller?.notePluginsChanged()
            }
            curatedViewModel.checkUpdatesIfNeeded(pluginReloadController: pluginReloadController)
        }
        .alert(
            L10n.t("extensions.cron.remove.confirm.title"),
            isPresented: Binding(
                get: { pendingCronRemoval != nil },
                set: { if !$0 { pendingCronRemoval = nil } }
            ),
            actions: {
                Button(L10n.t("extensions.cron.remove.confirm.cancel"), role: .cancel) {
                    pendingCronRemoval = nil
                }
                Button(L10n.t("extensions.cron.remove.confirm.proceed"), role: .destructive) {
                    if let plugin = pendingCronRemoval {
                        curatedViewModel.remove(plugin, pluginReloadController: pluginReloadController)
                    }
                    pendingCronRemoval = nil
                }
            },
            message: {
                Text("extensions.cron.remove.confirm.message")
            }
        )
    }

    private func curatedPluginRow(_ row: PickyCuratedPluginsViewModel.Row) -> some View {
        HStack(alignment: .center, spacing: 8) {
            Image(systemName: "sparkles")
                .pickyFont(size: 10.5, weight: .medium)
                .foregroundColor(DS.Colors.textTertiary)
                .frame(width: 14, alignment: .center)

            Text(LocalizedStringKey(row.plugin.titleKey))
                .pickyFont(size: 11.5, weight: .semibold)
                .foregroundColor(DS.Colors.textSecondary)
                .lineLimit(1)
                .truncationMode(.tail)
                .layoutPriority(1)

            Text(row.plugin.commandName)
                .pickyFont(size: 10, weight: .medium)
                .foregroundColor(DS.Colors.textTertiary)
                .padding(.horizontal, 5)
                .padding(.vertical, 1.5)
                .background(
                    Capsule(style: .continuous)
                        .fill(DS.Colors.textTertiary.opacity(0.12))
                )
                .fixedSize()

            curatedInfoButton(for: row)

            if row.status.isInstalled {
                curatedBadgePill(
                    text: L10n.t("status.extensions.state.installed"),
                    foreground: DS.Colors.successText,
                    background: DS.Colors.success.opacity(0.18)
                )
            }

            Spacer(minLength: 6)

            curatedActionButton(for: row)
                .fixedSize()
        }
    }

    @ViewBuilder
    private func curatedInfoButton(for row: PickyCuratedPluginsViewModel.Row) -> some View {
        let isOpen = curatedInfoPopoverPluginID == row.plugin.id
        let description = L10n.t(row.plugin.descriptionKey)
        Button(action: {
            curatedInfoPopoverPluginID = isOpen ? nil : row.plugin.id
        }) {
            Image(systemName: "info.circle")
                .pickyFont(size: 10, weight: .medium)
                .foregroundColor(DS.Colors.textTertiary)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help(description)
        .accessibilityLabel(description)
        .pickyInstantPopover(
            isPresented: Binding(
                get: { curatedInfoPopoverPluginID == row.plugin.id },
                set: { presented in
                    if !presented, curatedInfoPopoverPluginID == row.plugin.id { curatedInfoPopoverPluginID = nil }
                }
            ),
            arrowEdge: .bottom
        ) {
            Text(description)
                .pickyFont(size: 11.5, weight: .medium)
                .foregroundColor(DS.Colors.textPrimary)
                .multilineTextAlignment(.leading)
                .padding(12)
                .frame(width: 260, alignment: .leading)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    @ViewBuilder
    private func curatedActionButton(for row: PickyCuratedPluginsViewModel.Row) -> some View {
        if row.status.isInstalled {
            if row.plugin.kind == .cron {
                HStack(spacing: DS.Spacing.space1) {
                    Button(L10n.t("extensions.cron.action.viewJobs")) {
                        route = .cronJobs
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                    .disabled(row.isBusy)

                    Menu {
                        Button(L10n.t("extensions.cron.action.setupDaemon")) {
                            curatedViewModel.setup(row.plugin, pluginReloadController: pluginReloadController)
                        }
                        if row.hasUpdate {
                            Button(L10n.t("status.extensions.action.update")) {
                                curatedViewModel.update(row.plugin, pluginReloadController: pluginReloadController)
                            }
                        }
                        Divider()
                        Button(L10n.t("status.extensions.action.remove"), role: .destructive) {
                            pendingCronRemoval = row.plugin
                        }
                    } label: {
                        if row.isBusy {
                            ProgressView()
                                .controlSize(.small)
                        } else {
                            Image(systemName: "ellipsis.circle")
                                .accessibilityLabel(L10n.t("extensions.cron.action.more"))
                        }
                    }
                    .menuStyle(.borderlessButton)
                    .controlSize(.small)
                    .disabled(row.isBusy)
                    .help(L10n.t("extensions.cron.action.more"))
                }
            } else {
                HStack(spacing: 6) {
                    if row.hasUpdate {
                        Button(action: { curatedViewModel.update(row.plugin, pluginReloadController: pluginReloadController) }) {
                            curatedButtonLabel(text: "status.extensions.action.update", isBusy: row.isBusy)
                        }
                        .buttonStyle(.bordered)
                        .controlSize(.small)
                        .disabled(row.isBusy)
                    }

                    Button(action: { curatedViewModel.remove(row.plugin, pluginReloadController: pluginReloadController) }) {
                        curatedButtonLabel(text: "status.extensions.action.remove", isBusy: row.isBusy)
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                    .disabled(row.isBusy)
                }
            }
        } else {
            Button(action: { curatedViewModel.install(row.plugin, pluginReloadController: pluginReloadController) }) {
                curatedButtonLabel(text: "status.extensions.action.install", isBusy: row.isBusy)
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.small)
            .disabled(row.isBusy || !row.conflicts.isEmpty)
        }
    }

    private func curatedButtonLabel(text: LocalizedStringKey, isBusy: Bool) -> some View {
        HStack(spacing: 5) {
            if isBusy {
                ProgressView()
                    .controlSize(.small)
                    .frame(width: 10, height: 10)
            }
            Text(text)
                .fixedSize()
        }
        .fixedSize()
    }

    private func curatedBadgePill(text: String, foreground: Color, background: Color) -> some View {
        Text(text)
            .font(PickyHUDTypography.badgeSemibold)
            .foregroundColor(foreground)
            .lineLimit(1)
            .padding(.horizontal, 6)
            .padding(.vertical, 1.5)
            .background(
                Capsule(style: .continuous).fill(background)
            )
            .fixedSize()
    }

    struct BusySnapshot: Equatable {
        let runningPickles: Int
        let mainBusy: Bool
        var hasAny: Bool { runningPickles > 0 || mainBusy }
        static let empty = BusySnapshot(runningPickles: 0, mainBusy: false)
    }
}
