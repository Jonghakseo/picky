//
//  PickyHubPluginCatalog.swift
//  Picky
//
//  Catalog metadata (category, provider, use cases) layered on top of the
//  curated and bundled plugin lists, plus the shared search/filter model.
//  Bundled resources use the local installers; curated packages retain the
//  daemon-backed package flow.
//

import Combine
import Foundation
import SwiftUI

enum PickyHubPluginCategory: String, CaseIterable, Identifiable {
    case development
    case research
    case taskManagement
    case content

    var id: String { rawValue }

    var titleKey: LocalizedStringKey {
        switch self {
        case .development: "hub.plugins.category.development"
        case .research: "hub.plugins.category.research"
        case .taskManagement: "hub.plugins.category.taskManagement"
        case .content: "hub.plugins.category.content"
        }
    }

    var title: String {
        switch self {
        case .development: L10n.t("hub.plugins.category.development")
        case .research: L10n.t("hub.plugins.category.research")
        case .taskManagement: L10n.t("hub.plugins.category.taskManagement")
        case .content: L10n.t("hub.plugins.category.content")
        }
    }
}

private extension PickyFileSkill {
    var symbol: String {
        switch self {
        case .pdf: "doc.text"
        case .spreadsheets: "tablecells"
        case .presentations: "rectangle.on.rectangle"
        case .documents: "doc.richtext"
        case .templateCreator: "doc.on.doc"
        case .visualize: "chart.bar"
        }
    }

    var setupKey: String {
        switch self {
        case .templateCreator, .visualize: "status.extensions.\(rawValue).setup"
        default: "status.extensions.office.setup"
        }
    }
}

struct PickyHubPluginMetadata: Equatable {
    let category: PickyHubPluginCategory
    let provider: String
    let systemImage: String
    let useCaseKeys: [String]

    static let byPluginID: [String: PickyHubPluginMetadata] = [
        "picky-handoff": .init(
            category: .taskManagement, provider: "Picky", systemImage: "arrow.up.forward.app", useCaseKeys: ["hub.plugins.useCase.pickyHandoff.1", "hub.plugins.useCase.pickyHandoff.2"]
        ),
        "picky-cli": .init(category: .taskManagement, provider: "Picky", systemImage: "terminal", useCaseKeys: ["hub.plugins.useCase.pickyCLI.1", "hub.plugins.useCase.pickyCLI.2"]),
        "picky-device": .init(category: .taskManagement, provider: "Picky", systemImage: "cursorarrow.click", useCaseKeys: ["hub.plugins.useCase.pickyDevice.1", "hub.plugins.useCase.pickyDevice.2"]),
        "picky-chrome": .init(category: .taskManagement, provider: "Picky", systemImage: "globe", useCaseKeys: ["hub.plugins.useCase.pickyChrome.1", "hub.plugins.useCase.pickyChrome.2"]),
        "picky-auto-delivery": .init(category: .taskManagement, provider: "Picky", systemImage: "signpost.right.and.left", useCaseKeys: ["hub.plugins.useCase.pickyAutoDelivery.1", "hub.plugins.useCase.pickyAutoDelivery.2"]),
        "picky-ui-customise": .init(category: .taskManagement, provider: "Picky", systemImage: "paintpalette", useCaseKeys: ["hub.plugins.useCase.pickyUICustomise.1", "hub.plugins.useCase.pickyUICustomise.2"]),
        "diff-review": .init(category: .development, provider: "@ryan_nookpi", systemImage: "arrow.left.arrow.right.square", useCaseKeys: ["hub.plugins.useCase.diffReview.1", "hub.plugins.useCase.diffReview.2"]),
        "ask-user-question": .init(category: .taskManagement, provider: "@ryan_nookpi", systemImage: "questionmark.bubble", useCaseKeys: ["hub.plugins.useCase.askUserQuestion.1", "hub.plugins.useCase.askUserQuestion.2"]),
        "generative-ui": .init(category: .content, provider: "@ryan_nookpi", systemImage: "rectangle.3.group", useCaseKeys: ["hub.plugins.useCase.generativeUI.1", "hub.plugins.useCase.generativeUI.2"]),
        "auto-name": .init(category: .taskManagement, provider: "@ryan_nookpi", systemImage: "textformat.abc", useCaseKeys: ["hub.plugins.useCase.autoName.1", "hub.plugins.useCase.autoName.2"]),
        "delayed-action": .init(category: .taskManagement, provider: "@ryan_nookpi", systemImage: "clock.arrow.circlepath", useCaseKeys: ["hub.plugins.useCase.delayedAction.1", "hub.plugins.useCase.delayedAction.2"]),
        "cron": .init(category: .taskManagement, provider: "@ryan_nookpi", systemImage: "calendar.badge.clock", useCaseKeys: ["hub.plugins.useCase.cron.1", "hub.plugins.useCase.cron.2"]),
        "memory-layer": .init(category: .research, provider: "@ryan_nookpi", systemImage: "brain", useCaseKeys: ["hub.plugins.useCase.memoryLayer.1", "hub.plugins.useCase.memoryLayer.2"]),
        "todo-write-overlay": .init(category: .taskManagement, provider: "@ryan_nookpi", systemImage: "checklist", useCaseKeys: ["hub.plugins.useCase.todoWriteOverlay.1", "hub.plugins.useCase.todoWriteOverlay.2"]),
        "subagent": .init(category: .development, provider: "@ryan_nookpi", systemImage: "person.2", useCaseKeys: ["hub.plugins.useCase.subagent.1", "hub.plugins.useCase.subagent.2"]),
        "clipboard": .init(category: .content, provider: "@ryan_nookpi", systemImage: "doc.on.clipboard", useCaseKeys: ["hub.plugins.useCase.clipboard.1", "hub.plugins.useCase.clipboard.2"]),
        "cross-agent": .init(category: .development, provider: "@ryan_nookpi", systemImage: "arrow.triangle.branch", useCaseKeys: ["hub.plugins.useCase.crossAgent.1", "hub.plugins.useCase.crossAgent.2"]),
        "claude-hooks-bridge": .init(category: .development, provider: "@ryan_nookpi", systemImage: "link", useCaseKeys: ["hub.plugins.useCase.claudeHooksBridge.1", "hub.plugins.useCase.claudeHooksBridge.2"]),
        "web-access": .init(category: .research, provider: "@ryan_nookpi", systemImage: "globe", useCaseKeys: ["hub.plugins.useCase.webAccess.1", "hub.plugins.useCase.webAccess.2"]),
        "vcc-ko": .init(category: .taskManagement, provider: "@ryan_nookpi", systemImage: "archivebox", useCaseKeys: ["hub.plugins.useCase.vccKo.1", "hub.plugins.useCase.vccKo.2"]),
        "bash-async": .init(category: .development, provider: "@ryan_nookpi", systemImage: "hourglass", useCaseKeys: ["hub.plugins.useCase.enhancedBash.1", "hub.plugins.useCase.enhancedBash.2"]),
        "enhanced-bash": .init(category: .development, provider: "@ryan_nookpi", systemImage: "hourglass", useCaseKeys: ["hub.plugins.useCase.enhancedBash.1", "hub.plugins.useCase.enhancedBash.2"]),
        "skill-creator": .init(category: .development, provider: "@ryan_nookpi", systemImage: "wand.and.stars", useCaseKeys: ["hub.plugins.useCase.skillCreator.1", "hub.plugins.useCase.skillCreator.2"]),
        "excalidraw": .init(category: .content, provider: "@ryan_nookpi", systemImage: "scribble.variable", useCaseKeys: ["hub.plugins.useCase.excalidraw.1", "hub.plugins.useCase.excalidraw.2"]),
        "tmux-terminal": .init(category: .development, provider: "@ryan_nookpi", systemImage: "apple.terminal", useCaseKeys: ["hub.plugins.useCase.tmuxTerminal.1", "hub.plugins.useCase.tmuxTerminal.2"]),
        "chrome-cdp": .init(category: .development, provider: "@ryan_nookpi", systemImage: "safari", useCaseKeys: ["hub.plugins.useCase.chromeCDP.1", "hub.plugins.useCase.chromeCDP.2"]),
        "a4": .init(category: .content, provider: "@ryan_nookpi", systemImage: "doc.richtext", useCaseKeys: ["hub.plugins.useCase.a4.1", "hub.plugins.useCase.a4.2"]),
        "hairline": .init(category: .content, provider: "@ryan_nookpi", systemImage: "cube.transparent", useCaseKeys: ["hub.plugins.useCase.hairline.1", "hub.plugins.useCase.hairline.2"]),
        "rigorous-engineering-ko": rigorousEngineering,
        "rigorous-engineering-en": rigorousEngineering,
    ]

