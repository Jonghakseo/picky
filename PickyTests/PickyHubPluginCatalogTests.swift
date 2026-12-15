//
//  PickyHubPluginCatalogTests.swift
//  PickyTests
//

import AppKit
import Foundation
import SwiftUI
import Testing
@testable import Picky

@MainActor
struct PickyHubPluginCatalogTests {
    @Test func filtersBySearchAndCategory() {
        let catalog = makeCatalog(
            plugins: [PickyCuratedPlugin.diffReview, PickyCuratedPlugin.delayedAction]
        )

        catalog.query = "diff"
        #expect(catalog.filtered.map(\.id) == ["diff-review"])

        catalog.query = ""
        catalog.category = .taskManagement
        #expect(catalog.filtered.map(\.id) == ["delayed-action"])
    }

    @Test func clearFiltersRestoresEveryCatalogItem() {
        let catalog = makeCatalog(
            plugins: [PickyCuratedPlugin.diffReview, PickyCuratedPlugin.delayedAction]
        )
        catalog.query = "diff"
        catalog.category = .development

        catalog.clearFilters()

        #expect(catalog.query.isEmpty)
        #expect(catalog.category == nil)
        #expect(catalog.filtered.map(\.id) == ["diff-review", "delayed-action"])
    }

    @Test func recommendedShowsAtMostFourPreferringNotInstalled() {
        let installedSources: Set<String> = [
            PickyCuratedPlugin.clipboard.source,
            PickyCuratedPlugin.memoryLayer.source
        ]
        let curated = PickyCuratedPluginsViewModel(
            plugins: [
                PickyCuratedPlugin.clipboard,
                PickyCuratedPlugin.diffReview,
                PickyCuratedPlugin.webAccess,
                PickyCuratedPlugin.excalidraw,
                PickyCuratedPlugin.vccKo,
                // Picky already ships these, so they never take a recommendation slot.
                PickyCuratedPlugin.memoryLayer,
                PickyCuratedPlugin.autoName,
                PickyCuratedPlugin.askUserQuestion,
                PickyCuratedPlugin.enhancedBash,
                PickyCuratedPlugin.subagent,
                PickyCuratedPlugin.chromeCDP
            ],
            statusForSource: { installedSources.contains($0) ? .installed(isPinned: false) : .notInstalled }
        )
        let catalog = PickyHubPluginCatalogViewModel(
            curated: curated,
            pluginReloadController: PickyPluginReloadController(client: HubPluginFanoutClient())
        )

        // Not-installed pool items in declared order, then installed ones; diff-review is outside the pool.
        #expect(catalog.recommended.map(\.id) == ["web-access", "excalidraw", "vcc-ko", "clipboard"])
    }

    @Test func recommendedFillsWithInstalledWhenFewAreLeft() {
        let curated = PickyCuratedPluginsViewModel(
            plugins: [
                PickyCuratedPlugin.webAccess,
                PickyCuratedPlugin.excalidraw,
                PickyCuratedPlugin.vccKo
            ],
            statusForSource: { $0 == PickyCuratedPlugin.excalidraw.source ? .notInstalled : .installed(isPinned: false) }
        )
        let catalog = PickyHubPluginCatalogViewModel(
            curated: curated,
            pluginReloadController: PickyPluginReloadController(client: HubPluginFanoutClient())
        )

        #expect(catalog.recommended.map(\.id) == ["excalidraw", "web-access", "vcc-ko"])
    }

    @Test func installPublishesLocalizedSuccessFeedback() async throws {
        let client = HubPluginFanoutClient()
        var installed = false
        let plugin = PickyCuratedPlugin.diffReview
        let curated = PickyCuratedPluginsViewModel(
            plugins: [plugin],
            statusForSource: { _ in installed ? .installed(isPinned: false) : .notInstalled }
        )
        let reloadController = PickyPluginReloadController(client: client)
        let catalog = PickyHubPluginCatalogViewModel(curated: curated, pluginReloadController: reloadController)
        client.beforeSend = { command in
            await MainActor.run {
                installed = true
                client.emit(.protocolEvent(PickyEventEnvelope(
                    id: "plugin-install-complete",
                    protocolVersion: pickyAgentProtocolVersion,
                    timestamp: Date(),
                    event: .packageOperationCompleted(PickyPackageOperationCompletedEvent(
                        requestId: command.id,
                        operation: .install,
                        source: plugin.source,
                        ok: true,
                        errorMessage: nil
                    ))
                )))
            }
        }

        guard let item = catalog.item(id: plugin.id) else {
            Issue.record("Expected curated plugin item")
            return
        }
        catalog.install(item)
        try await waitUntil { catalog.feedback != nil }

        #expect(catalog.feedback == L10n.t("hub.plugins.feedback.installed", item.title))
        #expect(catalog.lastError == nil)
        // The plugin's own card says it, so the page does not repeat it; without that card the page line stays.
        #expect(catalog.feedbackIsShown(by: catalog.items))
        #expect(!catalog.feedbackIsShown(by: catalog.items.filter { $0.id != item.id }))
    }

    @Test func concurrentSuccessThenFailureKeepsTheFailureOnItsOriginatingPlugin() async throws {
        let first = PickyCuratedPlugin.diffReview
        let second = PickyCuratedPlugin.delayedAction
        let client = HubPluginFanoutClient()
        let catalog = makeCatalog(plugins: [first, second], client: client)
        let firstItem = try #require(catalog.item(id: first.id))
        let secondItem = try #require(catalog.item(id: second.id))

        catalog.install(firstItem)
        catalog.install(secondItem)
        try await waitUntil { client.sentCommands.count == 2 }
        let commands = client.sentCommands
        let firstCommand = try #require(commands.first { $0.source == first.source })
        let secondCommand = try #require(commands.first { $0.source == second.source })

        client.complete(firstCommand, operation: .install, ok: true)
        try await waitUntil { catalog.feedback == L10n.t("hub.plugins.feedback.installed", firstItem.title) }
        client.complete(secondCommand, operation: .install, ok: false, errorMessage: "Second package failed")
        try await waitUntil { catalog.error(for: second.id) != nil }

        #expect(catalog.error(for: first.id) == nil)
        #expect(catalog.error(for: second.id) == L10n.t("hub.plugins.error.failed.install"))
        #expect(catalog.item(id: second.id)?.errorMessage == L10n.t("hub.plugins.error.failed.install"))
        #expect(catalog.feedback == L10n.t("hub.plugins.feedback.failed", secondItem.title, L10n.t("hub.plugins.error.failed.install")))
        #expect(catalog.feedbackIsError)
    }

    @Test func concurrentFailureThenSuccessDoesNotClearAnotherPluginsVisibleError() async throws {
        let first = PickyCuratedPlugin.diffReview
        let second = PickyCuratedPlugin.delayedAction
        let client = HubPluginFanoutClient()
        let catalog = makeCatalog(plugins: [first, second], client: client)
        let firstItem = try #require(catalog.item(id: first.id))
        let secondItem = try #require(catalog.item(id: second.id))

        catalog.install(firstItem)
        catalog.install(secondItem)
        try await waitUntil { client.sentCommands.count == 2 }
        let commands = client.sentCommands
        let firstCommand = try #require(commands.first { $0.source == first.source })
        let secondCommand = try #require(commands.first { $0.source == second.source })

        client.complete(secondCommand, operation: .install, ok: false, errorMessage: "Second package failed")
        try await waitUntil { catalog.error(for: second.id) != nil }
        client.complete(firstCommand, operation: .install, ok: true)
        try await waitUntil { catalog.feedback == L10n.t("hub.plugins.feedback.installed", firstItem.title) }

        #expect(catalog.error(for: first.id) == nil)
        #expect(catalog.error(for: second.id) == L10n.t("hub.plugins.error.failed.install"))
        #expect(catalog.item(id: second.id)?.errorMessage == L10n.t("hub.plugins.error.failed.install"))
        #expect(catalog.feedbackIsError == false)
    }

    @Test func catalogProjectsOnlyTheResolvedInstalledVersion() {
        let plugin = PickyCuratedPlugin.diffReview
        let client = HubPluginFanoutClient()
        let curated = PickyCuratedPluginsViewModel(
            plugins: [plugin],
            statusForSource: { _ in .installed(isPinned: false) },
            installedVersionForSource: { _ in "2.4.1" }
        )
        let catalog = PickyHubPluginCatalogViewModel(
            curated: curated,
            pluginReloadController: PickyPluginReloadController(client: client)
        )

        #expect(catalog.item(id: plugin.id)?.installedVersion == "2.4.1")
    }

