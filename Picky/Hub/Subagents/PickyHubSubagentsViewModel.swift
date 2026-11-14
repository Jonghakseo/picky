//
//  PickyHubSubagentsViewModel.swift
//  Picky
//
//  State of the subagent feature on the Hub Plugins page: the switch and the
//  roles. The primary daemon keeps both and answers every command with the
//  whole state, which replaces what is shown here. A save the daemon refuses
//  leaves the roles as they were and keeps the refusal, by row, for the dialog
//  to show next to the field it is about; the editor keeps what was typed.
//

import Combine
import Foundation

@MainActor
final class PickyHubSubagentsViewModel: ObservableObject {
    /// The row key of the form that adds a role.
    static let newRoleKey = "+new"

    @Published private(set) var state: PickySubagentsState?
    @Published private(set) var isLoading = false
    /// The switch is waiting for the daemon.
    @Published private(set) var isTogglingEnabled = false
    @Published private(set) var toggleProblem: PickySubagentRoleProblem?
    /// Rows (by role name, or `newRoleKey`) with a command in flight.
    @Published private(set) var busyKeys: Set<String> = []
    /// The latest refusal or failure of a command made from a row, by row key.
    @Published private(set) var problems: [String: PickySubagentRoleProblem] = [:]

    /// Called after the switch changed, so the Plugins page offers to apply it to running sessions.
    var onPluginStateChanged: (() -> Void)?

    private let client: any PickyAgentClient

    /// `state` is for renders and previews that start from a loaded list; the app starts empty and loads.
    init(client: any PickyAgentClient, state: PickySubagentsState? = nil) {
        self.client = client
        self.state = state
    }

    var isEnabled: Bool { state?.enabled ?? true }

    func load() async {
        guard !isLoading else { return }
        isLoading = true
        defer { isLoading = false }
        if case .success(let loaded) = await PickySubagentsClient.load(client: client) { state = loaded }
    }

    func setEnabled(_ enabled: Bool) async {
        guard !isTogglingEnabled, state?.enabled != enabled else { return }
        isTogglingEnabled = true
        toggleProblem = nil
        defer { isTogglingEnabled = false }
        switch await PickySubagentsClient.setEnabled(enabled, client: client) {
        case .success(let updated):
            state = updated
            onPluginStateChanged?()
        case .failure(let failure):
            toggleProblem = .make(for: failure, action: .toggle)
        }
    }

    /// Saves a role. `key` is the row the editor belongs to: the role's name, or `newRoleKey` for a new one.
    @discardableResult
    func save(_ draft: PickySubagentRoleDraft, key: String) async -> Bool {
        await run(key: key, action: .save, draft: draft) { await PickySubagentsClient.save(draft, client: $0) }
    }

    /// The tier segment of a row: saves the role as it is, with only the tier changed.
    func changeTier(_ tier: PickyMainTaskTier, of role: PickySubagentRole) async {
        guard role.tier != tier else { return }
        await save(PickySubagentRoleDraft(role: role).with(tier: tier), key: role.name)
    }

    @discardableResult
    func delete(_ role: PickySubagentRole) async -> Bool {
        await run(key: role.name, action: .delete) { await PickySubagentsClient.delete(name: role.name, client: $0) }
    }

    /// Brings a deleted built-in role back as shipped, or drops the edits of one that is still listed.
    @discardableResult
    func restore(name: String) async -> Bool {
        await run(key: name, action: .restore) { await PickySubagentsClient.restore(name: name, client: $0) }
    }

    func clearProblem(key: String) {
        problems[key] = nil
    }

    private func run(
        key: String,
        action: PickySubagentRoleProblem.Action,
        draft: PickySubagentRoleDraft? = nil,
        command: (any PickyAgentClient) async -> Result<PickySubagentsState, PickySubagentsClient.Failure>
    ) async -> Bool {
        guard !busyKeys.contains(key) else { return false }
        busyKeys.insert(key)
        problems[key] = nil
        defer { busyKeys.remove(key) }
        switch await command(client) {
        case .success(let updated):
            state = updated
            return true
        case .failure(let failure):
            problems[key] = .make(for: failure, action: action, draft: draft)
            return false
        }
    }
}