    /// Both language editions describe the same skills.
    private static let rigorousEngineering = PickyHubPluginMetadata(
        category: .development, provider: "@ryan_nookpi", systemImage: "checkmark.seal",
        useCaseKeys: ["hub.plugins.useCase.rigorousEngineering.1", "hub.plugins.useCase.rigorousEngineering.2"]
    )

    static let fallback = PickyHubPluginMetadata(category: .development, provider: "npm", systemImage: "puzzlepiece.extension", useCaseKeys: [])

    static func metadata(for plugin: PickyCuratedPlugin) -> PickyHubPluginMetadata {
        if let skill = PickyFileSkill(rawValue: plugin.id) {
            return .init(category: .content, provider: "Picky", systemImage: skill.symbol,
                         useCaseKeys: ["hub.plugins.useCase.\(skill.rawValue).1", "hub.plugins.useCase.\(skill.rawValue).2"])
        }
        return byPluginID[plugin.id] ?? fallback
    }
}

/// One catalog entry as the pages render it.
struct PickyHubPluginItem: Identifiable, Equatable {
    let plugin: PickyCuratedPlugin
    let metadata: PickyHubPluginMetadata
    let status: PickyCuratedPluginInstaller.Status
    let installedVersion: String?
    let errorMessage: String?
    let successMessage: String?
    let progressMessage: String?
    let hasUpdate: Bool
    let isBusy: Bool
    var bundledStatus: PickyBundledPluginStatus?
    var modifiedSkill: PickySkillInstaller.Revision?
    var allowsBulkUpdate: Bool { hasUpdate && modifiedSkill == nil }
    /// Other installed copies of this plugin's tools or skills (curated packages only).
    var conflicts: [PickyPackageConflict] = []
    /// Registry version an available update moves to (curated packages only, when known).
    var latestVersion: String? = nil
    /// Retired catalog entries remain manageable for their existing users.
    var recommendation: PickyPluginRecommendation? = nil
    /// Shown instead of the localized catalog title, for packages installed outside the catalog.
    var displayTitle: String? = nil
    /// Set for a package installed outside the catalog; it appears only in the update list.
    var externalResourceID: String? = nil
    /// The main agent's name, for a description that names it (`%@` in the wording). Nil when the description names no one.
    var summaryMainAgentName: String? = nil
    /// Another language edition of this plugin is the one the catalog offers (`PickyPluginLanguageEditions`).
    var isUnofferedLanguageEdition = false

    /// Cron is part of Picky, never something to pick from the catalog; the installed list and the calendar manage it.
    var isVisibleInCatalog: Bool {
        guard externalResourceID == nil, plugin.kind != .cron, !isUnofferedLanguageEdition else { return false }
        return recommendation == nil || isInstalled || isBusy || errorMessage != nil
    }

