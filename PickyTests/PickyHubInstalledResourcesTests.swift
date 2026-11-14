//
//  PickyHubInstalledResourcesTests.swift
//  PickyTests
//
//  The installed half of the Plugins tabs: how agentd's resources and the
//  catalog combine into groups, and the changes a row sends back to agentd.
//

import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyHubInstalledResourcesTests {
    private static let agentDir = "/Users/me/.pi/agent"

    // MARK: - Grouping

    @Test func catalogPluginKeepsItsCatalogRowAndIsNotListedAgainAsAPackage() {
        let pinned = Self.package("\(PickyCuratedPlugin.webAccess.source)@0.2.0", name: "@ryan_nookpi/pi-extension-web-access")
        let other = Self.package("npm:@acme/pi-extension-open-pr", name: "@acme/pi-extension-open-pr")

        let groups = PickyHubInstalledPresentation.groups(
            kind: .extension, resources: [pinned, other], catalogItems: [Self.item(.webAccess)],
            agentDir: Self.agentDir, query: ""
        )

        #expect(groups.map(\.kind) == [.catalog, .packages])
        #expect(groups[0].rows.map(\.id) == ["web-access"])
        // The pinned source still links, so the catalog row can switch the package on or off.
        #expect(groups[0].rows.first?.resource?.id == pinned.id)
        #expect(groups[1].rows.map(\.title) == ["open-pr"])
    }

    @Test func bundledFolderBelongsToItsCatalogEntryEvenWhenNotInstalledThere() {
        let handoff = Self.local("\(Self.agentDir)/extensions/picky-handoff", name: "picky-handoff")
        let notify = Self.local("\(Self.agentDir)/extensions/notify", name: "notify")
        let developerCopy = Self.item(Self.bundledHandoff, installed: false, bundled: .developerOverride(target: "/src/picky-handoff"))

        let groups = PickyHubInstalledPresentation.groups(
            kind: .extension, resources: [handoff, notify], catalogItems: [developerCopy],
            agentDir: Self.agentDir, query: ""
        )

        #expect(groups.map(\.kind) == [.folder("\(Self.agentDir)/extensions")])
        #expect(groups[0].rows.map(\.title) == ["notify"])
    }

    @Test func localFoldersFromTheAgentDirectoryComeFirst() {
        let shared = Self.local("/Users/me/.agents/skills/gws", name: "gws", kind: .skill, baseDir: "/Users/me/.agents/skills")
        let own = Self.local("\(Self.agentDir)/skills/handoff", name: "handoff", kind: .skill, baseDir: "\(Self.agentDir)/skills")

        let groups = PickyHubInstalledPresentation.groups(
            kind: .skill, resources: [shared, own], catalogItems: [], agentDir: Self.agentDir, query: ""
        )

        #expect(groups.map(\.kind) == [.folder("\(Self.agentDir)/skills"), .folder("/Users/me/.agents/skills")])
    }

    @Test func searchFindsRowsByCommandAndHidesEmptyGroups() {
        let bookmark = Self.local("\(Self.agentDir)/extensions/bookmark", name: "bookmark", commands: ["bookmark"])
        let footer = Self.local("\(Self.agentDir)/extensions/footer", name: "footer")
        let openPR = Self.package("npm:@acme/pi-extension-open-pr", name: "@acme/pi-extension-open-pr", description: "Open the pull request.")

        let byCommand = PickyHubInstalledPresentation.groups(
            kind: .extension, resources: [bookmark, footer, openPR], catalogItems: [], agentDir: Self.agentDir, query: "BOOKMARK"
        )
        let byDescription = PickyHubInstalledPresentation.groups(
            kind: .extension, resources: [bookmark, footer, openPR], catalogItems: [], agentDir: Self.agentDir, query: "pull request"
        )

        #expect(byCommand.flatMap(\.rows).map(\.title) == ["bookmark"])
        #expect(byDescription.map(\.kind) == [.packages])
    }

    @Test func folderRowsAreReadOnly() {
        let project = Self.local("/Users/me/code/shop/.agents/skills/release", name: "release", kind: .skill, scope: .project)

        let rows = PickyHubInstalledPresentation.folderRows(kind: .skill, resources: [project], query: "")

        #expect(rows.map(\.title) == ["release"])
        #expect(rows.allSatisfy { !$0.canToggle })
    }

    /// Picky depends on Cron, so its row has no switch even when Pi lists the package; the row says why instead.
    @Test func cronRowIsRequiredByPickyAndHasNoSwitchWhileOtherPluginsKeepTheirs() throws {
        let cronPackage = Self.package(PickyCuratedPlugin.cron.source, name: "@ryan_nookpi/pi-extension-cron")
        let webPackage = Self.package(PickyCuratedPlugin.webAccess.source, name: "@ryan_nookpi/pi-extension-web-access")

        let groups = PickyHubInstalledPresentation.groups(
            kind: .extension, resources: [cronPackage, webPackage],
            catalogItems: [Self.item(.cron), Self.item(.webAccess)], agentDir: Self.agentDir, query: ""
        )

        let rows = try #require(groups.first { $0.kind == .catalog }).rows
        let cron = try #require(rows.first { $0.id == "cron" })
        let web = try #require(rows.first { $0.id == "web-access" })
        #expect(cron.resource != nil)
        #expect(cron.isRequiredByPicky)
        #expect(!cron.canToggle)
        #expect(!web.isRequiredByPicky)
        #expect(web.canToggle)
    }

    @Test func problemsCountOnlyResourcesPiTriesToLoad() {
        let failing = Self.local("\(Self.agentDir)/extensions/slack", name: "slack", loadError: "Cannot find module")
        let switchedOff = Self.local("\(Self.agentDir)/extensions/old", name: "old", enabled: false, loadError: "stale")
        let shadowed = Self.local("/Users/me/.agents/skills/excalidraw", name: "excalidraw", kind: .skill,
                                  shadowedBy: .init(name: "excalidraw", path: "\(Self.agentDir)/npm/node_modules/x/SKILL.md"))

        let extensions = PickyHubInstalledPresentation.problemCounts(kind: .extension, resources: [failing, switchedOff, shadowed])
        let skills = PickyHubInstalledPresentation.problemCounts(kind: .skill, resources: [failing, switchedOff, shadowed])

        #expect(extensions.failed == 1)
        #expect(skills.shadowed == 1)
    }

    @Test func packagesReadWithoutScopeOrPiPrefixes() {
        #expect(PickyHubInstalledPresentation.displayName(for: Self.package("npm:@acme/pi-extension-open-pr", name: "@acme/pi-extension-open-pr")) == "open-pr")
        let oneSkill = Self.package("npm:@dev/pi-whiteboard", name: "whiteboard", kind: .skill, packageName: "@dev/pi-whiteboard", skills: ["whiteboard"])
        #expect(PickyHubInstalledPresentation.displayName(for: oneSkill) == "whiteboard")
    }

    // MARK: - Changes sent to agentd

    @Test func turningOffSendsTheResourceAndAppliesTheChangeToSessions() async throws {
        let notify = Self.local("\(Self.agentDir)/extensions/notify/index.ts", name: "notify")
        let client = PluginResourceFakeClient(resources: [notify])
        let reload = PickyPluginReloadController(client: client)
        let model = PickyHubInstalledResourcesViewModel(client: client, pluginReloadController: reload)
        await model.refresh()

        await model.setEnabled(false, for: model.resources[0])

        let toggle = try #require(client.sent.first { $0.type == .setPluginResourceEnabled })
        #expect(toggle.resourceId == notify.id)
        #expect(toggle.resourceKind == .extension)
        #expect(toggle.enabled == false)
        #expect(model.resources.first?.enabled == false)
        #expect(model.errorsByID.isEmpty)
        #expect(reload.hasPendingChanges)
        #expect(await Self.eventually { client.sent.contains { $0.type == .reloadPlugins } })
    }

    @Test func aResourceThatIsGoneShowsWhyWithoutApplyingAChange() async {
        let notify = Self.local("\(Self.agentDir)/extensions/notify/index.ts", name: "notify")
        let client = PluginResourceFakeClient(resources: [notify])
        client.rejectToggle = (code: "notFound", message: "No installed extension matches")
        let reload = PickyPluginReloadController(client: client)
        let model = PickyHubInstalledResourcesViewModel(client: client, pluginReloadController: reload)
        await model.refresh()

        await model.setEnabled(false, for: model.resources[0])

        #expect(model.errorsByID[notify.id] == L10n.t("hub.plugins.installed.error.notFound"))
        #expect(!reload.hasPendingChanges)
        #expect(client.sent.filter { $0.type == .listPluginResources }.count == 2)
    }

    @Test func movesOnlyTheReportedFolderToTheTrash() async {
        let notify = Self.local("\(Self.agentDir)/extensions/notify", name: "notify", removal: .trash, trashPath: "\(Self.agentDir)/extensions/notify")
        let settingsPath = Self.local("/Users/me/code/tools/ext.ts", name: "ext", source: "local")
        let client = PluginResourceFakeClient(resources: [notify, settingsPath])
        let reload = PickyPluginReloadController(client: client)
        var trashed: [String] = []
        let model = PickyHubInstalledResourcesViewModel(client: client, pluginReloadController: reload, trashItem: { trashed.append($0.path) })
        await model.refresh()

        await model.moveToTrash(settingsPath)
        await model.moveToTrash(notify)

        #expect(trashed == ["\(Self.agentDir)/extensions/notify"])
        #expect(model.feedback?.isError == false)
        #expect(reload.hasPendingChanges)
    }

    // MARK: - Subagents

    @Test func subagentRowJoinsTheRecommendedGroupOnceTheStateLoaded() {
        let loaded = Self.subagentState(enabled: true)

        let before = PickyHubInstalledPresentation.groups(kind: .extension, resources: [], catalogItems: [], agentDir: Self.agentDir, query: "")
        let on = PickyHubInstalledPresentation.groups(kind: .extension, resources: [], catalogItems: [], agentDir: Self.agentDir, query: "", subagents: loaded)
        let off = PickyHubInstalledPresentation.groups(
            kind: .extension, resources: [], catalogItems: [], agentDir: Self.agentDir, query: "", subagents: Self.subagentState(enabled: false)
        )
        let skillTab = PickyHubInstalledPresentation.groups(kind: .skill, resources: [], catalogItems: [], agentDir: Self.agentDir, query: "", subagents: loaded)

        #expect(before.isEmpty)
        #expect(skillTab.isEmpty)
        #expect(on.map(\.kind) == [.catalog])
        let row = on[0].rows[0]
        #expect(row.isSubagents)
        #expect(row.isEnabled && row.canToggle)
        #expect(row.summary?.contains("2") == true)
        #expect(row.resource == nil)
        // Switched off, the row stays and its switch reads off.
        #expect(off[0].rows[0].isEnabled == false)
        #expect(off[0].rows[0].canToggle)
    }

    @Test func subagentSkillsFormOneGroupAndNoRowAppearsTwice() {
        let skills = Self.subagentSkillResources()
        let handoff = Self.local("\(Self.agentDir)/skills/handoff", name: "handoff", kind: .skill, baseDir: "\(Self.agentDir)/skills")

        let groups = PickyHubInstalledPresentation.groups(
            kind: .skill, resources: skills + [handoff], catalogItems: [], agentDir: Self.agentDir, query: "",
            subagents: Self.subagentState(enabled: true)
        )

        #expect(groups.map(\.kind) == [.subagentSkills, .folder("\(Self.agentDir)/skills")])
        #expect(groups[0].rows.map(\.title) == ["dynamic-workflow", "self-healing", "stress-interview"])
        #expect(groups[1].rows.map(\.title) == ["handoff"])
        let allTitles = groups.flatMap(\.rows).map(\.title)
        #expect(allTitles.count == Set(allTitles).count)
    }

    @Test func subagentSkillRowsOfferNeitherTrashNorRemoval() {
        let skills = Self.subagentSkillResources()
        let groups = PickyHubInstalledPresentation.groups(kind: .skill, resources: skills, catalogItems: [], agentDir: Self.agentDir, query: "")
        let client = PluginResourceFakeClient(resources: skills)
        let reload = PickyPluginReloadController(client: client)
        let catalog = PickyHubPluginCatalogViewModel(
            curated: PickyCuratedPluginsViewModel(plugins: [], statusForSource: { _ in .notInstalled }), pluginReloadController: reload
        )

        for row in groups[0].rows {
            let entries = PickyHubInstalledMenuEntry.entries(for: row, status: PickyHubInstalledRowStatus(), catalog: catalog, actions: Self.noActions)
            // The folders are Picky's own copies and report a Trash removal; the menu still must not offer it.
            #expect(row.resource?.removal == .trash)
            #expect(entries.map(\.id).contains("detail"))
            #expect(!entries.map(\.id).contains("trash") && !entries.map(\.id).contains("remove"))
        }
    }

    @Test func aUsersOwnFolderWithASubagentSkillsNameJoinsTheGroupToo() {
        let own = Self.local("/Users/me/code/skills/self-healing", name: "self-healing", kind: .skill, baseDir: "/Users/me/code/skills")
        let other = Self.local("/Users/me/code/skills/notes", name: "notes", kind: .skill, baseDir: "/Users/me/code/skills")

        let groups = PickyHubInstalledPresentation.groups(kind: .skill, resources: [own, other], catalogItems: [], agentDir: Self.agentDir, query: "")

        #expect(groups.map(\.kind) == [.subagentSkills, .folder("/Users/me/code/skills")])
        #expect(groups[0].rows.map(\.title) == ["self-healing"])
    }

    // MARK: - Fixtures

    private static func subagentState(enabled: Bool) -> PickySubagentsState {
        PickySubagentsState(
            enabled: enabled,
            roles: [
                PickySubagentRole(name: "worker", description: "Implements.", tier: .balanced, prompt: "Work.", builtin: true, modified: false, usedBySkills: []),
                PickySubagentRole(name: "doc-writer", description: "Writes.", tier: .fast, prompt: "Write.", builtin: false, modified: false, usedBySkills: []),
            ],
            deletedBuiltins: []
        )
    }

    private static func subagentSkillResources() -> [PickyPluginResource] {
        PickySkillInstaller.subagentSkills.map {
            local("\(agentDir)/skills/\($0)", name: $0, kind: .skill, baseDir: "\(agentDir)/skills", removal: .trash, trashPath: "\(agentDir)/skills/\($0)")
        }
    }

    private static let noActions = PickyHubInstalledRowActions(
        catalogDetail: { _ in }, catalogRemove: { _ in }, catalogUpdate: { _ in }, catalogSetup: { _ in },
        catalogRemoveDuplicates: { _ in }, viewCronJobs: {}, resourceDetail: { _ in }, resourceUpdate: { _ in },
        resourceRemove: { _ in }, resourceTrash: { _ in }
    )

    private static let bundledHandoff = PickyCuratedPlugin(
        id: "picky-handoff", titleKey: "status.extensions.pickyHandoff.title",
        descriptionKey: "status.extensions.pickyHandoff.description", commandName: "/handoff-to-picky",
        source: "bundled:extension:picky-handoff", resourceKind: .extension
    )

    private static func item(
        _ plugin: PickyCuratedPlugin,
        installed: Bool = true,
        bundled: PickyBundledPluginStatus? = nil
    ) -> PickyHubPluginItem {
        PickyHubPluginItem(
            plugin: plugin, metadata: .metadata(for: plugin),
            status: installed ? .installed(isPinned: false) : .notInstalled,
            installedVersion: installed ? "1.0.0" : nil, errorMessage: nil, successMessage: nil,
            progressMessage: nil, hasUpdate: false, isBusy: false, bundledStatus: bundled
        )
    }

    private static func package(
        _ source: String,
        name: String,
        kind: PickyPluginResourceKind = .extension,
        packageName: String? = nil,
        description: String? = nil,
        skills: [String] = []
    ) -> PickyPluginResource {
        PickyPluginResource(
            id: "package:\(source)", kind: kind, origin: .package, source: source, name: name,
            packageName: packageName ?? name, version: "0.2.0", description: description,
            path: "\(agentDir)/npm/node_modules/\(packageName ?? name)", skills: skills, removal: .package
        )
    }

    private static func local(
        _ path: String,
        name: String,
        kind: PickyPluginResourceKind = .extension,
        scope: PickyPluginResource.Scope = .user,
        source: String = "auto",
        baseDir: String? = nil,
        enabled: Bool = true,
        commands: [String] = [],
        loadError: String? = nil,
        shadowedBy: PickyPluginResource.Shadow? = nil,
        removal: PickyPluginResource.Removal = .none,
        trashPath: String? = nil
    ) -> PickyPluginResource {
        let folder = path.hasSuffix("/index.ts") ? (path as NSString).deletingLastPathComponent : path
        return PickyPluginResource(
            id: "local:\(path)", kind: kind, origin: .local, scope: scope, source: source, name: name,
            path: folder, baseDir: baseDir ?? (folder as NSString).deletingLastPathComponent, enabled: enabled,
            commands: commands, loadError: loadError, shadowedBy: shadowedBy, removal: removal, trashPath: trashPath
        )
    }

    private static func eventually(_ condition: @MainActor () -> Bool) async -> Bool {
        for _ in 0..<200 {
            if condition() { return true }
            try? await Task.sleep(nanoseconds: 5_000_000)
        }
        return condition()
    }
}

