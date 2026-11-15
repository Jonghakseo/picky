//
//  PickyHubSubagentRolesDialog.swift
//  Picky
//
//  "서브에이전트 역할": the roles a Pickle hands work to, shown on the Hub's modal host from the installed row's "역할 설정".
//  Each row picks a reasoning level (a tier) and saves it at once; opening a row edits its instructions, and for a role the user
//  wrote its name and what it handles too. Deleting asks in the row's own place, because the modal host shows one dialog at a time and
//  closing this one to ask would lose what is typed. Mockup: build/render-gallery/subagent-internalize/src/SubagentMockup.swift.
//

import SwiftUI

struct PickyHubSubagentRolesDialog: View {
    @ObservedObject var viewModel: PickyHubSubagentsViewModel
    let onClose: () -> Void
    /// Opens Settings at the Task models, where each level's model is chosen. Absent where the Hub cannot navigate (renders, tests).
    var onOpenTaskModels: (() -> Void)?

    @State private var expandedName: String?
    @State private var isAdding = false
    private let startsConfirmingDelete: Bool
    private let addDraft: PickySubagentRoleDraft?

    /// A state the render gallery starts in. Production starts with every row closed.
    struct Seed {
        var expandedName: String?
        var isAdding = false
        /// What is already typed in the add form.
        var addDraft: PickySubagentRoleDraft?
        /// With `expandedName`: the open row already asks whether to delete.
        var isConfirmingDelete = false
    }

    init(viewModel: PickyHubSubagentsViewModel, seed: Seed = Seed(), onOpenTaskModels: (() -> Void)? = nil, onClose: @escaping () -> Void) {
        self.viewModel = viewModel
        self.onClose = onClose
        self.onOpenTaskModels = onOpenTaskModels
        _expandedName = State(initialValue: seed.expandedName)
        _isAdding = State(initialValue: seed.isAdding)
        startsConfirmingDelete = seed.isConfirmingDelete
        addDraft = seed.addDraft
    }

    private var roles: [PickySubagentRole] { viewModel.state?.roles ?? [] }
    private var deleted: [PickyDeletedSubagentRole] { viewModel.state?.deletedBuiltins ?? [] }

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            PickyHubModalHeader(meta: L10n.t("hub.subagents.dialog.meta"), title: L10n.t("hub.subagents.dialog.title"), onClose: onClose)
            roleList
            if !isAdding {
                PickyHubButton(title: L10n.t("hub.subagents.add.button"), role: .secondary, systemImage: "plus", titleIsLiteral: true) {
                    expandedName = nil
                    isAdding = true
                }
            }
            if !deleted.isEmpty { deletedSection }
            footer
        }
        .padding(PickyHubTheme.Spacing.cardInset)
    }

    private var roleList: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(roles.enumerated()), id: \.element.id) { index, role in
                if index > 0 { divider }
                PickySubagentRoleRow(
                    role: role,
                    viewModel: viewModel,
                    isExpanded: expandedName == role.name,
                    startsConfirmingDelete: startsConfirmingDelete,
                    onToggle: {
                        isAdding = false
                        expandedName = expandedName == role.name ? nil : role.name
                    },
                    onFinish: { expandedName = nil }
                )
            }
            if isAdding {
                if !roles.isEmpty { divider }
                PickySubagentRoleEditor(role: nil, viewModel: viewModel, initialDraft: addDraft) { isAdding = false }
            }
        }
        .pickyHubCard(radius: PickyHubTheme.Radius.cardCompact)
    }

    private var divider: some View {
        Rectangle().fill(PickyHubTheme.Colors.borderSoft).frame(height: 1)
    }

    // MARK: Deleted built-in roles

    private var deletedSection: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: PickyHubTheme.Spacing.related) {
                Text(L10n.t("hub.subagents.deleted.title"))
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
                Text(L10n.t("hub.plugins.count", Int64(deleted.count)))
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                    .monospacedDigit()
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, PickyHubTheme.Spacing.rowHorizontal)
            .padding(.vertical, PickyHubTheme.Spacing.rowVertical)
            .accessibilityElement(children: .combine)
            ForEach(deleted) { role in
                divider
                deletedRow(role)
            }
        }
        .pickyHubCard(radius: PickyHubTheme.Radius.cardCompact, fill: PickyHubTheme.Colors.canvas)
    }

    private func deletedRow(_ role: PickyDeletedSubagentRole) -> some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
            HStack(alignment: .center, spacing: PickyHubTheme.Spacing.field) {
                VStack(alignment: .leading, spacing: 3) { // design-token-exception: title-to-summary gap shared with the role rows above
                    Text(verbatim: role.name)
                        .pickyFont(size: PickyHubTheme.Typography.body, weight: .medium)
                        .foregroundColor(PickyHubTheme.Colors.textSecondary)
                    Text(verbatim: PickySubagentRolePresentation.deletedSummary(for: role))
                        .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                PickyHubButton(
                    title: L10n.t("hub.subagents.deleted.restore"), role: .secondary, systemImage: "arrow.uturn.backward",
                    isBusy: viewModel.busyKeys.contains(role.name), titleIsLiteral: true
                ) {
                    Task { await viewModel.restore(name: role.name) }
                }
            }
            if let problem = viewModel.problems[role.name] {
                PickyHubInlineStatus(tone: .error, message: problem.message)
            }
        }
        .padding(.horizontal, PickyHubTheme.Spacing.rowHorizontal)
        .padding(.vertical, PickyHubTheme.Spacing.rowVertical)
    }

    // MARK: Footer

    private var footer: some View {
        HStack(alignment: .firstTextBaseline, spacing: PickyHubTheme.Spacing.related) {
            Text(L10n.t("hub.subagents.footer.models"))
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            if let onOpenTaskModels {
                Button(action: onOpenTaskModels) {
                    Text(L10n.t("hub.subagents.footer.openModels"))
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                        .foregroundColor(PickyHubTheme.Colors.action)
                        .contentShape(Rectangle())
                }
                .buttonStyle(PickyHubPressStyle())
                .fixedSize()
            }
        }
    }
}