    /// Other copies that come from a package this plugin replaces. Installing removes them,
    /// so they do not block the install. Once both are installed they are plain duplicates.
    var replacedConflicts: [PickyPackageConflict] {
        guard !isInstalled, !plugin.replacesSources.isEmpty else { return [] }
        let replaced = Set(plugin.replacesSources.map { PickyCuratedPluginInstaller.npmPackageIdentity($0) })
        return conflicts.filter { conflict in
            guard case .package(let source)? = conflict.removal else { return false }
            return replaced.contains(PickyCuratedPluginInstaller.npmPackageIdentity(source))
        }
    }
    /// Package sources the install removes first, in a stable order.
    var replacedPackageSources: [String] {
        Array(Set(replacedConflicts.compactMap { conflict -> String? in
            if case .package(let source)? = conflict.removal { return source }
            return nil
        })).sorted()
    }
    /// Copies that stop the install or need the user to remove them.
    var blockingConflicts: [PickyPackageConflict] {
        let replaced = replacedConflicts
        return replaced.isEmpty ? conflicts : conflicts.filter { !replaced.contains($0) }
    }

    var canInstall: Bool {
        guard recommendation == nil, externalResourceID == nil, !isUnofferedLanguageEdition else { return false }
        guard let bundledStatus else { return !isInstalled && blockingConflicts.isEmpty }
        return bundledStatus == .notInstalled || bundledStatus == .legacySymlink
    }
    /// Cron is part of Picky: the primary daemon installs it and refuses to remove it.
    var canRemove: Bool {
        if plugin.kind == .cron { return false }
        guard let bundledStatus else { return isInstalled }
        return bundledStatus == .installed || bundledStatus == .outdated
    }
    var statusLabel: String {
        if !blockingConflicts.isEmpty { return L10n.t("hub.plugins.duplicate.badge") }
        switch bundledStatus {
        case .outdated: return L10n.t("status.extensions.state.outdated")
        case .legacySymlink: return L10n.t("status.extensions.badge.legacySymlink")
        case .developerOverride: return L10n.t("status.extensions.badge.developerOverride")
        case .conflict: return L10n.t("status.extensions.badge.conflict")
        default: return L10n.t(isInstalled ? "hub.plugins.detail.installed" : "hub.plugins.detail.notInstalled")
        }
    }
    var statusTone: PickyHubInlineStatusTone {
        if !blockingConflicts.isEmpty { return .warning }
        switch bundledStatus {
        case .conflict: return .error
        case .legacySymlink, .outdated: return .warning
        default: return .neutral
        }
    }
    var statusExplanation: String? {
        if let modifiedSkill {
            return L10n.t(modifiedSkill.fingerprint == nil ? "hub.skills.unverified" : "hub.skills.reviewAtTop")
        }
        if !blockingConflicts.isEmpty {
            // Owners are paths, not translatable text; one line per other copy.
            let owners = Array(Set(blockingConflicts.map(\.ownerPath))).sorted().joined(separator: "\n")
            return L10n.t(isInstalled ? "hub.plugins.duplicate.installed" : "hub.plugins.duplicate.blocked", owners)
        }
        switch bundledStatus {
        case .developerOverride(let target): return L10n.t("status.extensions.state.developerOverride", target)
        case .conflict(let reason): return L10n.t("status.extensions.state.conflict", reason)
        case .legacySymlink: return L10n.t("status.extensions.state.legacySymlink")
        default: break
        }
        if let replaced = replacedPluginTitles.first {
            return L10n.t("hub.plugins.replace.explanation", replaced)
        }
        return nil
    }

    /// Titles of the curated plugins this install removes, or their package names.
    var replacedPluginTitles: [String] {
        replacedPackageSources.map { source in
            let identity = PickyCuratedPluginInstaller.npmPackageIdentity(source)
            if let plugin = PickyCuratedPlugin.curatedDefaults.first(where: { PickyCuratedPluginInstaller.npmPackageIdentity($0.source) == identity }) {
                return L10n.t(plugin.titleKey)
            }
            return String(identity.dropFirst("npm:".count))
        }
    }

    var id: String { plugin.id }
    var title: String { displayTitle ?? L10n.t(plugin.titleKey) }
    var summary: String {
        guard let summaryMainAgentName else { return L10n.t(plugin.descriptionKey) }
        return L10n.t(plugin.descriptionKey, summaryMainAgentName)
    }
    var useCases: [String] { metadata.useCaseKeys.map { L10n.t($0) } }
    var setupInstructions: String? { plugin.setupKey.map { L10n.t($0) } }
    /// At least one other copy can be removed without a manual step.
    /// A setting Picky lists among its bundled plugins (`PickyBundledFeature`), not files in the Pi folder.
    var isBundledFeature: Bool { plugin.source.hasPrefix("bundled:\(PickyBundledPluginKind.feature.rawValue):") }
    var canRemoveDuplicates: Bool { bundledStatus == nil && blockingConflicts.contains(where: \.isRemovable) }
    var isInstalled: Bool { status.isInstalled }
    /// "카테고리 · 제공자" (version is appended by the page when known).
    var metaLine: String { "\(metadata.category.title) · \(metadata.provider)" }