    @Test func repeatedActionForABusyPluginSendsOnlyOneDaemonCommand() async throws {
        let plugin = PickyCuratedPlugin.diffReview
        let client = HubPluginFanoutClient()
        let catalog = makeCatalog(plugins: [plugin], client: client)
        let item = try #require(catalog.item(id: plugin.id))

        catalog.install(item)
        catalog.install(item)
        try await waitUntil { client.sentCommands.count == 1 }
        let command = try #require(client.sentCommands.first)
        client.complete(command, operation: .install, ok: true)
        try await waitUntil { catalog.feedback != nil }

        #expect(client.sentCommands.count == 1)
        #expect(catalog.feedback == L10n.t("hub.plugins.feedback.installed", item.title))
    }

    @Test func retryTargetsTheFailedPluginWhileAnotherPluginIsStillRunning() async throws {
        let client = HubPluginFanoutClient()
        let catalog = makeCatalog(plugins: [.diffReview, .delayedAction], client: client)
        let first = try #require(catalog.item(id: PickyCuratedPlugin.diffReview.id))
        let second = try #require(catalog.item(id: PickyCuratedPlugin.delayedAction.id))
        catalog.install(first)
        catalog.install(second)
        try await waitUntil { client.sentCommands.count == 2 }
        let firstCommand = try #require(client.sentCommands.first { $0.source == first.plugin.source })
        client.complete(firstCommand, operation: .install, ok: false, errorMessage: "First failed")
        try await waitUntil { catalog.feedbackIsError }
        #expect(catalog.feedbackPluginID == first.id)
        catalog.retryFeedback()
        try await waitUntil { client.sentCommands.count == 3 }
        #expect(client.sentCommands.last?.source == first.plugin.source)
        #expect(catalog.item(id: second.id)?.isBusy == true)
        for command in client.sentCommands where command.id != firstCommand.id {
            client.complete(command, operation: .install, ok: true)
        }
        try await waitUntil { catalog.items.allSatisfy { !$0.isBusy } }
    }

    @Test func setupFailurePublishesFeedbackAndThePluginsOwnError() async throws {
        let plugin = PickyCuratedPlugin.cron
        let client = HubPluginFanoutClient()
        let catalog = makeCatalog(plugins: [plugin], client: client, status: .installed(isPinned: false))
        let item = try #require(catalog.item(id: plugin.id))

        catalog.setup(item)
        try await waitUntil { client.sentCommands.count == 1 }
        let command = try #require(client.sentCommands.first)
        client.complete(command, operation: .setup, ok: false, errorMessage: "Cron daemon unavailable")
        try await waitUntil { catalog.error(for: plugin.id) != nil }

        #expect(catalog.error(for: plugin.id) == L10n.t("hub.plugins.error.failed.setup"))
        #expect(catalog.feedback == L10n.t("hub.plugins.feedback.failed", item.title, L10n.t("hub.plugins.error.failed.setup")))
        #expect(catalog.feedbackIsError)
    }