// MARK: - Row

/// One role: its name, what it is for, the tier segment, and (open) its editor.
private struct PickySubagentRoleRow: View {
    let role: PickySubagentRole
    @ObservedObject var viewModel: PickyHubSubagentsViewModel
    let isExpanded: Bool
    var startsConfirmingDelete = false
    let onToggle: () -> Void
    let onFinish: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .center, spacing: PickyHubTheme.Spacing.field) {
                Button(action: onToggle) {
                    HStack(alignment: .center, spacing: PickyHubTheme.Spacing.field) {
                        Image(systemName: isExpanded ? "chevron.down" : "chevron.right")
                            .pickyFont(size: 11, weight: .semibold)
                            .foregroundColor(PickyHubTheme.Colors.textTertiary)
                            .frame(width: 14) // design-token-exception: chevron column shared with the installed list's group header
                            .accessibilityHidden(true)
                        titleBlock
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(Text(verbatim: role.name))
                .accessibilityValue(Text(L10n.t(isExpanded ? "hub.plugins.installed.group.expanded" : "hub.plugins.installed.group.collapsed")))
                tierControl
            }
            .padding(.vertical, PickyHubTheme.Spacing.rowVertical)
            .padding(.horizontal, PickyHubTheme.Spacing.rowHorizontal)
            if let problem = viewModel.problems[role.name], !isExpanded {
                PickyHubInlineStatus(tone: .error, message: problem.message)
                    .padding(.horizontal, PickyHubTheme.Spacing.rowHorizontal)
                    .padding(.bottom, PickyHubTheme.Spacing.rowVertical)
            }
            if isExpanded {
                PickySubagentRoleEditor(role: role, viewModel: viewModel, startsConfirmingDelete: startsConfirmingDelete, onFinish: onFinish)
            }
        }
    }

    private var titleBlock: some View {
        VStack(alignment: .leading, spacing: 3) { // design-token-exception: title-to-summary gap shared with the installed list's rows
            HStack(alignment: .firstTextBaseline, spacing: PickyHubTheme.Spacing.related) {
                Text(verbatim: role.name)
                    .pickyFont(size: PickyHubTheme.Typography.body, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                if !role.builtin {
                    Text(L10n.t("hub.subagents.role.badge.custom"))
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                } else if role.modified {
                    Text(L10n.t("hub.subagents.role.badge.modified"))
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                        .foregroundColor(PickyHubTheme.Colors.action)
                }
            }
            Text(verbatim: PickySubagentRolePresentation.summary(for: role))
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var tierControl: some View {
        PickyHubVaultSegmentedControl(
            options: PickySubagentRolePresentation.tiers.map { .init(value: $0, title: PickySubagentRolePresentation.tierLabel($0)) },
            selection: Binding(
                get: { role.tier },
                set: { tier in Task { await viewModel.changeTier(tier, of: role) } }
            ),
            accessibilityLabel: L10n.t("hub.subagents.role.tier.label", role.name)
        )
        .disabled(viewModel.busyKeys.contains(role.name))
    }
}

// MARK: - Editor

/// The form under an open row, or the one that adds a role (`role == nil`). Typed text stays when a save is refused.
private struct PickySubagentRoleEditor: View {
    let role: PickySubagentRole?
    @ObservedObject var viewModel: PickyHubSubagentsViewModel
    let onFinish: () -> Void

    @State private var draft: PickySubagentRoleDraft
    @State private var isConfirmingDelete = false
    @Environment(\.pickyAppFontScale) private var fontScale

    init(
        role: PickySubagentRole?, viewModel: PickyHubSubagentsViewModel, initialDraft: PickySubagentRoleDraft? = nil,
        startsConfirmingDelete: Bool = false, onFinish: @escaping () -> Void
    ) {
        self.role = role
        self.viewModel = viewModel
        self.onFinish = onFinish
        _draft = State(initialValue: initialDraft ?? role.map { PickySubagentRoleDraft(role: $0) } ?? .blank)
        _isConfirmingDelete = State(initialValue: startsConfirmingDelete)
    }

    private var key: String { role?.name ?? PickyHubSubagentsViewModel.newRoleKey }
    private var isNew: Bool { role == nil }
    private var isBuiltin: Bool { role?.builtin == true }
    private var isBusy: Bool { viewModel.busyKeys.contains(key) }
    private var problem: PickySubagentRoleProblem? { viewModel.problems[key] }

    /// The draft as saved: an existing role keeps the tier its row shows, which the editor does not edit.
    private var draftToSave: PickySubagentRoleDraft {
        guard let role else { return draft }
        return draft.with(tier: role.tier)
    }

    private var hasChanges: Bool {
        guard let role else { return true }
        let saved = PickySubagentRoleDraft(role: role)
        return draft.name != saved.name || draft.description != saved.description || draft.prompt != saved.prompt
    }

    /// A built-in role has its name and description from Picky; its instructions are all there is to fill in.
    private var isComplete: Bool {
        isBuiltin ? !draft.prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty : draft.canAdd
    }

    private var canSubmit: Bool { isComplete && (isNew || hasChanges) }

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            if isNew {
                Text(L10n.t("hub.subagents.add.title"))
                    .pickyFont(size: PickyHubTheme.Typography.body, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
            }
            if isNew || !isBuiltin {
                field(L10n.t("hub.subagents.field.name"), hint: L10n.t("hub.subagents.field.name.hint"), at: .name) {
                    PickyHubVaultTextField(
                        text: $draft.name, placeholder: L10n.t("hub.subagents.field.name.placeholder"),
                        accessibilityLabel: L10n.t("hub.subagents.field.name"), monospaced: true, isInvalid: problem?.field == .name
                    )
                }
                field(L10n.t("hub.subagents.field.description"), hint: L10n.t("hub.subagents.field.description.hint"), at: .description) {
                    PickyHubVaultTextField(
                        text: $draft.description, placeholder: L10n.t("hub.subagents.field.description.placeholder"),
                        accessibilityLabel: L10n.t("hub.subagents.field.description"), isInvalid: problem?.field == .description
                    )
                }
            }
            if isNew {
                VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                    fieldLabel(L10n.t("hub.subagents.field.tier"))
                    PickyHubVaultSegmentedControl(
                        options: PickySubagentRolePresentation.tiers.map { .init(value: $0, title: PickySubagentRolePresentation.tierLabel($0)) },
                        selection: $draft.tier,
                        accessibilityLabel: L10n.t("hub.subagents.field.tier")
                    )
                }
            }
            field(L10n.t("hub.subagents.field.prompt"), hint: nil, at: .prompt) {
                PickyHubVaultLinesField(
                    text: $draft.prompt, placeholder: L10n.t("hub.subagents.field.prompt.placeholder"),
                    accessibilityLabel: L10n.t("hub.subagents.field.prompt"), isInvalid: problem?.field == .prompt,
                    minHeight: (isNew ? 96 : 160) * fontScale, maxHeight: 280 * fontScale, // design-token-exception: instructions run to dozens of lines; the box scrolls inside this bound
                    fillsSpareHeight: true
                )
            }
            if let problem, problem.field == .general {
                PickyHubInlineStatus(tone: .error, message: problem.message)
            }
            footer
        }
        .padding(isNew ? PickyHubTheme.Spacing.rowHorizontal : 0)
        .padding(.leading, isNew ? 0 : PickyHubTheme.Spacing.rowHorizontal + 14 + PickyHubTheme.Spacing.field) // design-token-exception: aligns with the row's title, past the 14pt chevron column
        .padding(.trailing, isNew ? 0 : PickyHubTheme.Spacing.rowHorizontal)
        .padding(.bottom, isNew ? 0 : PickyHubTheme.Spacing.field)
        .onChange(of: draft) { _, _ in viewModel.clearProblem(key: key) }
    }

    // MARK: Fields

    private func fieldLabel(_ title: String) -> some View {
        Text(verbatim: title)
            .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
            .foregroundColor(PickyHubTheme.Colors.textPrimary)
    }

    /// A label, the control, and under it the refusal that concerns this field, or else the hint.
    private func field<Content: View>(_ title: String, hint: String?, at target: PickySubagentRoleProblem.Field, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
            fieldLabel(title)
            content()
            if let problem, problem.field == target {
                Text(verbatim: problem.message)
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.danger)
                    .fixedSize(horizontal: false, vertical: true)
            } else if let hint {
                Text(verbatim: hint)
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    // MARK: Footer

    @ViewBuilder private var footer: some View {
        if isConfirmingDelete, let role {
            deleteConfirmation(role)
        } else {
            HStack(spacing: PickyHubTheme.Spacing.related) {
                if let role { rowActions(role) }
                Spacer(minLength: 0)
                PickyHubButton(title: "common.cancel", role: .secondary, isEnabled: !isBusy, action: onFinish)
                PickyHubButton(
                    title: L10n.t(isNew ? "hub.subagents.add.confirm" : "hub.subagents.edit.save"), role: .primary, isBusy: isBusy,
                    isEnabled: canSubmit, titleIsLiteral: true, action: submit
                )
            }
        }
    }

    /// A role the user wrote offers delete as a button; a built-in offers it beside "기본값으로 되돌리기", which shows once it was edited.
    @ViewBuilder private func rowActions(_ role: PickySubagentRole) -> some View {
        if role.builtin {
            if role.modified {
                textAction(L10n.t("hub.subagents.edit.restore"), color: PickyHubTheme.Colors.action) {
                    Task { if await viewModel.restore(name: role.name) { onFinish() } }
                }
            }
            textAction(L10n.t("hub.subagents.edit.delete"), color: PickyHubTheme.Colors.danger) { isConfirmingDelete = true }
        } else {
            PickyHubButton(title: L10n.t("hub.subagents.edit.delete"), role: .danger, isEnabled: !isBusy, titleIsLiteral: true) {
                isConfirmingDelete = true
            }
        }
    }

    private func textAction(_ title: String, color: Color, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(verbatim: title)
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                .foregroundColor(color)
                .contentShape(Rectangle())
        }
        .buttonStyle(PickyHubPressStyle())
        .disabled(isBusy)
    }

    /// Asked in the editor's own place, so the dialog stays open and what was typed stays where it is.
    private func deleteConfirmation(_ role: PickySubagentRole) -> some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
            Text(L10n.t("hub.subagents.delete.title", role.name))
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                .fixedSize(horizontal: false, vertical: true)
            Text(PickySubagentRolePresentation.deleteDetail(for: role))
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
            HStack(spacing: PickyHubTheme.Spacing.related) {
                Spacer(minLength: 0)
                PickyHubButton(title: "common.cancel", role: .secondary, isEnabled: !isBusy) { isConfirmingDelete = false }
                PickyHubButton(title: L10n.t("hub.subagents.delete.confirm"), role: .danger, isBusy: isBusy, titleIsLiteral: true) {
                    Task {
                        if await viewModel.delete(role) { onFinish() } else { isConfirmingDelete = false }
                    }
                }
            }
        }
    }

    private func submit() {
        guard canSubmit, !isBusy else { return }
        let toSave = draftToSave
        Task { if await viewModel.save(toSave, key: key) { onFinish() } }
    }
}
