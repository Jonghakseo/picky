//
//  PickySubagentRolePresentation.swift
//  Picky
//
//  What the roles dialog and the installed-list row say about subagent roles:
//  the draft a role is edited in, the sentence a refusal becomes and the field
//  it belongs to, and the built-in roles' own wording. The daemon keeps the
//  roles and their limits; the limits here only choose which field a
//  `too_long` refusal is about.
//

import Foundation

/// A role as it is edited, before it is saved.
struct PickySubagentRoleDraft: Equatable {
    var name: String
    /// The name the role had when the editor opened, set for a role the user wrote so a rename replaces it.
    var originalName: String?
    var description: String
    var tier: PickyMainTaskTier
    var prompt: String
    let isBuiltin: Bool

    /// A built-in role keeps its name, and the daemon takes its tier and prompt only.
    var sendsDescription: Bool { !isBuiltin }

    init(role: PickySubagentRole) {
        name = role.name
        originalName = role.builtin ? nil : role.name
        description = role.description
        tier = role.tier
        prompt = role.prompt
        isBuiltin = role.builtin
    }

    /// An empty form for a new role, at the middle tier.
    static var blank: PickySubagentRoleDraft {
        PickySubagentRoleDraft(name: "", description: "", tier: .balanced, prompt: "")
    }

    private init(name: String, description: String, tier: PickyMainTaskTier, prompt: String) {
        self.name = name
        originalName = nil
        self.description = description
        self.tier = tier
        self.prompt = prompt
        isBuiltin = false
    }

    /// Adding needs all three texts; the daemon checks the rest.
    var canAdd: Bool {
        ![name, description, prompt].contains { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    }

    /// The same role with a different tier, as saved today.
    func with(tier: PickyMainTaskTier) -> PickySubagentRoleDraft {
        var copy = self
        copy.tier = tier
        return copy
    }
}

/// Why a command on a role did not go through, and which field of the editor to show it next to.
struct PickySubagentRoleProblem: Equatable {
    enum Field: Equatable {
        case name, description, prompt
        /// Not about one field: shown under the row.
        case general
    }

    enum Action {
        case save, delete, restore, toggle
    }

    let field: Field
    let message: String

    /// Mirrors the daemon's limits (`agentd/src/domain/subagent-roles.ts`) to tell which text was too long.
    static let descriptionLimit = 300
    static let promptLimit = 60_000

    static func make(for failure: PickySubagentsClient.Failure, action: Action, draft: PickySubagentRoleDraft? = nil) -> PickySubagentRoleProblem {
        switch failure {
        case .timedOut:
            return PickySubagentRoleProblem(field: .general, message: L10n.t("hub.plugins.error.timeout"))
        case .disconnected:
            return PickySubagentRoleProblem(field: .general, message: L10n.t("hub.plugins.error.disconnected"))
        case .failed:
            return PickySubagentRoleProblem(field: .general, message: generic(for: action))
        case .refused(let code, _):
            switch code {
            case .invalidName: return PickySubagentRoleProblem(field: .name, message: L10n.t("hub.subagents.error.invalidName"))
            case .nameTaken: return PickySubagentRoleProblem(field: .name, message: L10n.t("hub.subagents.error.nameTaken"))
            case .builtinName: return PickySubagentRoleProblem(field: .name, message: L10n.t("hub.subagents.error.builtinName"))
            case .missingDescription: return PickySubagentRoleProblem(field: .description, message: L10n.t("hub.subagents.error.missingDescription"))
            case .missingPrompt: return PickySubagentRoleProblem(field: .prompt, message: L10n.t("hub.subagents.error.missingPrompt"))
            case .tooLong:
                if let draft, draft.sendsDescription, draft.description.count > descriptionLimit {
                    return PickySubagentRoleProblem(field: .description, message: L10n.t("hub.subagents.error.descriptionTooLong", decimal(descriptionLimit)))
                }
                return PickySubagentRoleProblem(field: .prompt, message: L10n.t("hub.subagents.error.promptTooLong", decimal(promptLimit)))
            case .notFound: return PickySubagentRoleProblem(field: .general, message: L10n.t("hub.subagents.error.notFound"))
            case .notBuiltin, .unknown, nil: return PickySubagentRoleProblem(field: .general, message: generic(for: action))
            }
        }
    }

    private static func generic(for action: Action) -> String {
        switch action {
        case .save: L10n.t("hub.subagents.error.save")
        case .delete: L10n.t("hub.subagents.error.delete")
        case .restore: L10n.t("hub.subagents.error.restore")
        case .toggle: L10n.t("hub.subagents.error.toggle")
        }
    }

    private static func decimal(_ number: Int) -> String {
        number.formatted(.number.locale(LocaleManager.nonisolatedEffectiveLocale))
    }
}

enum PickySubagentRolePresentation {
    /// The five built-in roles carry the app's own wording; any other built-in name falls back to the daemon's sentence.
    static func summary(for role: PickySubagentRole) -> String {
        guard role.builtin else { return role.description }
        return builtinSummary(name: role.name) ?? role.description
    }

    /// A deleted built-in says which skills need it; without any, what it is for.
    static func deletedSummary(for role: PickyDeletedSubagentRole) -> String {
        if !role.usedBySkills.isEmpty { return L10n.t("hub.subagents.role.usedBy", role.usedBySkills.joined(separator: ", ")) }
        return builtinSummary(name: role.name) ?? role.description
    }

    /// The tiers the user can pick, in the order Settings lists them.
    static let tiers: [PickyMainTaskTier] = [.fast, .balanced, .powerful]

    static func tierLabel(_ tier: PickyMainTaskTier) -> String {
        PickyMainTaskPresentation.tierLabelKey(tier).map { L10n.t($0) } ?? ""
    }

    /// The installed row's summary: "역할 6개 · 스킬 3개 포함 · 피클 전용".
    static func rowSummary(roleCount: Int, skillCount: Int = PickySkillInstaller.subagentSkills.count) -> String {
        [
            L10n.t("hub.subagents.row.roles", Int64(roleCount)),
            L10n.t("hub.subagents.row.skills", Int64(skillCount)),
            L10n.t("hub.subagents.row.picklesOnly"),
        ].joined(separator: " · ")
    }

    private static func builtinSummary(name: String) -> String? {
        switch name {
        case "worker": L10n.t("hub.subagents.role.worker.summary")
        case "reviewer": L10n.t("hub.subagents.role.reviewer.summary")
        case "verifier": L10n.t("hub.subagents.role.verifier.summary")
        case "challenger": L10n.t("hub.subagents.role.challenger.summary")
        case "searcher": L10n.t("hub.subagents.role.searcher.summary")
        default: nil
        }
    }

    /// What deleting asks first. A built-in names the skills that use it and says it can come back; a role the user wrote is gone for good.
    static func deleteDetail(for role: PickySubagentRole) -> String {
        guard role.builtin else { return L10n.t("hub.subagents.delete.detail.custom") }
        var lines: [String] = []
        if !role.usedBySkills.isEmpty {
            lines.append(L10n.t("hub.subagents.delete.detail.skills", role.usedBySkills.joined(separator: ", ")))
        }
        lines.append(L10n.t("hub.subagents.delete.detail.builtin"))
        return lines.joined(separator: " ")
    }
}