    static func == (lhs: PickyHubPluginItem, rhs: PickyHubPluginItem) -> Bool {
        lhs.plugin.id == rhs.plugin.id
            && lhs.status == rhs.status
            && lhs.installedVersion == rhs.installedVersion
            && lhs.errorMessage == rhs.errorMessage
            && lhs.successMessage == rhs.successMessage
            && lhs.progressMessage == rhs.progressMessage
            && lhs.hasUpdate == rhs.hasUpdate
            && lhs.isBusy == rhs.isBusy
            && lhs.bundledStatus == rhs.bundledStatus && lhs.modifiedSkill == rhs.modifiedSkill
            && lhs.conflicts == rhs.conflicts
            && lhs.latestVersion == rhs.latestVersion
            && lhs.recommendation == rhs.recommendation
            && lhs.displayTitle == rhs.displayTitle
            && lhs.externalResourceID == rhs.externalResourceID
            && lhs.summaryMainAgentName == rhs.summaryMainAgentName
            && lhs.isUnofferedLanguageEdition == rhs.isUnofferedLanguageEdition
    }
}

@MainActor
final class PickyHubPluginCatalogViewModel: ObservableObject {
    @Published var query = ""
    @Published var category: PickyHubPluginCategory?
    /// The Plugins page tab. `nil` lists extensions and skills together.
    @Published var resourceKind: PickyCuratedPlugin.ResourceKind?
    /// Human-readable outcome of the latest completed action, for the live region.
    @Published private(set) var feedback: String?
    @Published private(set) var feedbackIsError = false
    @Published private(set) var feedbackPluginID: String?
    /// Retained for existing consumers. Hub surfaces errors by plugin ID instead.
    @Published private(set) var lastError: String?

    let curated: PickyCuratedPluginsViewModel
    let bundled: PickyExtensionsSectionViewModel?
    /// Everything Pi loads, including packages and folders outside the catalog. Absent in tests
    /// that only exercise the catalog.
    let installed: PickyHubInstalledResourcesViewModel?
    /// The subagent switch and roles, which the installed lists show beside Pi's own resources. Absent in tests that do not need them.
    let subagents: PickyHubSubagentsViewModel?
    /// The main agent's current name, which the descriptions of the app-operating skills use. Absent in tests that do not need it.
    private let mainAgentIdentity: PickyMainAgentIdentityStore?
    /// The language Picky shows now, which decides the edition offered of a plugin published once per language.
    private let preferredLanguageCode: @MainActor () -> String?
    private let pluginReloadController: PickyPluginReloadController
    /// Source of each package outside the catalog with an update in flight.
    private var externalUpdateSources: [String: String] = [:]
    private let recommendations: [PickyPluginRecommendation]
    private let defaults: UserDefaults
    private static let keptRecommendationsKey = "picky.hub.plugins.keptRecommendations"
    @Published private var keptRecommendationIDs: Set<String>
    private var cancellables: Set<AnyCancellable> = []
    private var pendingFeedbackByPluginID: [String: PendingFeedback] = [:]
    private var failedRetriesByPluginID: [String: () -> Void] = [:]
    @Published private var errorsByPluginID: [String: String] = [:]
    @Published private var successesByPluginID: [String: String] = [:]
    /// Plugins updated since the page appeared, so their row reads "Done" instead of vanishing.
    @Published private var updatedPluginIDs: [String] = []
    @Published private var bulkUpdate: BulkUpdate?

    /// "Update All" runs one update at a time; agentd serializes package mutations anyway.
    private struct BulkUpdate {
        var queue: [String]
        var currentID: String?
        let total: Int
        var finished = 0
    }

    private struct PendingFeedback {
        let successKey: String
        let progressMessage: String?
        let title: String
        let retry: (() -> Void)?
    }
    /// Dashboard recommendation pool, in priority order. Plugins Picky already ships stay out of it.
    static let recommendedIDs = [
        "web-access", "excalidraw", "vcc-ko", "clipboard",
    ]

    init(curated: PickyCuratedPluginsViewModel, pluginReloadController: PickyPluginReloadController,
         bundled: PickyExtensionsSectionViewModel? = nil,
         defaults: UserDefaults = PickyRuntimeEnvironment.userDefaults,
         recommendations: [PickyPluginRecommendation] = PickyPluginRecommendation.current,
         installed: PickyHubInstalledResourcesViewModel? = nil,
         subagents: PickyHubSubagentsViewModel? = nil,
         mainAgentIdentity: PickyMainAgentIdentityStore? = nil,
         preferredLanguageCode: @escaping @MainActor () -> String? = {
             LocaleManager.shared.effectiveLocale.language.languageCode?.identifier
         }) {
        self.defaults = defaults
        self.mainAgentIdentity = mainAgentIdentity
        self.preferredLanguageCode = preferredLanguageCode
        self.recommendations = recommendations
        self.keptRecommendationIDs = Set(defaults.stringArray(forKey: Self.keptRecommendationsKey) ?? [])
        self.bundled = bundled
        self.curated = curated
        self.installed = installed
        self.subagents = subagents
        self.pluginReloadController = pluginReloadController
        mainAgentIdentity?.objectWillChange
            .sink { [weak self] _ in self?.objectWillChange.send() }
            .store(in: &cancellables)
        subagents?.objectWillChange
            .sink { [weak self] _ in self?.objectWillChange.send() }
            .store(in: &cancellables)
        subagents?.onPluginStateChanged = { [pluginReloadController] in
            pluginReloadController.notePluginsChanged()
        }
        bundled?.onSubagentSkillsInstalled = { [weak installed] in
            guard let installed, installed.hasLoaded else { return }
            Task { await installed.refresh() }
        }
        installed?.objectWillChange
            .sink { [weak self] _ in self?.objectWillChange.send() }
            .store(in: &cancellables)
        installed?.$mutationOutcome
            .compactMap { $0 }
            .receive(on: RunLoop.main)
            .sink { [weak self] outcome in self?.handleMutation(outcome) }
            .store(in: &cancellables)
        bundled?.objectWillChange
            .sink { [weak self] _ in self?.objectWillChange.send() }
            .store(in: &cancellables)
        bundled?.$mutationOutcome
            .compactMap { $0 }
            .receive(on: RunLoop.main)
            .sink { [weak self] outcome in self?.handleMutation(outcome) }
            .store(in: &cancellables)
        bundled?.onPluginStateChanged = { [pluginReloadController] in
            pluginReloadController.notePluginsChanged()
        }
        curated.objectWillChange
            .sink { [weak self] _ in self?.objectWillChange.send() }
            .store(in: &cancellables)
        curated.$mutationOutcome
            .compactMap { $0 }
            .receive(on: RunLoop.main)
            .sink { [weak self] outcome in self?.handleMutation(outcome) }
            .store(in: &cancellables)
        curated.onPluginStateChanged = { [pluginReloadController] in
            pluginReloadController.notePluginsChanged()
        }
    }

