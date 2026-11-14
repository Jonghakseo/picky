//
//  PickyHubSubagentsTests.swift
//  PickyTests
//
//  The subagent roles of Hub > Plugins: what a tier change, a refused save, a delete, a restore, and the
//  switch send to agentd and what the view model shows afterwards. The daemon owns the roles; the fake
//  answers like it, with the whole state after every command.
//

import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyHubSubagentsTests {
    @Test func loadShowsTheDaemonsState() async {
        let client = SubagentsFakeClient()
        let model = PickyHubSubagentsViewModel(client: client)

        await model.load()

        #expect(client.sent.map(\.type) == [.getSubagents])
        #expect(model.state?.roles.map(\.name) == ["reviewer", "doc-writer"])
        #expect(model.isEnabled)
    }

    @Test func tierSegmentSavesABuiltInRoleWithItsCurrentPrompt() async {
        let client = SubagentsFakeClient()
        let model = PickyHubSubagentsViewModel(client: client)
        await model.load()

        await model.changeTier(.fast, of: model.state!.roles[0])

        let save = client.sent.last
        #expect(save?.type == .saveSubagentRole)
        #expect(save?.name == "reviewer")
        #expect(save?.tier == .fast)
        #expect(save?.prompt == "Review the change.")
        // A built-in keeps its name and its own description, so neither goes over the wire.
        #expect(save?.description == nil)
        #expect(save?.originalName == nil)
        let reviewer = model.state?.roles.first { $0.name == "reviewer" }
        #expect(reviewer?.tier == .fast)
        #expect(reviewer?.modified == true)
    }

    @Test func tierSegmentOfARoleTheUserWroteCarriesItsDescriptionToo() async {
        let client = SubagentsFakeClient()
        let model = PickyHubSubagentsViewModel(client: client)
        await model.load()

        await model.changeTier(.balanced, of: model.state!.roles[1])

        let save = client.sent.last
        #expect(save?.name == "doc-writer")
        #expect(save?.originalName == "doc-writer")
        #expect(save?.description == "Writes the docs.")
        #expect(save?.prompt == "Write the docs.")
        #expect(model.state?.roles.first { $0.name == "doc-writer" }?.tier == .balanced)
    }

    @Test(arguments: [
        ("invalid_name", PickySubagentRoleProblem.Field.name),
        ("name_taken", .name),
        ("builtin_name", .name),
        ("missing_description", .description),
        ("missing_prompt", .prompt),
        ("not_found", .general),
        ("a_code_from_a_newer_daemon", .general),
    ])
    func refusedSaveIsShownNextToTheFieldItConcerns(code: String, field: PickySubagentRoleProblem.Field) async {
        let client = SubagentsFakeClient()
        client.refuseSave = code
        let model = PickyHubSubagentsViewModel(client: client)
        await model.load()
        let before = model.state

        let saved = await model.save(Self.newRoleDraft(), key: PickyHubSubagentsViewModel.newRoleKey)

        #expect(saved == false)
        let problem = model.problems[PickyHubSubagentsViewModel.newRoleKey]
        #expect(problem?.field == field)
        #expect(problem?.message.isEmpty == false)
        // The roles are as they were; the editor still holds what was typed.
        #expect(model.state == before)
        #expect(model.busyKeys.isEmpty)
    }

    @Test func tooLongRefusalPointsAtTheTextThatIsTooLong() async {
        let client = SubagentsFakeClient()
        client.refuseSave = "too_long"
        let model = PickyHubSubagentsViewModel(client: client)
        await model.load()
        var draft = Self.newRoleDraft()

        draft.description = String(repeating: "a", count: PickySubagentRoleProblem.descriptionLimit + 1)
        await model.save(draft, key: PickyHubSubagentsViewModel.newRoleKey)
        #expect(model.problems[PickyHubSubagentsViewModel.newRoleKey]?.field == .description)

        draft.description = "Short."
        await model.save(draft, key: PickyHubSubagentsViewModel.newRoleKey)
        #expect(model.problems[PickyHubSubagentsViewModel.newRoleKey]?.field == .prompt)
    }

    @Test func aSuccessfulSaveClearsTheEarlierRefusal() async {
        let client = SubagentsFakeClient()
        client.refuseSave = "name_taken"
        let model = PickyHubSubagentsViewModel(client: client)
        await model.load()
        await model.save(Self.newRoleDraft(), key: PickyHubSubagentsViewModel.newRoleKey)
        #expect(model.problems[PickyHubSubagentsViewModel.newRoleKey] != nil)

        client.refuseSave = nil
        let saved = await model.save(Self.newRoleDraft(), key: PickyHubSubagentsViewModel.newRoleKey)

        #expect(saved)
        #expect(model.problems[PickyHubSubagentsViewModel.newRoleKey] == nil)
        #expect(model.state?.roles.map(\.name) == ["reviewer", "doc-writer", "security-auditor"])
    }

    @Test func deletingABuiltInRoleMovesItBelowTheListAndRestoreBringsItBack() async {
        let client = SubagentsFakeClient()
        let model = PickyHubSubagentsViewModel(client: client)
        await model.load()

        let deleted = await model.delete(model.state!.roles[0])

        #expect(deleted)
        #expect(client.sent.last?.type == .deleteSubagentRole)
        #expect(client.sent.last?.name == "reviewer")
        #expect(model.state?.roles.map(\.name) == ["doc-writer"])
        #expect(model.state?.deletedBuiltins.map(\.name) == ["reviewer"])
        #expect(model.state?.deletedBuiltins.first?.usedBySkills == ["self-healing", "stress-interview"])

        let restored = await model.restore(name: "reviewer")

        #expect(restored)
        #expect(client.sent.last?.type == .restoreSubagentRole)
        #expect(model.state?.roles.map(\.name).contains("reviewer") == true)
        #expect(model.state?.deletedBuiltins.isEmpty == true)
    }

    @Test func deletingARoleTheUserWroteRemovesItForGood() async {
        let client = SubagentsFakeClient()
        let model = PickyHubSubagentsViewModel(client: client)
        await model.load()

        await model.delete(model.state!.roles[1])

        #expect(model.state?.roles.map(\.name) == ["reviewer"])
        #expect(model.state?.deletedBuiltins.isEmpty == true)
    }

    // MARK: - The switch

    @Test func turningSubagentsOffAsksForTheUsualApplyChangesBanner() async throws {
        let client = SubagentsFakeClient()
        let reload = PickyPluginReloadController(client: client)
        let catalog = PickyHubPluginCatalogViewModel(
            curated: PickyCuratedPluginsViewModel(plugins: [], statusForSource: { _ in .notInstalled }),
            pluginReloadController: reload,
            subagents: PickyHubSubagentsViewModel(client: client)
        )
        let subagents = try #require(catalog.subagents)
        await subagents.load()
        #expect(!reload.hasPendingChanges)

        await subagents.setEnabled(false)

        #expect(client.sent.last?.type == .setSubagentsEnabled)
        #expect(client.sent.last?.enabled == false)
        #expect(subagents.isEnabled == false)
        #expect(reload.hasPendingChanges)
    }

    @Test func aRefusedSwitchChangesNothingAndAsksForNoReload() async {
        let client = SubagentsFakeClient()
        client.refuseToggle = true
        let reload = PickyPluginReloadController(client: client)
        let model = PickyHubSubagentsViewModel(client: client)
        model.onPluginStateChanged = { reload.notePluginsChanged() }
        await model.load()

        await model.setEnabled(false)

        #expect(model.isEnabled)
        #expect(model.toggleProblem != nil)
        #expect(!reload.hasPendingChanges)
    }

    // MARK: - Fixtures

    private static func newRoleDraft() -> PickySubagentRoleDraft {
        var draft = PickySubagentRoleDraft.blank
        draft.name = "security-auditor"
        draft.description = "Audits a change for security problems."
        draft.prompt = "Read the diff and list the risks."
        return draft
    }
}