    @Test func setupSuccessStaysOnItsCardAcrossOtherPluginOperationsAndRepeatedSetup() async throws {
        let client = HubPluginFanoutClient()
        let catalog = makeCatalog(plugins: [.cron, .diffReview], client: client, status: .installed(isPinned: false))
        let cron = try #require(catalog.item(id: "cron"))
        // Cron is part of Picky: installed, it offers setup but never removal, unlike another installed plugin.
        #expect(catalog.item(id: PickyCuratedPlugin.diffReview.id)?.canRemove == true)
        let other = try #require(catalog.item(id: "diff-review"))
        let success = L10n.t("hub.plugins.feedback.setup", cron.title)

        catalog.setup(cron)
        #expect(catalog.item(id: cron.id)?.progressMessage == L10n.t("hub.plugins.feedback.settingUp"))
        #expect(catalog.item(id: cron.id)?.isBusy == true)
        try await waitUntil { client.sentCommands.count == 1 }
        let setup = try #require(client.sentCommands.first)
        #expect(setup.type == .setupPackage)
        client.complete(setup, operation: .setup, ok: true)
        try await waitUntil { catalog.item(id: cron.id)?.successMessage == success }
        #expect(catalog.item(id: cron.id)?.progressMessage == nil)
        #expect(catalog.item(id: cron.id)?.isInstalled == true)

        catalog.update(other)
        try await waitUntil { client.sentCommands.count == 2 }
        client.complete(try #require(client.sentCommands.last), operation: .update, ok: true)
        try await waitUntil { catalog.item(id: other.id)?.successMessage != nil }
        #expect(catalog.item(id: cron.id)?.successMessage == success)

        catalog.setup(cron)
        #expect(catalog.item(id: cron.id)?.successMessage == nil)
        #expect(catalog.item(id: cron.id)?.progressMessage != nil)
        try await waitUntil { client.sentCommands.count == 3 }
        client.complete(try #require(client.sentCommands.last), operation: .setup, ok: true)
        try await waitUntil { catalog.item(id: cron.id)?.successMessage == success }
        #expect(catalog.item(id: cron.id)?.isBusy == false)
    }

    @Test func failedSetupCanBeRetriedWithoutKeepingStaleCardFeedback() async throws {
        let client = HubPluginFanoutClient()
        let catalog = makeCatalog(plugins: [.cron], client: client, status: .installed(isPinned: false))
        let cron = try #require(catalog.item(id: "cron"))
        catalog.setup(cron)
        try await waitUntil { client.sentCommands.count == 1 }
        client.complete(
            try #require(client.sentCommands.first), operation: .setup, ok: false, errorMessage: "Daemon unavailable"
        )
        try await waitUntil { catalog.feedbackIsError }
        #expect(catalog.item(id: cron.id)?.errorMessage == L10n.t("hub.plugins.error.failed.setup"))
        #expect(catalog.item(id: cron.id)?.progressMessage == nil)
        #expect(catalog.item(id: cron.id)?.successMessage == nil)

        catalog.retryFeedback()
        #expect(catalog.item(id: cron.id)?.errorMessage == nil)
        #expect(catalog.item(id: cron.id)?.progressMessage != nil)
        try await waitUntil { client.sentCommands.count == 2 }
        client.complete(try #require(client.sentCommands.last), operation: .setup, ok: true)
        try await waitUntil { catalog.item(id: cron.id)?.successMessage != nil }
        #expect(catalog.item(id: cron.id)?.errorMessage == nil)
        #expect(catalog.item(id: cron.id)?.progressMessage == nil)
    }

    @Test func cronCardRendersCommonActionsAndDaemonFeedbackFromCompletionEvents() async throws {
        let client = HubPluginFanoutClient()
        let catalog = makeCatalog(plugins: [.cron], client: client, status: .installed(isPinned: false))
        let cron = try #require(catalog.item(id: "cron"))

        catalog.setup(cron)
        try await waitUntil { client.sentCommands.count == 1 }
        try renderCronCard(catalog, state: "setting-up")
        let settingUp = try #require(catalog.item(id: cron.id))
        #expect(settingUp.progressMessage == L10n.t("hub.plugins.feedback.settingUp"))
        #expect(settingUp.isBusy, "The setup action must show it is working")
        expectCommonCronActions(settingUp)

        client.complete(
            try #require(client.sentCommands.first), operation: .setup, ok: false, errorMessage: "Daemon unavailable"
        )
        try await waitUntil { catalog.feedbackIsError }
        try renderCronCard(catalog, state: "failed")
        let failed = try #require(catalog.item(id: cron.id))
        // People read the app's wording, never the daemon's raw output.
        #expect(failed.errorMessage == L10n.t("hub.plugins.error.failed.setup"))
        #expect(failed.progressMessage == nil, "A stale progress line would hide the failure on the card")
        expectCommonCronActions(failed)

        catalog.retryFeedback()
        try await waitUntil { client.sentCommands.count == 2 }
        client.complete(try #require(client.sentCommands.last), operation: .setup, ok: true)
        try await waitUntil { catalog.item(id: cron.id)?.successMessage != nil }
        try renderCronCard(catalog, state: "succeeded")
        let succeeded = try #require(catalog.item(id: cron.id))
        #expect(succeeded.successMessage == L10n.t("hub.plugins.feedback.setup", cron.title))
        #expect(succeeded.errorMessage == nil && succeeded.progressMessage == nil)
        expectCommonCronActions(succeeded)
    }

    @Test func bundledEntriesShareSearchCategoryAndOrdering() throws {
        let fixture = try BundledCatalogFixture()
        defer { fixture.cleanUp() }
        let catalog = fixture.catalog
        #expect(catalog.items.map(\.id) == ["picky-handoff", "picky-cli", "diff-review"])
        for (query, id) in [("picky-handoff", "picky-handoff"), ("/handoff-to-picky", "picky-handoff"),
                            ("picky-cli", "picky-cli"), ("/skill:picky-cli", "picky-cli")] {
            catalog.query = query
            #expect(catalog.filtered.map(\.id) == [id])
        }
        catalog.query = "Picky"
        catalog.category = .taskManagement
        #expect(catalog.filtered.map(\.id) == ["picky-handoff", "picky-cli"])
        #expect(catalog.filtered.allSatisfy { $0.metadata.provider == "Picky" && $0.canInstall })
        catalog.clearFilters()
        #expect(catalog.filtered.count == 3)
    }

    @Test func cronIsNeverOfferedFromTheCatalogButTheCalendarCanStillSetItUp() {
        let catalog = makeCatalog(plugins: [.cron, .delayedAction])
        #expect(!catalog.filtered.contains { $0.id == "cron" })
        #expect(!catalog.recommendedItems.contains { $0.id == "cron" })
        #expect(!catalog.availableCategories.isEmpty, "Other plugins keep their catalog entries")
        #expect(catalog.item(id: "cron")?.canInstall == true, "The calendar sets Cron up while it is missing")
    }

    @Test func chromeDevToolsIsNoLongerOfferedAndInstalledCopiesPointToPickyChrome() throws {
        let fresh = try BundledCatalogFixture(plugins: [.chromeCDP, .webAccess], bundledSkills: ["picky-chrome"])
        defer { fresh.cleanUp() }
        #expect(!fresh.catalog.filtered.contains { $0.id == "chrome-cdp" })
        #expect(!fresh.catalog.recommendedItems.contains { $0.id == "chrome-cdp" })
        #expect(!fresh.catalog.recommended.contains { $0.id == "chrome-cdp" })
        #expect(fresh.catalog.recommendationChanges.isEmpty)

        let existing = try BundledCatalogFixture(
            plugins: [.chromeCDP], bundledSkills: ["picky-chrome"], installedSources: [PickyCuratedPlugin.chromeCDP.source]
        )
        defer { existing.cleanUp() }
        let change = try #require(existing.catalog.recommendationChanges.first)
        #expect(change.current.id == "chrome-cdp")
        #expect(change.replacement?.id == "picky-chrome")
        #expect(existing.catalog.filtered.contains { $0.id == "chrome-cdp" }, "An installed copy stays manageable")
    }

    @Test func eachBundledSkillKeepsItsOwnTitleCommandAndSearch() throws {
        let fixture = try BundledCatalogFixture(plugins: [], bundledSkills: ["picky-cli", "picky-device"])
        defer { fixture.cleanUp() }
        let catalog = fixture.catalog
        let cli = try #require(catalog.item(id: "picky-cli"))
        let device = try #require(catalog.item(id: "picky-device"))
        #expect(cli.title == L10n.t("status.extensions.pickyCLI.title"))
        #expect(device.title == L10n.t("status.extensions.pickyDevice.title"))
        #expect(device.title != cli.title, "Two bundled skills must not both read as the Picky CLI skill")
        #expect(device.metadata.provider == "Picky")
        #expect(device.summary.contains(PickyMainAgentNamePolicy.defaultName))
        #expect(!device.summary.contains("%@"), "The description names the main agent instead of showing its placeholder")
        catalog.query = "/skill:picky-device"
        #expect(catalog.filtered.map(\.id) == ["picky-device"])
        catalog.query = "/skill:picky-cli"
        #expect(catalog.filtered.map(\.id) == ["picky-cli"])
    }

    @Test func fileSkillsAreIndividuallyDiscoverableInContentWithSetupAndExamples() throws {
        let names = ["picky-pdf", "picky-spreadsheets", "picky-presentations", "picky-documents", "picky-template-creator", "picky-visualize"]
        let fixture = try BundledCatalogFixture(plugins: [], bundledSkills: names)
        defer { fixture.cleanUp() }
        let catalog = fixture.catalog
        catalog.resourceKind = .skill
        catalog.category = .content
        #expect(Set(catalog.filtered.map(\.id)) == Set(names))
        #expect(Set(catalog.filtered.map(\.title)).count == names.count)
        for name in names {
            catalog.query = "/skill:\(name)"
            #expect(catalog.filtered.map(\.id) == [name])
            let item = try #require(catalog.filtered.first)
            #expect(!item.isInstalled)
            #expect(item.setupInstructions?.contains("Python") == true)
            #expect(item.useCases.count == 2)
            #expect(!item.useCases.contains { $0.hasPrefix("hub.plugins.") })
            #expect(!item.title.hasPrefix("status.extensions."))
            #expect(!item.summary.hasPrefix("status.extensions."))
        }
    }

    @Test func aBundledFeatureIsListedWithTheExtensionsAndSwitchesItsSettingWithoutAReload() async throws {
        let fixture = try BundledCatalogFixture(plugins: [], features: [PickyBundledFeature.autoDelivery])
        defer { fixture.cleanUp() }
        let catalog = fixture.catalog
        catalog.selectResourceKind(.extension)
        let listed = try #require(catalog.filtered.first { $0.id == PickyBundledFeature.autoDelivery })
        #expect(listed.title == L10n.t("status.extensions.pickyAutoDelivery.title"))
        #expect(listed.metadata.provider == "Picky")
        #expect(listed.canInstall && !listed.isInstalled)

        catalog.install(listed)
        try await waitUntil { catalog.item(id: PickyBundledFeature.autoDelivery)?.isInstalled == true }
        #expect(fixture.featureSettings.enabled == [PickyBundledFeature.autoDelivery])
        #expect(!fixture.reload.hasPendingChanges, "A setting needs no plugin reload")
        #expect(catalog.recommendedItems.contains { $0.id == PickyBundledFeature.autoDelivery }, "Its card is the only place to turn it off")

        catalog.remove(try #require(catalog.item(id: PickyBundledFeature.autoDelivery)))
        try await waitUntil { catalog.item(id: PickyBundledFeature.autoDelivery)?.isInstalled == false }
        #expect(fixture.featureSettings.enabled.isEmpty)
    }

    @Test func tabsSplitExtensionsAndSkillsIncludingBundledEntries() throws {
        let fixture = try BundledCatalogFixture(plugins: [.diffReview, .webAccess, .excalidraw])
        defer { fixture.cleanUp() }
        let catalog = fixture.catalog

        catalog.selectResourceKind(.extension)
        #expect(catalog.filtered.map(\.id) == ["picky-handoff", "diff-review", "web-access"])

        catalog.category = .research
        catalog.selectResourceKind(.skill)
        // No skill is a research tool, so the category filter would hide the whole tab.
        #expect(catalog.category == nil)
        #expect(catalog.availableCategories == [.taskManagement, .content])
        #expect(catalog.filtered.map(\.id) == ["picky-cli", "excalidraw"])

        catalog.query = "diff"
        #expect(catalog.filtered.isEmpty)
    }

    @Test(arguments: ["picky-handoff", "picky-cli"])
    func bundledActionsPersistInstallUpdateAndRemovalWithoutDaemonPackages(id: String) async throws {
        let fixture = try BundledCatalogFixture()
        defer { fixture.cleanUp() }
        let catalog = fixture.catalog
        let initial = try #require(catalog.item(id: id))
        catalog.install(initial)
        catalog.install(initial)
        #expect(catalog.item(id: id)?.isBusy == true)
        fixture.bundled.refresh()
        #expect(catalog.item(id: id)?.isBusy == true)
        try await waitUntil { catalog.item(id: id)?.successMessage != nil }
        #expect(catalog.item(id: id)?.bundledStatus == .installed)
        #expect(fixture.reload.hasPendingChanges)
        #expect(try String(contentsOf: fixture.targetFile(id), encoding: .utf8) == "original")

        try Data("updated".utf8).write(to: fixture.sourceFile(id))
        fixture.bundled.refresh()
        let outdated = try #require(catalog.item(id: id))
        #expect(outdated.bundledStatus == .outdated)
        #expect(outdated.hasUpdate && outdated.canRemove && !outdated.canInstall)
        catalog.update(outdated)
        try await waitUntil {
            catalog.item(id: id)?.successMessage == L10n.t("hub.plugins.feedback.updated", outdated.title)
        }
        #expect(try String(contentsOf: fixture.targetFile(id), encoding: .utf8) == "updated")
        #expect(catalog.item(id: id)?.bundledStatus == .installed)

        catalog.remove(try #require(catalog.item(id: id)))
        try await waitUntil { catalog.item(id: id)?.bundledStatus == .notInstalled }
        #expect(!FileManager.default.fileExists(atPath: fixture.targetFile(id).path))
        #expect(fixture.client.sentCommands.isEmpty)
        try await waitUntil { fixture.client.reloadRequestCount > 0 }
    }

    @Test(arguments: ["picky-handoff", "picky-cli"])
    func bundledProtectedPathsAndLegacyLinksKeepTheirActionContracts(id: String) async throws {
        let fixture = try BundledCatalogFixture()
        defer { fixture.cleanUp() }
        let target = fixture.targetFile(id).deletingLastPathComponent()
        let fm = FileManager.default
        try fm.createDirectory(at: target, withIntermediateDirectories: true)
        let marker = target.appendingPathComponent("custom.txt")
        try Data("user-owned".utf8).write(to: marker)
        fixture.bundled.refresh()
        let conflict = try #require(fixture.catalog.item(id: id))
        #expect(!conflict.canInstall && !conflict.canRemove && !conflict.hasUpdate)
        #expect(conflict.statusExplanation != nil)
        fixture.catalog.install(conflict)
        fixture.catalog.update(conflict)
        fixture.catalog.remove(conflict)
        #expect(fixture.catalog.item(id: id)?.isBusy == false, "A user-owned folder starts no install, update, or removal")
        #expect(try String(contentsOf: marker, encoding: .utf8) == "user-owned")
        #expect(!fixture.reload.hasPendingChanges)

        try fm.removeItem(at: target)
        let developer = fixture.root.appendingPathComponent("developer")
        try fm.createDirectory(at: developer, withIntermediateDirectories: true)
        try fm.createSymbolicLink(at: target, withDestinationURL: developer)
        fixture.bundled.refresh()
        let override = try #require(fixture.catalog.item(id: id))
        #expect(override.bundledStatus == .developerOverride(target: developer.path))
        #expect(!override.canInstall && !override.canRemove && !override.hasUpdate)
        fixture.catalog.install(override)
        fixture.catalog.remove(override)
        #expect(fixture.catalog.item(id: id)?.isBusy == false, "A developer link starts no install or removal")
        #expect(try fm.destinationOfSymbolicLink(atPath: target.path) == developer.path)

        try fm.removeItem(at: target)
        try fm.createSymbolicLink(at: target, withDestinationURL: fixture.sourceFile(id).deletingLastPathComponent())
        fixture.bundled.refresh()
        let legacy = try #require(fixture.catalog.item(id: id))
        #expect(legacy.bundledStatus == .legacySymlink)
        #expect(legacy.canInstall && !legacy.canRemove)
        fixture.catalog.install(legacy)
        try await waitUntil { fixture.catalog.item(id: id)?.bundledStatus == .installed }
        #expect(fixture.reload.hasPendingChanges)
        #expect(fixture.client.sentCommands.isEmpty)
        try await waitUntil { fixture.client.reloadRequestCount > 0 }
    }

    @Test func modifiedSkillSurvivesBulkUpdateAndOnlyReviewedRevisionCanBeReplaced() async throws {
        let fixture = try BundledCatalogFixture(plugins: [])
        defer { fixture.cleanUp() }
        let catalog = fixture.catalog
        let id = "picky-cli"
        catalog.install(try #require(catalog.item(id: id)))
        try await waitUntil { catalog.item(id: id)?.bundledStatus == .installed }
        let target = fixture.targetFile(id)
        try Data("mine".utf8).write(to: target)
        try Data("new".utf8).write(to: fixture.sourceFile(id))
        fixture.bundled.refresh()
        let item = try #require(catalog.updatesSection?.pendingEntries.first?.item)
        let revision = try #require(item.modifiedSkill)
        #expect(item.statusExplanation == L10n.t("hub.skills.reviewAtTop"))
        let diff = try #require(PickySkillComparison(revision))
        #expect(diff.canOpen)
        #expect(diff.changes.first?.path == "SKILL.md")
        #expect(diff.changes.first?.lines?.map { $0.mark + $0.text } == ["−mine", "+new"])
        catalog.updateAll()
        #expect(catalog.item(id: id)?.isBusy == false)
        #expect(try Data(contentsOf: target) == Data("mine".utf8))
        try Data("later edit".utf8).write(to: target)
        catalog.update(item)
        try await waitUntil { catalog.item(id: id)?.isBusy == false }
        #expect(try Data(contentsOf: target) == Data("later edit".utf8))
        let refreshed = try #require(catalog.item(id: id))
        #expect(refreshed.modifiedSkill != revision)
        #expect(!catalog.canRetryFeedback)
        catalog.retryFeedback()
        #expect(catalog.item(id: id)?.isBusy == false)
        catalog.update(refreshed)
        try await waitUntil { catalog.item(id: id)?.bundledStatus == .installed }
        #expect(try Data(contentsOf: target) == Data("new".utf8))
        #expect(catalog.item(id: id)?.modifiedSkill == nil)
    }

    @Test func unreadableSkillBlocksUpdatesUntilRepairedAndDiffMarksOmittedPrefix() async throws {
        let fixture = try BundledCatalogFixture(plugins: [])
        defer { fixture.cleanUp() }
        let catalog = fixture.catalog
        let id = "picky-cli"
        catalog.install(try #require(catalog.item(id: id)))
        try await waitUntil { catalog.item(id: id)?.bundledStatus == .installed }
        let target = fixture.targetFile(id)
        let link = target.deletingLastPathComponent().appendingPathComponent("link")
        try FileManager.default.createSymbolicLink(at: link, withDestinationURL: target)
        try Data("a\nb\nc\nd\nnew".utf8).write(to: fixture.sourceFile(id))
        fixture.bundled.refresh()
        let blocked = try #require(catalog.updatesSection?.pendingEntries.first?.item)
        #expect(!blocked.allowsBulkUpdate)
        #expect(blocked.statusExplanation == L10n.t("hub.skills.unverified"))
        catalog.update(blocked)
        #expect(catalog.item(id: id)?.isBusy == false)
        try FileManager.default.removeItem(at: link)
        try Data("a\nb\nc\nd\nmine".utf8).write(to: target)
        fixture.bundled.refresh()
        let revision = try #require(catalog.item(id: id)?.modifiedSkill)
        #expect(PickySkillComparison(revision)?.changes.first?.lines?.first?.mark == "…")
    }

    @Test func bundledFailureRemainsOnItsCardAndCanRetryAfterFilesystemRepair() async throws {
        let fixture = try BundledCatalogFixture()
        defer { fixture.cleanUp() }
        let fm = FileManager.default
        let parent = fixture.targetFile("picky-handoff").deletingLastPathComponent().deletingLastPathComponent()
        try fm.createDirectory(at: parent.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data("blocked parent".utf8).write(to: parent)
        fixture.catalog.install(try #require(fixture.catalog.item(id: "picky-handoff")))
        try await waitUntil { fixture.catalog.feedbackIsError }
        let failure = try #require(fixture.catalog.item(id: "picky-handoff")?.errorMessage)
        #expect(!fixture.reload.hasPendingChanges)
        fixture.bundled.refresh()
        #expect(fixture.catalog.item(id: "picky-handoff")?.errorMessage == failure)
        try fm.removeItem(at: parent)
        fixture.catalog.retryFeedback()
        try await waitUntil { fixture.catalog.item(id: "picky-handoff")?.bundledStatus == .installed }
        try await waitUntil { !fixture.catalog.feedbackIsError }
        #expect(fixture.catalog.item(id: "picky-handoff")?.errorMessage == nil)
        #expect(fixture.reload.hasPendingChanges)
        #expect(fixture.client.sentCommands.isEmpty)
        try await waitUntil { fixture.client.reloadRequestCount > 0 }
    }

    @Test func staleUpdateCannotOverwriteAReplacementAndKeepsItsErrorAfterAnotherInstall() async throws {
        let fixture = try BundledCatalogFixture()
        defer { fixture.cleanUp() }
        let catalog = fixture.catalog
        catalog.install(try #require(catalog.item(id: "picky-handoff")))
        try await waitUntil { catalog.item(id: "picky-handoff")?.successMessage != nil }
        try Data("new bundle".utf8).write(to: fixture.sourceFile("picky-handoff"))
        fixture.bundled.refresh()
        let outdated = try #require(catalog.item(id: "picky-handoff"))
        #expect(outdated.hasUpdate)
        let target = fixture.targetFile("picky-handoff").deletingLastPathComponent()
        try FileManager.default.removeItem(at: target)
        try FileManager.default.createDirectory(at: target, withIntermediateDirectories: true)
        try Data("user replacement".utf8).write(to: fixture.targetFile("picky-handoff"))
        catalog.update(outdated)
        try await waitUntil { catalog.feedbackIsError }
        let failed = try #require(catalog.item(id: "picky-handoff"))
        #expect(failed.statusExplanation != nil && !failed.canRemove && !failed.hasUpdate)
        #expect(failed.errorMessage != nil)
        catalog.retryFeedback()
        #expect(catalog.item(id: failed.id)?.errorMessage == failed.errorMessage)
        catalog.install(try #require(catalog.item(id: "picky-cli")))
        try await waitUntil { catalog.item(id: "picky-cli")?.successMessage != nil }
        #expect(catalog.item(id: failed.id)?.errorMessage == failed.errorMessage)
        #expect(try String(contentsOf: fixture.targetFile("picky-handoff"), encoding: .utf8) == "user replacement")
        #expect(fixture.client.sentCommands.isEmpty)
    }

    @Test func missingBundlesDoNotOfferInstallation() throws {
        let fixture = try BundledCatalogFixture()
        defer { fixture.cleanUp() }
        try FileManager.default.removeItem(at: fixture.root.appendingPathComponent("Resources"))
        fixture.bundled.refresh()
        #expect(fixture.catalog.items.map(\.id) == ["diff-review"])
        #expect(fixture.bundled.rows.allSatisfy { $0.status == .bundleMissing })
    }

    @Test func recommendationOnlyNotifiesExistingUsersAndSurvivesTabAndSearchFilters() throws {
        let fixture = try RecommendationCatalogFixture(installed: [])
        defer { fixture.cleanUp() }
        let catalog = fixture.catalog
        #expect(catalog.recommendationChanges.isEmpty)
        #expect(!catalog.filtered.contains { $0.id == "generative-ui" })
        #expect(catalog.filtered.contains { $0.id == "excalidraw" })
        let retired = try #require(catalog.item(id: "generative-ui"))
        #expect(!retired.canInstall)
        catalog.install(retired)
        #expect(!catalog.items.contains { $0.isBusy })

        fixture.installed.sources.insert(PickyCuratedPlugin.generativeUI.source)
        catalog.curated.refresh()
        catalog.selectResourceKind(.skill)
        catalog.query = "nothing matches"
        #expect(catalog.filtered.isEmpty)
        let change = try #require(catalog.recommendationChanges.first)
        #expect(change.current.id == "generative-ui")
        #expect(change.replacement?.id == "excalidraw")
        #expect(change.canInstallReplacement)
        #expect(!change.canRemoveCurrent)
        #expect(fixture.packageCommands.isEmpty)
    }

    @Test func keepUsingPersistsForTheDecisionButNotForANewRecommendation() throws {
        let fixture = try RecommendationCatalogFixture()
        defer { fixture.cleanUp() }
        let id = try #require(fixture.catalog.recommendationChanges.first?.id)
        fixture.catalog.keepUsing(id)
        #expect(fixture.catalog.recommendationChanges.isEmpty)
        #expect(fixture.catalog.recommendationChange(for: "generative-ui") != nil)
        #expect(fixture.catalog.filtered.contains { $0.id == "generative-ui" })
        #expect(fixture.packageCommands.isEmpty)

        // A fresh UserDefaults and catalog instance model reopening the app.
        let defaults = try #require(UserDefaults(suiteName: fixture.suite))
        let reopened = fixture.reopen(defaults: defaults)
        #expect(reopened.recommendationChanges.isEmpty)
        #expect(reopened.recommendationChange(for: "generative-ui") != nil)
        let revised = PickyPluginRecommendation(
            id: "generative-ui-to-excalidraw-v2", pluginID: "generative-ui",
            replacementID: "excalidraw", reasonKey: PickyPluginRecommendation.generativeUI.reasonKey
        )
        let newDecision = fixture.reopen(defaults: defaults, recommendations: [revised])
        #expect(newDecision.recommendationChanges.map(\.id) == [revised.id])
    }

    @Test func replacementInstallRequiresAcknowledgmentAndNeverAutomaticallyRemovesOriginal() async throws {
        let fixture = try RecommendationCatalogFixture()
        defer { fixture.cleanUp() }
        let catalog = fixture.catalog
        let id = try #require(catalog.recommendationChanges.first?.id)
        catalog.installReplacement(for: id)
        catalog.installReplacement(for: id)
        catalog.keepUsing(id)
        catalog.removeReplacedPlugin(for: id)
        #expect(catalog.recommendationChanges.first?.isBusy == true)
        #expect(catalog.recommendationChanges.first?.canRemoveCurrent == false)
        try await waitUntil { fixture.packageCommands.count == 1 }
        let command = try #require(fixture.packageCommands.first)
        #expect(command.type == .installPackage)
        #expect(command.source == PickyCuratedPlugin.excalidraw.source)

        fixture.installed.sources.insert(PickyCuratedPlugin.excalidraw.source)
        catalog.curated.refresh()
        #expect(catalog.recommendationChanges.first?.canRemoveCurrent == false)
        fixture.client.complete(command, operation: .install, ok: true)
        try await waitUntil { catalog.recommendationChanges.first?.canRemoveCurrent == true }
        #expect(catalog.item(id: "generative-ui")?.isInstalled == true)
        #expect(fixture.packageCommands.count == 1)

        catalog.removeReplacedPlugin(for: id)
        try await waitUntil { fixture.packageCommands.count == 2 }
        let removal = fixture.packageCommands[1]
        #expect(removal.type == .removePackage)
        #expect(removal.source == PickyCuratedPlugin.generativeUI.source)
        #expect(catalog.recommendationChanges.first?.isBusy == true)
        fixture.installed.sources.remove(PickyCuratedPlugin.generativeUI.source)
        fixture.client.complete(removal, operation: .remove, ok: true)
        try await waitUntil { catalog.recommendationChanges.isEmpty }
        #expect(!catalog.filtered.contains { $0.id == "generative-ui" })
        #expect(catalog.item(id: "excalidraw")?.isInstalled == true)
    }

    @Test func failedReplacementInstallKeepsOriginalAndAllowsRetry() async throws {
        let fixture = try RecommendationCatalogFixture()
        defer { fixture.cleanUp() }
        let catalog = fixture.catalog
        let id = try #require(catalog.recommendationChanges.first?.id)
        catalog.installReplacement(for: id)
        try await waitUntil { fixture.packageCommands.count == 1 }
        fixture.client.complete(fixture.packageCommands[0], operation: .install, ok: false)
        try await waitUntil { catalog.recommendationChanges.first?.errorMessage != nil }
        let failed = try #require(catalog.recommendationChanges.first)
        #expect(failed.current.isInstalled)
        #expect(failed.canInstallReplacement)
        #expect(!failed.canRemoveCurrent)
        #expect(failed.errorMessage == L10n.t("hub.plugins.error.failed.install"))
        catalog.installReplacement(for: id)
        try await waitUntil { fixture.packageCommands.count == 2 }
        #expect(fixture.packageCommands[1].type == .installPackage)
        #expect(catalog.recommendationChanges.first?.errorMessage == nil)
        fixture.installed.sources.insert(PickyCuratedPlugin.excalidraw.source)
        fixture.client.complete(fixture.packageCommands[1], operation: .install, ok: true)
        try await waitUntil { catalog.recommendationChanges.first?.canRemoveCurrent == true }
    }

    @Test func failedRemovalRetainsAdviceAndCanRetryWithoutReinstallingReplacement() async throws {
        let fixture = try RecommendationCatalogFixture(installed: [PickyCuratedPlugin.generativeUI.source, PickyCuratedPlugin.excalidraw.source])
        defer { fixture.cleanUp() }
        let catalog = fixture.catalog
        let id = try #require(catalog.recommendationChanges.first?.id)
        #expect(catalog.recommendationChanges.first?.canRemoveCurrent == true)
        catalog.removeReplacedPlugin(for: id)
        try await waitUntil { fixture.packageCommands.count == 1 }
        fixture.client.complete(fixture.packageCommands[0], operation: .remove, ok: false)
        try await waitUntil { catalog.recommendationChanges.first?.errorMessage != nil }
        #expect(catalog.recommendationChanges.first?.canRemoveCurrent == true)
        #expect(catalog.recommendationChanges.first?.errorMessage == L10n.t("hub.plugins.error.failed.remove"))
        catalog.removeReplacedPlugin(for: id)
        try await waitUntil { fixture.packageCommands.count == 2 }
        #expect(fixture.packageCommands.allSatisfy { $0.type == .removePackage })
        fixture.installed.sources.remove(PickyCuratedPlugin.generativeUI.source)
        fixture.client.complete(fixture.packageCommands[1], operation: .remove, ok: true)
        try await waitUntil { catalog.recommendationChanges.isEmpty }
    }

    @Test func confirmationRechecksReplacementAndConflictsNeverAuthorizeRemoval() async throws {
        let fixture = try RecommendationCatalogFixture(installed: [PickyCuratedPlugin.generativeUI.source, PickyCuratedPlugin.excalidraw.source])
        defer { fixture.cleanUp() }
        let catalog = fixture.catalog
        let id = try #require(catalog.recommendationChanges.first?.id)
        #expect(catalog.recommendationChanges.first?.canRemoveCurrent == true)
        fixture.installed.sources.remove(PickyCuratedPlugin.excalidraw.source)
        catalog.curated.refresh()
        catalog.removeReplacedPlugin(for: id)
        #expect(!catalog.items.contains { $0.isBusy })
        #expect(catalog.item(id: "generative-ui")?.isInstalled == true)

        fixture.reportedConflicts = [PickyPackageConflict(
            source: PickyCuratedPlugin.excalidraw.source, kind: .skill,
            name: "excalidraw", ownerPath: "/fixture/skills/excalidraw"
        )]
        catalog.refresh()
        try await waitUntil { catalog.item(id: "excalidraw")?.conflicts.isEmpty == false }
        let change = try #require(catalog.recommendationChanges.first)
        #expect(change.needsReplacementAttention)
        #expect(!change.canInstallReplacement && !change.canRemoveCurrent)
        catalog.installReplacement(for: id)
        catalog.removeReplacedPlugin(for: id)
        #expect(!catalog.items.contains { $0.isBusy })
        #expect(fixture.packageCommands.isEmpty)
    }

    @Test func pluginsPickyAlreadyShipsAreNeverOfferedToNewUsers() throws {
        let fixture = try RecommendationCatalogFixture(installed: [], plugins: Self.builtInPlugins + [.vccKo])
        defer { fixture.cleanUp() }
        let catalog = fixture.catalog
        let hidden = Set(Self.builtInPlugins.map(\.id))

        #expect(catalog.filtered.map(\.id) == ["vcc-ko"])
        #expect(catalog.recommendedItems.map(\.id) == ["vcc-ko"])
        #expect(catalog.recommended.allSatisfy { !hidden.contains($0.id) })
        #expect(catalog.recommendationChanges.isEmpty)
        for plugin in Self.builtInPlugins {
            let item = try #require(catalog.item(id: plugin.id))
            #expect(!item.canInstall)
            catalog.install(item)
            #expect(catalog.item(id: plugin.id)?.isBusy == false, "\(plugin.id) must not start installing")
        }
        #expect(fixture.packageCommands.isEmpty)
    }

    @Test(arguments: ["ask-user-question", "enhanced-bash", "subagent", "bash-async", "auto-name", "memory-layer"])
    func installedPluginPickyAlreadyShipsCanBeRemovedWithoutInstallingAnything(id: String) async throws {
        let plugin = try #require(Self.builtInPlugins.first { $0.id == id })
        let fixture = try RecommendationCatalogFixture(installed: [plugin.source], plugins: Self.builtInPlugins)
        defer { fixture.cleanUp() }
        let catalog = fixture.catalog

        #expect(catalog.filtered.map(\.id) == [id], "Only the installed copy stays manageable")
        let change = try #require(catalog.recommendationChanges.first)
        #expect(catalog.recommendationChanges.count == 1)
        #expect(change.current.id == id)
        #expect(change.replacement == nil)
        #expect(change.canRemoveCurrent)
        #expect(!change.canInstallReplacement && !change.needsReplacementAttention)
        catalog.installReplacement(for: change.id)
        #expect(fixture.packageCommands.isEmpty)

        catalog.removeReplacedPlugin(for: change.id)
        try await waitUntil { fixture.packageCommands.count == 1 }
        let removal = fixture.packageCommands[0]
        #expect(removal.type == .removePackage)
        #expect(removal.source == plugin.source)
        #expect(catalog.recommendationChanges.first?.isBusy == true)
        fixture.installed.sources.remove(plugin.source)
        fixture.client.complete(removal, operation: .remove, ok: true)
        try await waitUntil { catalog.recommendationChanges.isEmpty }
        #expect(catalog.filtered.isEmpty)
        #expect(fixture.packageCommands.count == 1)
    }

    @Test func failedRemovalOfAPluginPickyShipsKeepsTheAdviceAndAllowsRetry() async throws {
        let plugin = PickyCuratedPlugin.subagent
        let fixture = try RecommendationCatalogFixture(installed: [plugin.source], plugins: [plugin])
        defer { fixture.cleanUp() }
        let catalog = fixture.catalog
        let id = try #require(catalog.recommendationChanges.first?.id)

        catalog.removeReplacedPlugin(for: id)
        try await waitUntil { fixture.packageCommands.count == 1 }
        fixture.client.complete(fixture.packageCommands[0], operation: .remove, ok: false)
        try await waitUntil { catalog.recommendationChanges.first?.errorMessage != nil }
        #expect(catalog.recommendationChanges.first?.canRemoveCurrent == true)
        catalog.removeReplacedPlugin(for: id)
        try await waitUntil { fixture.packageCommands.count == 2 }
        #expect(fixture.packageCommands.allSatisfy { $0.type == .removePackage && $0.source == plugin.source })
    }

    @Test func keepingBashAsyncUnderTheOldEnhancedBashAdviceDoesNotHideTheNewDecision() throws {
        let fixture = try RecommendationCatalogFixture(
            installed: [PickyCuratedPlugin.bashAsync.source], plugins: [.bashAsync, .enhancedBash]
        )
        defer { fixture.cleanUp() }
        fixture.defaults.set(["bash-async-to-enhanced-bash-v1"], forKey: "picky.hub.plugins.keptRecommendations")

        let reopened = fixture.reopen(defaults: fixture.defaults)
        let change = try #require(reopened.recommendationChanges.first)
        #expect(change.current.id == "bash-async")
        #expect(change.replacement == nil)

        reopened.keepUsing(change.id)
        #expect(reopened.recommendationChanges.isEmpty)
        #expect(fixture.reopen(defaults: fixture.defaults).recommendationChanges.isEmpty)
    }

    @Test func partialReplacementFailureDoesNotOfferOriginalRemoval() async throws {
        let fixture = try RecommendationCatalogFixture()
        defer { fixture.cleanUp() }
        let catalog = fixture.catalog
        let id = try #require(catalog.recommendationChanges.first?.id)
        catalog.installReplacement(for: id)
        try await waitUntil { fixture.packageCommands.count == 1 }
        fixture.installed.sources.insert(PickyCuratedPlugin.excalidraw.source)
        fixture.client.complete(fixture.packageCommands[0], operation: .install, ok: false, packageChanged: true)
        try await waitUntil { catalog.recommendationChanges.first?.errorMessage != nil }
        let change = try #require(catalog.recommendationChanges.first)
        #expect(change.replacement?.isInstalled == true)
        #expect(change.needsReplacementAttention)
        #expect(!change.canRemoveCurrent)
        #expect(change.errorMessage == L10n.t("hub.plugins.error.partial"))
        catalog.removeReplacedPlugin(for: id)
        #expect(catalog.item(id: "generative-ui")?.isBusy == false)
        #expect(fixture.packageCommands.count == 1)
        #expect(catalog.item(id: "generative-ui")?.isInstalled == true)
    }

    @Test(arguments: zip(["ko", "en", "ja"], ["rigorous-engineering-ko", "rigorous-engineering-en", "rigorous-engineering-en"]))
    func aPluginPublishedOncePerLanguageIsOfferedInTheUsersLanguage(language: String, offered: String) throws {
        let fixture = LanguageEditionCatalogFixture(language: language)
        defer { fixture.client.disconnect() }
        let catalog = fixture.catalog
        let other = offered == "rigorous-engineering-ko" ? "rigorous-engineering-en" : "rigorous-engineering-ko"

        #expect(catalog.recommendedItems.map(\.id) == ["excalidraw", offered], "A language with no edition gets the English one")
        #expect(catalog.item(id: offered)?.canInstall == true)

        catalog.query = "refactor"
        #expect(catalog.filtered.map(\.id) == [offered], "Searching for one of its skills finds only the offered edition")
        catalog.query = ""
        catalog.install(try #require(catalog.item(id: other)))
        #expect(catalog.item(id: other)?.isBusy == false, "Installing the edition that is not offered starts nothing")
        #expect(catalog.item(id: other)?.canInstall == false)
        #expect(fixture.client.sentCommands.isEmpty, "The edition that is not offered cannot be installed from the catalog")
    }

    @Test func anInstalledLanguageEditionKeepsTheOtherOneOutAfterTheLanguageChanges() throws {
        let fixture = LanguageEditionCatalogFixture(language: "en", installed: [PickyCuratedPlugin.rigorousEngineeringKo.source])
        defer { fixture.client.disconnect() }
        let catalog = fixture.catalog

        #expect(catalog.filtered.map(\.id) == ["excalidraw", "rigorous-engineering-ko"], "The installed edition stays manageable")
        #expect(catalog.recommendedItems.map(\.id) == ["excalidraw"], "The English edition is not offered next to an installed one")
        #expect(catalog.item(id: "rigorous-engineering-ko")?.title == L10n.t("extensions.curated.rigorousEngineeringKo.title"))

        catalog.install(try #require(catalog.item(id: "rigorous-engineering-en")))
        #expect(catalog.item(id: "rigorous-engineering-en")?.isBusy == false)
        #expect(catalog.item(id: "rigorous-engineering-en")?.canInstall == false)
        #expect(fixture.client.sentCommands.isEmpty)
    }

    @Test func theOtherLanguageEditionStaysOutWhileOneInstallsAndReturnsOnlyAfterItIsRemoved() async throws {
        let fixture = LanguageEditionCatalogFixture(language: "ko")
        defer { fixture.client.disconnect() }
        let catalog = fixture.catalog
        let korean = PickyCuratedPlugin.rigorousEngineeringKo

        catalog.install(try #require(catalog.item(id: korean.id)))
        try await waitUntil { fixture.client.sentCommands.count == 1 }
        let install = fixture.client.sentCommands[0]
        #expect(install.type == .installPackage)
        #expect(install.source == korean.source)

        // The user switches Picky to English while the Korean edition is still installing.
        fixture.language = "en"
        #expect(catalog.recommendedItems.map(\.id) == ["excalidraw", korean.id])
        fixture.installed.sources.insert(korean.source)
        fixture.client.complete(install, operation: .install, ok: true)
        try await waitUntil { catalog.item(id: korean.id)?.isInstalled == true && catalog.item(id: korean.id)?.isBusy == false }
        #expect(catalog.recommendedItems.map(\.id) == ["excalidraw"])
        #expect(catalog.item(id: "rigorous-engineering-en")?.canInstall == false)

        catalog.remove(try #require(catalog.item(id: korean.id)))
        try await waitUntil { fixture.client.sentCommands.count == 2 }
        fixture.installed.sources.remove(korean.source)
        fixture.client.complete(fixture.client.sentCommands[1], operation: .remove, ok: true)
        try await waitUntil { catalog.recommendedItems.contains { $0.id == "rigorous-engineering-en" } }
        #expect(catalog.recommendedItems.map(\.id) == ["excalidraw", "rigorous-engineering-en"], "With none installed, the language decides again")
    }

    private static let builtInPlugins: [PickyCuratedPlugin] = [.askUserQuestion, .enhancedBash, .subagent, .bashAsync, .autoName, .memoryLayer]

    /// Whatever the feedback line says, the installed Cron card keeps its common actions.
    private func expectCommonCronActions(_ item: PickyHubPluginItem) {
        #expect(item.plugin.kind == .cron, "The jobs and daemon-setup actions belong to the Cron card")
        #expect(item.isInstalled)
        #expect(item.statusLabel == L10n.t("hub.plugins.detail.installed"))
        #expect(!item.canRemove, "Cron is part of Picky: the card offers no removal")
    }

    private func renderCronCard(_ catalog: PickyHubPluginCatalogViewModel, state: String) throws {
        let output = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("build/render-gallery/cron-feedback", isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        for (width, scale, appearance) in [(420.0, 1.0, NSAppearance.Name.aqua), (320.0, 1.3, .darkAqua)] {
            let size = CGSize(width: width, height: 640)
            let root = CronCardFixture(catalog: catalog)
                .environment(\.locale, LocaleManager.shared.effectiveLocale)
                .fixedSize(horizontal: false, vertical: true)
                .environment(\.pickyAppFontScale, scale)
                .padding(PickyHubTheme.Spacing.field)
                .frame(width: size.width, height: size.height, alignment: .topLeading)
            let bitmap = try #require(PickyRenderGalleryRasterizer.rasterize(
                root, logicalSize: size, scale: 2, appearance: appearance
            ))
            let png = try #require(bitmap.representation(using: .png, properties: [:]))
            try png.write(to: output.appendingPathComponent("cron-\(state)-\(Int(width))-\(Int(scale * 100)).png"))
        }
    }

    private func makeCatalog(
        plugins: [PickyCuratedPlugin],
        client: HubPluginFanoutClient? = nil,
        status: PickyCuratedPluginInstaller.Status = .notInstalled
    ) -> PickyHubPluginCatalogViewModel {
        let reloadController = PickyPluginReloadController(client: client ?? HubPluginFanoutClient())
        let curated = PickyCuratedPluginsViewModel(
            plugins: plugins,
            statusForSource: { _ in status }
        )
        return PickyHubPluginCatalogViewModel(curated: curated, pluginReloadController: reloadController)
    }

    private func waitUntil(
        timeout: TimeInterval = 2,
        _ condition: @escaping @MainActor () -> Bool
    ) async throws {
        let deadline = Date().addingTimeInterval(timeout)
        while !condition() {
            if Date() >= deadline {
                Issue.record("Timed out waiting for plugin catalog feedback")
                return
            }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
    }
}

private final class HubPluginFanoutClient: PickyAgentClient, @unchecked Sendable {
    private let lock = NSLock()
    private var subscribers: [AsyncStream<PickyClientEvent>.Continuation] = []
    private var commands: [PickyCommandEnvelope] = []
    @MainActor var beforeSend: ((PickyCommandEnvelope) async -> Void)?

    var events: AsyncStream<PickyClientEvent> {
        AsyncStream { continuation in lock.withLock { subscribers.append(continuation) } }
    }

    /// Package commands only. A successful change also asks the daemons to
    /// reload plugins, and a plugin that checks duplicates (Cron) re-reads them;
    /// those requests are left out so the package command contracts below stay exact.
    var sentCommands: [PickyCommandEnvelope] {
        lock.withLock { commands.filter { $0.type != .reloadPlugins && $0.type != .inspectPackageConflicts } }
    }
    var reloadRequestCount: Int { lock.withLock { commands.filter { $0.type == .reloadPlugins }.count } }

    func connect() async { emit(.connected) }
    func disconnect() {
        let continuations = lock.withLock { subscribers }
        for continuation in continuations { continuation.finish() }
    }
    func submit(_ submission: PickyAgentSubmission) async throws -> PickyAgentSubmissionReceipt {
        PickyAgentSubmissionReceipt(sessionID: "unused", message: "unused")
    }
    func send(_ command: PickyCommandEnvelope) async throws {
        lock.withLock { commands.append(command) }
        let callback = await MainActor.run { beforeSend }
        await callback?(command)
    }
    func emit(_ event: PickyClientEvent) {
        for continuation in lock.withLock({ subscribers }) { continuation.yield(event) }
    }

    func complete(
        _ command: PickyCommandEnvelope,
        operation: PickyPackageOperation,
        ok: Bool,
        errorMessage: String? = nil,
        packageChanged: Bool? = nil
    ) {
        emit(.protocolEvent(PickyEventEnvelope(
            id: "plugin-complete-\(command.id)",
            protocolVersion: pickyAgentProtocolVersion,
            timestamp: Date(),
            event: .packageOperationCompleted(PickyPackageOperationCompletedEvent(
                requestId: command.id,
                operation: operation,
                source: command.source ?? "",
                ok: ok,
                errorMessage: errorMessage,
                packageChanged: packageChanged
            ))
        )))
    }
}

private struct CronCardFixture: View {
    @ObservedObject var catalog: PickyHubPluginCatalogViewModel
    @FocusState private var focusedControl: String?

    var body: some View {
        if let item = catalog.item(id: "cron") {
            PickyHubPluginCardView(
                item: item, onDetail: {}, onInstall: {}, onRemove: {}, onUpdate: {},
                onViewCronJobs: {}, onSetupCronDaemon: { catalog.setup(item) },
                focusedControl: $focusedControl
            )
        }
    }
}

@MainActor
private final class BundledFeatureSettings {
    var enabled: Set<String> = []
}

@MainActor
private struct BundledCatalogFixture {
    let root: URL
    let client: HubPluginFanoutClient
    let reload: PickyPluginReloadController
    let bundled: PickyExtensionsSectionViewModel
    let catalog: PickyHubPluginCatalogViewModel

    /// The setting behind each bundled feature, kept in memory so no test touches the user's settings file.
    let featureSettings = BundledFeatureSettings()

    init(
        plugins: [PickyCuratedPlugin] = [.diffReview], bundledSkills: [String] = ["picky-cli"],
        installedSources: Set<String> = [], features: [String] = []
    ) throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("picky-catalog-\(UUID().uuidString)")
        let resources = root.appendingPathComponent("Resources")
        for path in ["pi-extensions/picky-handoff/index.ts"] + bundledSkills.map({ "pi-skills/\($0)/SKILL.md" }) {
            let file = resources.appendingPathComponent(path)
            try FileManager.default.createDirectory(
                at: file.deletingLastPathComponent(), withIntermediateDirectories: true
            )
            try Data("original".utf8).write(to: file)
        }
        client = HubPluginFanoutClient()
        reload = PickyPluginReloadController(client: client)
        bundled = PickyExtensionsSectionViewModel(
            bundleResourceURL: resources, homeURL: root.appendingPathComponent("home"), features: features,
            featureEnabled: { [featureSettings] in featureSettings.enabled.contains($0) },
            setFeatureEnabled: { [featureSettings] name, enabled in
                if enabled { featureSettings.enabled.insert(name) } else { featureSettings.enabled.remove(name) }
            }
        )
        catalog = PickyHubPluginCatalogViewModel(
            curated: PickyCuratedPluginsViewModel(
                plugins: plugins,
                statusForSource: { installedSources.contains($0) ? .installed(isPinned: false) : .notInstalled }
            ),
            pluginReloadController: reload, bundled: bundled
        )
    }

    func sourceFile(_ id: String) -> URL {
        root.appendingPathComponent(id == "picky-handoff"
            ? "Resources/pi-extensions/picky-handoff/index.ts" : "Resources/pi-skills/picky-cli/SKILL.md")
    }

    func targetFile(_ id: String) -> URL {
        root.appendingPathComponent(id == "picky-handoff"
            ? "home/.pi/agent/extensions/picky-handoff/index.ts" : "home/.pi/agent/skills/picky-cli/SKILL.md")
    }

    func cleanUp() { try? FileManager.default.removeItem(at: root) }
}

@MainActor
private final class RecommendationInstalledState {
    var sources: Set<String>
    init(_ sources: Set<String>) { self.sources = sources }
}

@MainActor
private final class RecommendationCatalogFixture {
    let suite = "PickyRecommendationTests.\(UUID().uuidString)"
    let defaults: UserDefaults
    let client: HubPluginFanoutClient
    let installed: RecommendationInstalledState
    let catalog: PickyHubPluginCatalogViewModel
    var reportedConflicts: [PickyPackageConflict] = []

    var packageCommands: [PickyCommandEnvelope] {
        client.sentCommands.filter { [.installPackage, .removePackage, .updatePackage].contains($0.type) }
    }

    let plugins: [PickyCuratedPlugin]

    init(
        installed sources: Set<String> = [PickyCuratedPlugin.generativeUI.source],
        plugins: [PickyCuratedPlugin] = [.generativeUI, .excalidraw]
    ) throws {
        self.plugins = plugins
        defaults = try #require(UserDefaults(suiteName: suite))
        let installed = RecommendationInstalledState(sources)
        self.installed = installed
        let client = HubPluginFanoutClient()
        self.client = client
        let curated = PickyCuratedPluginsViewModel(
            plugins: plugins,
            statusForSource: { installed.sources.contains($0) ? .installed(isPinned: false) : .notInstalled },
            installedVersionForSource: { _ in nil }
        )
        catalog = PickyHubPluginCatalogViewModel(
            curated: curated, pluginReloadController: PickyPluginReloadController(client: client), defaults: defaults
        )
        client.beforeSend = { [weak self, weak client] command in
            await MainActor.run {
                guard let self, let client else { return }
                switch command.type {
                case .inspectPackageConflicts:
                    client.emit(.protocolEvent(PickyEventEnvelope(
                        id: "conflicts-\(command.id)", protocolVersion: pickyAgentProtocolVersion, timestamp: Date(),
                        event: .packageConflicts(PickyPackageConflictsEvent(commandId: command.id, conflicts: self.reportedConflicts, failed: nil))
                    )))
                case .checkPackageUpdates:
                    client.emit(.protocolEvent(PickyEventEnvelope(
                        id: "updates-\(command.id)", protocolVersion: pickyAgentProtocolVersion, timestamp: Date(),
                        event: .packageUpdatesAvailable(PickyPackageUpdatesAvailableEvent(commandId: command.id, sources: []))
                    )))
                default: break
                }
            }
        }
    }

    func reopen(defaults: UserDefaults, recommendations: [PickyPluginRecommendation] = PickyPluginRecommendation.current) -> PickyHubPluginCatalogViewModel {
        let installed = installed
        let curated = PickyCuratedPluginsViewModel(
            plugins: plugins,
            statusForSource: { installed.sources.contains($0) ? .installed(isPinned: false) : .notInstalled },
            installedVersionForSource: { _ in nil }
        )
        return PickyHubPluginCatalogViewModel(
            curated: curated, pluginReloadController: PickyPluginReloadController(client: client),
            defaults: defaults, recommendations: recommendations
        )
    }

    func cleanUp() {
        client.disconnect()
        defaults.removePersistentDomain(forName: suite)
    }
}

/// A catalog with both language editions of one plugin and one ordinary skill, whose language the test can change.
@MainActor
private final class LanguageEditionCatalogFixture {
    private final class Language {
        var code: String?
        init(_ code: String?) { self.code = code }
    }

    let client = HubPluginFanoutClient()
    let installed: RecommendationInstalledState
    let catalog: PickyHubPluginCatalogViewModel
    private let currentLanguage: Language
    var language: String? {
        get { currentLanguage.code }
        set { currentLanguage.code = newValue }
    }

    init(language: String?, installed sources: Set<String> = []) {
        let currentLanguage = Language(language)
        self.currentLanguage = currentLanguage
        let installed = RecommendationInstalledState(sources)
        self.installed = installed
        let curated = PickyCuratedPluginsViewModel(
            plugins: [.excalidraw, .rigorousEngineeringKo, .rigorousEngineeringEn],
            statusForSource: { installed.sources.contains($0) ? .installed(isPinned: false) : .notInstalled },
            installedVersionForSource: { _ in nil }
        )
        catalog = PickyHubPluginCatalogViewModel(
            curated: curated, pluginReloadController: PickyPluginReloadController(client: client),
            preferredLanguageCode: { currentLanguage.code }
        )
    }
}