    var items: [PickyHubPluginItem] {
        var catalogItems = bundledItems + curated.rows.map { row in
            PickyHubPluginItem(
                plugin: row.plugin,
                metadata: PickyHubPluginMetadata.metadata(for: row.plugin),
                status: row.status,
                installedVersion: row.installedVersion,
                errorMessage: errorsByPluginID[row.id],
                successMessage: successesByPluginID[row.id],
                progressMessage: pendingFeedbackByPluginID[row.id]?.progressMessage,
                hasUpdate: row.hasUpdate,
                isBusy: row.isBusy || pendingFeedbackByPluginID[row.id] != nil,
                conflicts: row.conflicts,
                latestVersion: row.hasUpdate ? row.latestVersion : nil,
                recommendation: recommendations.first { $0.pluginID == row.id }
            )
        }
        let unoffered = PickyPluginLanguageEditions.hiddenIDs(among: catalogItems, preferredLanguageCode: preferredLanguageCode())
        for index in catalogItems.indices where unoffered.contains(catalogItems[index].id) {
            catalogItems[index].isUnofferedLanguageEdition = true
        }
        return catalogItems + externalUpdateItems
    }

    /// Packages installed outside the catalog that Pi reports as outdated, or that just updated,
    /// so they share the update list above the tabs.
    private var externalUpdateItems: [PickyHubPluginItem] {
        guard let installed else { return [] }
        let catalogIdentities = Set(curated.rows.map { PickyCuratedPluginInstaller.npmPackageIdentity($0.plugin.source) })
        return installed.resources.compactMap { resource in
            guard resource.origin == .package, resource.scope == .user, resource.kind != nil,
                  !catalogIdentities.contains(PickyCuratedPluginInstaller.npmPackageIdentity(resource.source)) else { return nil }
            let hasUpdate = curated.availableUpdateSources.contains(resource.source)
            guard hasUpdate || updatedPluginIDs.contains(resource.id) || pendingFeedbackByPluginID[resource.id] != nil else { return nil }
            return externalItem(for: resource, hasUpdate: hasUpdate)
        }
    }

    private func externalItem(for resource: PickyPluginResource, hasUpdate: Bool) -> PickyHubPluginItem {
        let isSkill = resource.kind == .skill
        let plugin = PickyCuratedPlugin(
            id: resource.id, titleKey: resource.name, descriptionKey: resource.description ?? "",
            commandName: "", source: resource.source, resourceKind: isSkill ? .skill : .extension
        )
        return PickyHubPluginItem(
            plugin: plugin,
            metadata: PickyHubPluginMetadata(
                category: .development, provider: resource.packageName ?? resource.source,
                systemImage: isSkill ? "book.closed" : "puzzlepiece.extension", useCaseKeys: []
            ),
            status: .installed(isPinned: false),
            installedVersion: resource.version,
            errorMessage: errorsByPluginID[resource.id],
            successMessage: successesByPluginID[resource.id],
            progressMessage: pendingFeedbackByPluginID[resource.id]?.progressMessage,
            hasUpdate: hasUpdate,
            isBusy: (installed?.busyIDs.contains(resource.id) ?? false) || pendingFeedbackByPluginID[resource.id] != nil,
            latestVersion: hasUpdate ? curated.latestVersionsBySource[resource.source] : nil,
            displayTitle: PickyHubInstalledPresentation.displayName(for: resource),
            externalResourceID: resource.id
        )
    }

    /// Catalog cards for the top of a tab: plugins that are not installed yet. Installed ones are
    /// managed in the installed list below, so a plugin never appears twice.
    /// A bundled feature stays here while it is on: it has no files, so the installed list (what Pi
    /// loads from the Pi folder) never shows it, and its card is the only place to turn it off.
    var recommendedItems: [PickyHubPluginItem] {
        filtered.filter { !$0.isInstalled || $0.isBundledFeature }
    }

    /// Categories that have a recommended card on the current tab, in declaration order.
    var recommendedCategories: [PickyHubPluginCategory] {
        let present = Set(items.filter {
            $0.isVisibleInCatalog && !$0.isInstalled && (resourceKind == nil || $0.plugin.resourceKind == resourceKind)
        }.map(\.metadata.category))
        return PickyHubPluginCategory.allCases.filter(present.contains)
    }

    /// Removes a package installed outside the catalog, reporting the outcome like a catalog removal.
    func removeExternalPackage(_ resource: PickyPluginResource) {
        guard let installed, resource.removal == .package else { return }
        let item = externalItem(for: resource, hasUpdate: false)
        beginMutation(item, successKey: "hub.plugins.feedback.removed", retry: { [weak self] in self?.removeExternalPackage(resource) }) {
            installed.removePackage(resource)
        }
    }