/// Answers subagent commands the way agentd does: the whole state after each one, on every open event stream.
@MainActor
private final class SubagentsFakeClient: PickyAgentClient {
    private(set) var sent: [PickyCommandEnvelope] = []
    var refuseSave: String?
    var refuseToggle = false
    private var enabled = true
    private var roles: [PickySubagentRole] = [
        PickySubagentRole(
            name: "reviewer", description: "Reviews code.", tier: .powerful, prompt: "Review the change.",
            builtin: true, modified: false, usedBySkills: ["self-healing", "stress-interview"]
        ),
        PickySubagentRole(
            name: "doc-writer", description: "Writes the docs.", tier: .fast, prompt: "Write the docs.",
            builtin: false, modified: false, usedBySkills: []
        ),
    ]
    private var deleted: [PickyDeletedSubagentRole] = []
    private var continuations: [AsyncStream<PickyClientEvent>.Continuation] = []

    var events: AsyncStream<PickyClientEvent> {
        AsyncStream { continuations.append($0) }
    }

    func connect() async {}
    func submit(_ submission: PickyAgentSubmission) async throws -> PickyAgentSubmissionReceipt {
        throw PickyAgentClientError.disconnected
    }
    func disconnect() {}

    private var state: PickySubagentsState {
        PickySubagentsState(enabled: enabled, roles: roles, deletedBuiltins: deleted)
    }