/// Answers plugin resource commands the way agentd does, on every open event stream.
@MainActor
private final class PluginResourceFakeClient: PickyAgentClient {
    private(set) var sent: [PickyCommandEnvelope] = []
    var resources: [PickyPluginResource]
    var rejectToggle: (code: String, message: String)?
    private var continuations: [AsyncStream<PickyClientEvent>.Continuation] = []

    init(resources: [PickyPluginResource]) {
        self.resources = resources
    }

    var events: AsyncStream<PickyClientEvent> {
        AsyncStream { continuations.append($0) }
    }

    func connect() async {}
    func submit(_ submission: PickyAgentSubmission) async throws -> PickyAgentSubmissionReceipt {
        throw PickyAgentClientError.disconnected
    }
    func disconnect() {}

    func send(_ command: PickyCommandEnvelope) async throws {
        sent.append(command)
        let event: PickyEvent
        switch command.type {
        case .listPluginResources:
            event = .pluginResourceList(PickyPluginResourceListEvent(
                commandId: command.id, ok: true, agentDir: "/Users/me/.pi/agent", live: true,
                resources: resources, folder: nil, errorMessage: nil
            ))
        case .setPluginResourceEnabled:
            let resourceID = command.resourceId ?? ""
            if let rejectToggle {
                event = .pluginResourceOperationCompleted(PickyPluginResourceOperationCompletedEvent(
                    requestId: command.id, resourceId: resourceID, ok: false,
                    errorCode: rejectToggle.code, errorMessage: rejectToggle.message
                ))
            } else {
                resources = resources.map { $0.id == resourceID ? $0.withEnabled(command.enabled ?? true) : $0 }
                event = .pluginResourceOperationCompleted(PickyPluginResourceOperationCompletedEvent(
                    requestId: command.id, resourceId: resourceID, ok: true, errorCode: nil, errorMessage: nil
                ))
            }
        default:
            return
        }
        let envelope = PickyEventEnvelope(id: UUID().uuidString, protocolVersion: pickyAgentProtocolVersion, timestamp: Date(), event: event)
        for continuation in continuations { continuation.yield(.protocolEvent(envelope)) }
    }
}