    private var bundledItems: [PickyHubPluginItem] {
        (bundled?.rows ?? []).filter { $0.status != .bundleMissing }.map { row in
            let copy = Self.bundledCopy(kind: row.kind, name: row.name)
            let plugin = PickyCuratedPlugin(
                id: row.name, titleKey: "status.extensions.\(copy.key).title",
                descriptionKey: "status.extensions.\(copy.key).description",
                commandName: copy.command,
                source: "bundled:\(row.id)",
                resourceKind: row.kind == .skill ? .skill : .extension,
                setupKey: PickyFileSkill(rawValue: row.name)?.setupKey
            )
            let installed = row.status == .installed || row.status == .outdated
            return PickyHubPluginItem(
                plugin: plugin, metadata: .metadata(for: plugin),
                status: installed ? .installed(isPinned: false) : .notInstalled,
                installedVersion: nil, errorMessage: errorsByPluginID[row.name],
                successMessage: successesByPluginID[row.name], progressMessage: nil,
                hasUpdate: row.status == .outdated, isBusy: row.isBusy, bundledStatus: row.status,
                modifiedSkill: row.modifiedSkill, summaryMainAgentName: copy.namesMainAgent
                    ? mainAgentIdentity?.displayName ?? PickyMainAgentNamePolicy.defaultName : nil
            )
        }
    }

    /// The wording key and command of each plugin Picky bundles, by folder name, so two bundled skills never share a title.
    private static func bundledCopy(kind: PickyBundledPluginKind, name: String) -> (key: String, command: String, namesMainAgent: Bool) {
        switch (kind, name) {
        case (.extension, _): ("pickyHandoff", "/handoff-to-picky", false)
        case (.feature, _): ("pickyAutoDelivery", "", false)
        case (.skill, "picky-device"): ("pickyDevice", "/skill:picky-device", true)
        case (.skill, "picky-chrome"): ("pickyChrome", "/skill:picky-chrome", true)
        case (.skill, "picky-ui-customise"): ("pickyUICustomise", "/skill:picky-ui-customise", true)
        case (.skill, _) where PickyFileSkill(rawValue: name) != nil: (name, "/skill:\(name)", false)
        default: ("pickyCLI", "/skill:\(name)", false)
        }
    }

    /// Dashboard shows at most this many recommendations at once.
    static let recommendedLimit = 4

    /// Not-installed pool items first, then installed ones as filler, capped at
    /// `recommendedLimit`. A row the user just acted on (busy, or showing a
    /// success or error) stays in the first group so it does not vanish mid-action.
    var recommended: [PickyHubPluginItem] {
        let all = items
        let pool = Self.recommendedIDs.compactMap { id in all.first { $0.id == id && $0.recommendation == nil } }
        let isActive: (PickyHubPluginItem) -> Bool = {
            !$0.isInstalled || $0.isBusy || $0.successMessage != nil || $0.errorMessage != nil
        }
        let ordered = pool.filter(isActive) + pool.filter { !isActive($0) }
        return Array(ordered.prefix(Self.recommendedLimit))
    }

    var filtered: [PickyHubPluginItem] {
        let needle = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return items.filter { item in
            guard item.isVisibleInCatalog else { return false }
            if let resourceKind, item.plugin.resourceKind != resourceKind { return false }
            if let category, item.metadata.category != category { return false }
            guard !needle.isEmpty else { return true }
            let haystack = [
                item.id, item.title, item.summary, item.metadata.category.title,
                item.metadata.provider, item.plugin.commandName
            ]
                .joined(separator: " ")
                .lowercased()
            return haystack.contains(needle)
        }
    }

    /// Categories that have at least one item on the current tab, in declaration order.
    var availableCategories: [PickyHubPluginCategory] {
        let present = Set(items.filter {
            $0.isVisibleInCatalog && (resourceKind == nil || $0.plugin.resourceKind == resourceKind)
        }.map(\.metadata.category))
        return PickyHubPluginCategory.allCases.filter(present.contains)
    }

    /// Switches the tab and drops a category filter the new tab has no items for.
    func selectResourceKind(_ kind: PickyCuratedPlugin.ResourceKind?) {
        resourceKind = kind
        if let category, !availableCategories.contains(category) { self.category = nil }
    }

    func item(id: String) -> PickyHubPluginItem? {
        items.first { $0.id == id }
    }

    /// Advice is independent of search and resource-kind filters: a replacement
    /// can be a skill even when the old package is an extension.
    var recommendationChanges: [PickyHubPluginRecommendation] {
        recommendations.compactMap { recommendation in
            guard !keptRecommendationIDs.contains(recommendation.id) else { return nil }
            return recommendationChange(for: recommendation.pluginID)
        }
    }

    /// The detail dialog retains the reason even after the user keeps a plugin.
    func recommendationChange(for pluginID: String) -> PickyHubPluginRecommendation? {
        guard let recommendation = recommendations.first(where: { $0.pluginID == pluginID }),
              let current = item(id: pluginID),
              current.isInstalled || current.isBusy || current.errorMessage != nil else { return nil }
        var replacement: PickyHubPluginItem?
        if let replacementID = recommendation.replacementID {
            guard let item = item(id: replacementID) else { return nil }
            replacement = item
        }
        return PickyHubPluginRecommendation(recommendation: recommendation, current: current, replacement: replacement)
    }

    func keepUsing(_ recommendationID: String) {
        guard let change = recommendationChanges.first(where: { $0.id == recommendationID }), !change.isBusy else { return }
        let saved = Set(defaults.stringArray(forKey: Self.keptRecommendationsKey) ?? [])
        keptRecommendationIDs.formUnion(saved)
        keptRecommendationIDs.insert(recommendationID)
        defaults.set(keptRecommendationIDs.sorted(), forKey: Self.keptRecommendationsKey)
    }

    func installReplacement(for recommendationID: String) {
        guard let definition = recommendations.first(where: { $0.id == recommendationID }),
              let change = recommendationChange(for: definition.pluginID), change.canInstallReplacement,
              let replacement = change.replacement else { return }
        install(replacement)
    }