    func send(_ command: PickyCommandEnvelope) async throws {
        sent.append(command)
        var errorCode: String?
        switch command.type {
        case .setSubagentsEnabled:
            if refuseToggle { errorCode = "unknown" } else { enabled = command.enabled ?? enabled }
        case .saveSubagentRole:
            if let refuseSave { errorCode = refuseSave } else { save(command) }
        case .deleteSubagentRole:
            if let index = roles.firstIndex(where: { $0.name == command.name }) {
                let role = roles.remove(at: index)
                if role.builtin {
                    deleted.append(PickyDeletedSubagentRole(name: role.name, description: role.description, usedBySkills: role.usedBySkills))
                }
            }
        case .restoreSubagentRole:
            if let index = deleted.firstIndex(where: { $0.name == command.name }) {
                let role = deleted.remove(at: index)
                roles.insert(
                    PickySubagentRole(name: role.name, description: role.description, tier: .powerful, prompt: "Review the change.", builtin: true, modified: false, usedBySkills: role.usedBySkills),
                    at: 0
                )
            }
        default:
            break
        }
        let result = PickySubagentsResultEvent(
            commandId: command.id, ok: errorCode == nil,
            errorCode: errorCode.map { PickySubagentRoleErrorCode(rawValue: $0) ?? .unknown },
            errorMessage: errorCode == nil ? nil : "refused",
            state: errorCode == nil ? state : nil
        )
        let envelope = PickyEventEnvelope(id: UUID().uuidString, protocolVersion: pickyAgentProtocolVersion, timestamp: Date(), event: .subagentsResult(result))
        for continuation in continuations { continuation.yield(.protocolEvent(envelope)) }
    }

    private func save(_ command: PickyCommandEnvelope) {
        let name = command.name ?? ""
        let tier = command.tier ?? .balanced
        let prompt = command.prompt ?? ""
        if let index = roles.firstIndex(where: { $0.name == (command.originalName ?? name) }) {
            let role = roles[index]
            roles[index] = PickySubagentRole(
                name: name, description: role.builtin ? role.description : (command.description ?? role.description), tier: tier, prompt: prompt,
                builtin: role.builtin, modified: role.builtin && (tier != role.tier || role.modified), usedBySkills: role.usedBySkills
            )
        } else {
            roles.append(PickySubagentRole(name: name, description: command.description ?? "", tier: tier, prompt: prompt, builtin: false, modified: false, usedBySkills: []))
        }
    }
}
