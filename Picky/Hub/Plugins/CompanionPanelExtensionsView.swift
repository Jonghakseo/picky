//
//  CompanionPanelExtensionsView.swift
//  Picky
//
//  Curated third-party plugin catalog and the view model that installs,
//  updates, and removes them.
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

    /// One language edition of a plugin published once per language under the same tool and skill names.
    /// The catalog offers a single edition of a family (`PickyPluginLanguageEditions`).
    struct LanguageEdition: Equatable {
        /// Shared by every edition of the same plugin.
        let family: String
        /// Language the plugin's own text is written in, as a language code such as `ko`.
        let languageCode: String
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
    /// Set when the same plugin is also published in other languages.
    let languageEdition: LanguageEdition?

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
        replacesSources: [String] = [],
        languageEdition: LanguageEdition? = nil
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
        self.languageEdition = languageEdition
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
        kind: .cron,
        checksDuplicates: true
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

    /// Six engineering skills (principles, bug fix, refactor, performance, design, blast radius) published once per
    /// language under the same skill names. `commandName` lists every skill so a search for one of them finds the card.
    static let rigorousEngineeringKo = rigorousEngineering(languageCode: "ko", titleKey: "extensions.curated.rigorousEngineeringKo.title")
    static let rigorousEngineeringEn = rigorousEngineering(languageCode: "en", titleKey: "extensions.curated.rigorousEngineeringEn.title")

    private static func rigorousEngineering(languageCode: String, titleKey: String) -> PickyCuratedPlugin {
        PickyCuratedPlugin(
            id: "rigorous-engineering-\(languageCode)",
            titleKey: titleKey,
            descriptionKey: "extensions.curated.rigorousEngineering.description",
            commandName: "/skill:engineering-principles /skill:bug-fix /skill:refactor /skill:perf /skill:architect /skill:blast-radius",
            source: "npm:@ryan_nookpi/pi-skill-rigorous-engineering-\(languageCode)",
            checksDuplicates: true,
            languageEdition: LanguageEdition(family: "rigorous-engineering", languageCode: languageCode)
        )
    }

    static let curatedDefaults: [PickyCuratedPlugin] = [
        // Retained for existing installations; Picky's built-in `ask_user_question` replaces it.
        // The Hub hides this entry when it is not installed.
        .askUserQuestion,
        // Retained for existing installations and recommendation-change advice.
        // The Hub hides this entry when it is not installed.
        .generativeUI,
        // Retained for existing installations and the advice to remove it; Picky names Pickles itself.
        // The Hub hides this entry when it is not installed.
        .autoName,
        .delayedAction,
        .cron,
        // Retained for existing installations and the advice to remove it; memory is part of Picky.
        // The Hub hides this entry when it is not installed.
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
        .hairline,
        // One of the two is offered, by the user's language (`PickyPluginLanguageEditions`).
        .rigorousEngineeringKo,
        .rigorousEngineeringEn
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