    /// Revalidate after the confirmation dialog. The replacement (when there is one) may have been
    /// removed or started another operation while the dialog was open.
    func removeReplacedPlugin(for recommendationID: String) {
        guard let definition = recommendations.first(where: { $0.id == recommendationID }),
              let change = recommendationChange(for: definition.pluginID), change.canRemoveCurrent else { return }
        remove(change.current)
    }

    /// The section above the Plugins tabs, or `nil` when there is nothing to show.
    var updatesSection: PickyHubPluginUpdates? {
        let entries = items.compactMap { item -> PickyHubPluginUpdates.Entry? in
            let wasUpdated = updatedPluginIDs.contains(item.id) && !item.hasUpdate
            guard item.hasUpdate || wasUpdated else { return nil }
            return PickyHubPluginUpdates.Entry(item: item, state: updateState(for: item, wasUpdated: wasUpdated))
        }
        let pendingCount = entries.filter { $0.state != .updated }.count
        if let bulkUpdate {
            return PickyHubPluginUpdates(phase: .updatingAll(done: bulkUpdate.finished, total: bulkUpdate.total), entries: entries)
        }
        if entries.isEmpty {
            guard curated.isCheckingForUpdates, !curated.hasCompletedUpdateCheck else { return nil }
            return PickyHubPluginUpdates(phase: .checking, entries: [])
        }
        if pendingCount == 0 {
            return PickyHubPluginUpdates(phase: .allUpdated(count: entries.count), entries: entries)
        }
        return PickyHubPluginUpdates(phase: .ready, entries: entries)
    }

    private func updateState(for item: PickyHubPluginItem, wasUpdated: Bool) -> PickyHubPluginUpdates.State {
        if wasUpdated { return .updated }
        if item.isBusy || pendingFeedbackByPluginID[item.id] != nil { return .updating }
        if bulkUpdate?.queue.contains(item.id) == true { return .queued }
        if let error = errorsByPluginID[item.id] { return .failed(error) }
        return .idle
    }

    func updateAll() {
        guard bulkUpdate == nil else { return }
        let ids = items.filter { $0.allowsBulkUpdate && !$0.isBusy && pendingFeedbackByPluginID[$0.id] == nil }.map(\.id)
        guard !ids.isEmpty else { return }
        bulkUpdate = BulkUpdate(queue: ids, total: ids.count)
        advanceBulkUpdate()
    }

    private func advanceBulkUpdate() {
        guard var bulk = bulkUpdate else { return }
        while !bulk.queue.isEmpty {
            let id = bulk.queue.removeFirst()
            guard let item = item(id: id), item.allowsBulkUpdate else {
                bulk.finished += 1
                continue
            }
            bulk.currentID = id
            bulkUpdate = bulk
            update(item)
            if pendingFeedbackByPluginID[id] != nil { return }
            // The update could not start (already busy or gone); count it and move on.
            bulk.currentID = nil
            bulk.finished += 1
        }
        bulkUpdate = nil
    }

    func refresh() {
        if bulkUpdate == nil { updatedPluginIDs = [] }
        bundled?.ensureSubagentSkills()
        if let subagents { Task { await subagents.load() } }
        bundled?.refresh()
        curated.refresh()
        curated.checkUpdatesIfNeeded(pluginReloadController: pluginReloadController)
        curated.inspectConflicts(pluginReloadController: pluginReloadController)
    }

    func install(_ item: PickyHubPluginItem) {
        if let row = bundled?.rows.first(where: { $0.name == item.id }) {
            guard self.item(id: item.id)?.canInstall == true else { return }
            beginMutation(
                item, successKey: "hub.plugins.feedback.installed",
                retry: { [weak self] in self?.install(item) },
                start: { bundled?.install(row) ?? false }
            )
            return
        }
        guard item.bundledStatus == nil, let current = self.item(id: item.id), current.canInstall else { return }
        let replaced = current.replacedPackageSources
        if !replaced.isEmpty {
            beginMutation(item, successKey: "hub.plugins.feedback.replaced", retry: { [weak self] in self?.install(item) }) {
                curated.replace(replaced, with: item.plugin, pluginReloadController: pluginReloadController)
            }
            return
        }
        beginMutation(item, successKey: "hub.plugins.feedback.installed", retry: { [weak self] in self?.install(item) }) {
            curated.install(item.plugin, pluginReloadController: pluginReloadController)
        }
    }

    func remove(_ item: PickyHubPluginItem) {
        if let row = bundled?.rows.first(where: { $0.name == item.id }) {
            guard self.item(id: item.id)?.canRemove == true else { return }
            beginMutation(
                item, successKey: "hub.plugins.feedback.removed",
                retry: { [weak self] in self?.remove(item) },
                start: { bundled?.uninstall(row) ?? false }
            )
            return
        }
        guard item.bundledStatus == nil else { return }
        beginMutation(item, successKey: "hub.plugins.feedback.removed", retry: { [weak self] in self?.remove(item) }) {
            curated.remove(item.plugin, pluginReloadController: pluginReloadController)
        }
    }

    func update(_ item: PickyHubPluginItem) {
        if let resourceID = item.externalResourceID {
            guard self.item(id: item.id)?.hasUpdate == true,
                  let installed, let resource = installed.resources.first(where: { $0.id == resourceID }) else { return }
            externalUpdateSources[resourceID] = resource.source
            beginMutation(item, successKey: "hub.plugins.feedback.updated", retry: { [weak self] in self?.update(item) }) {
                installed.updatePackage(resource)
            }
            return
        }
        if let row = bundled?.rows.first(where: { $0.name == item.id }) {
            guard self.item(id: item.id)?.hasUpdate == true, row.modifiedSkill == item.modifiedSkill,
                  row.modifiedSkill == nil || row.modifiedSkill?.fingerprint != nil else { return }
            beginMutation(
                item, successKey: "hub.plugins.feedback.updated",
                retry: { [weak self] in self?.update(item) },
                start: { bundled?.install(row, replacing: item.modifiedSkill) ?? false }
            )
            return
        }
        guard item.bundledStatus == nil else { return }
        beginMutation(item, successKey: "hub.plugins.feedback.updated", retry: { [weak self] in self?.update(item) }) {
            curated.update(item.plugin, pluginReloadController: pluginReloadController)
        }
    }

    func setup(_ item: PickyHubPluginItem) {
        guard item.bundledStatus == nil else { return }
        beginMutation(
            item,
            successKey: "hub.plugins.feedback.setup",
            progressMessage: L10n.t("hub.plugins.feedback.settingUp"),
            retry: { [weak self] in self?.setup(item) }
        ) {
            curated.setup(item.plugin, pluginReloadController: pluginReloadController)
        }
    }

    func removeDuplicates(_ item: PickyHubPluginItem) {
        guard self.item(id: item.id)?.canRemoveDuplicates == true else { return }
        beginMutation(
            item,
            successKey: "hub.plugins.feedback.duplicatesRemoved",
            retry: { [weak self] in self?.removeDuplicates(item) }
        ) {
            curated.removeDuplicates(item.plugin, pluginReloadController: pluginReloadController)
        }
    }

    func clearFilters() {
        query = ""
        category = nil
    }

    func error(for pluginID: String) -> String? {
        errorsByPluginID[pluginID]
    }

    private func beginMutation(
        _ item: PickyHubPluginItem,
        successKey: String,
        progressMessage: String? = nil,
        retry: @escaping () -> Void,
        start: () -> Bool
    ) {
        guard pendingFeedbackByPluginID[item.id] == nil else { return }
        pendingFeedbackByPluginID[item.id] = PendingFeedback(
            successKey: successKey, progressMessage: progressMessage, title: item.title,
            retry: item.modifiedSkill == nil ? retry : nil
        )
        errorsByPluginID[item.id] = nil
        guard start() else {
            pendingFeedbackByPluginID[item.id] = nil
            return
        }
        successesByPluginID[item.id] = nil
        failedRetriesByPluginID[item.id] = nil
        feedback = nil
        feedbackPluginID = nil
        feedbackIsError = false
    }

    /// True when one of the cards or rows on screen already shows the latest outcome, so a
    /// page-level line would repeat it. `visibleItems` are the items the page draws now.
    func feedbackIsShown(by visibleItems: [PickyHubPluginItem]) -> Bool {
        guard feedback != nil, let feedbackPluginID else { return false }
        return visibleItems.contains { item in
            item.id == feedbackPluginID && item.progressMessage == nil
                && (feedbackIsError ? item.errorMessage != nil : item.successMessage != nil)
        }
    }

    var canRetryFeedback: Bool {
        guard feedbackIsError, let feedbackPluginID else { return false }
        return failedRetriesByPluginID[feedbackPluginID] != nil && item(id: feedbackPluginID)?.modifiedSkill == nil
    }

    func retryFeedback() {
        guard canRetryFeedback, let feedbackPluginID else { return }
        failedRetriesByPluginID[feedbackPluginID]?()
    }

    private func handleMutation(_ outcome: PickyCuratedPluginsViewModel.MutationOutcome) {
        let pending = pendingFeedbackByPluginID.removeValue(forKey: outcome.pluginID)
        let externalSource = externalUpdateSources.removeValue(forKey: outcome.pluginID)
        switch outcome.result {
        case .success:
            if let externalSource { curated.markUpdateApplied(source: externalSource) }
            errorsByPluginID[outcome.pluginID] = nil
            failedRetriesByPluginID[outcome.pluginID] = nil
            lastError = nil
            if pending?.successKey == "hub.plugins.feedback.updated", !updatedPluginIDs.contains(outcome.pluginID) {
                updatedPluginIDs.append(outcome.pluginID)
            }
            finishBulkStep(for: outcome.pluginID)
            guard let pending else { return }
            feedbackPluginID = outcome.pluginID
            let message = L10n.t(pending.successKey, pending.title)
            successesByPluginID[outcome.pluginID] = message
            feedback = message
            feedbackIsError = false
        case .failure(let error):
            let message = error.localizedDescription
            errorsByPluginID[outcome.pluginID] = message
            lastError = message
            finishBulkStep(for: outcome.pluginID)
            guard let pending else { return }
            failedRetriesByPluginID[outcome.pluginID] = item(id: outcome.pluginID)?.modifiedSkill == nil ? pending.retry : nil
            feedbackPluginID = outcome.pluginID
            feedback = L10n.t("hub.plugins.feedback.failed", pending.title, message)
            feedbackIsError = true
        }
    }

    /// A failed step does not stop the run; its row keeps the error and a retry.
    private func finishBulkStep(for pluginID: String) {
        guard var bulk = bulkUpdate, bulk.currentID == pluginID else { return }
        bulk.currentID = nil
        bulk.finished += 1
        bulkUpdate = bulk
        advanceBulkUpdate()
    }
}

/// What the Plugins page shows above its tabs.
struct PickyHubPluginUpdates: Equatable {
    enum Phase: Equatable {
        /// First lookup since launch; nothing is known yet.
        case checking
        case ready
        case updatingAll(done: Int, total: Int)
        case allUpdated(count: Int)
    }

    enum State: Equatable {
        case idle
        case queued
        case updating
        case updated
        case failed(String)
    }

    struct Entry: Identifiable, Equatable {
        let item: PickyHubPluginItem
        let state: State
        var id: String { item.id }
    }

    let phase: Phase
    let entries: [Entry]

    var pendingEntries: [Entry] { entries.filter { $0.state != .updated } }
}
