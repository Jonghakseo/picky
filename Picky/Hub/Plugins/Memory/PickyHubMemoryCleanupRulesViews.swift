//
//  PickyHubMemoryCleanupRulesViews.swift
//  Picky
//
//  How the user corrects memory cleanup, on the Hub's Memory page: feedback on
//  a suggestion, kept as a cleanup rule every later cleanup reads, and locks
//  that keep cleanup from moving, rewriting, or deleting one memory. A rule is
//  judged by the cleanup model; a lock is kept by the daemon itself.
//  See docs/memory-dreaming.md.
//

import SwiftUI

extension PickyMemoryLockKind {
    var title: String {
        switch self {
        case .move: L10n.t("hub.memory.locks.move")
        case .edit: L10n.t("hub.memory.locks.edit")
        case .delete: L10n.t("hub.memory.locks.delete")
        }
    }

    var detail: String {
        switch self {
        case .move: L10n.t("hub.memory.locks.move.detail")
        case .edit: L10n.t("hub.memory.locks.edit.detail")
        case .delete: L10n.t("hub.memory.locks.delete.detail")
        }
    }
}

extension PickyMemoryLocks {
    /// "Don't move · Don't delete", for the list row. Nil when no lock is on.
    var summary: String? {
        isEmpty ? nil : kinds.map(\.title).joined(separator: " · ")
    }
}

/// A cleanup rule's text limit; the daemon refuses longer ones (`MAX_CLEANUP_RULE_CHARS`).
enum PickyMemoryDreamRuleDraft {
    static let maximumLength = 500

    static func trimmed(_ text: String) -> String { text.trimmingCharacters(in: .whitespacesAndNewlines) }
    static func isTooLong(_ text: String) -> Bool { trimmed(text).count > maximumLength }
    static func canSave(_ text: String) -> Bool { !trimmed(text).isEmpty && !isTooLong(text) }
}

// MARK: - Review dialog pieces

/// What a suggestion row can do while it is being reviewed.
struct PickyHubMemoryDreamChangeReview {
    enum Feedback {
        case none
        /// The field is open in the row.
        case editing(Binding<String>)
        /// Saved as a cleanup rule from this dialog.
        case saved(String)
    }

    let feedback: Feedback
    /// Its feedback or lock is being saved.
    let isBusy: Bool
    let onToggleSelected: () -> Void
    let onStartFeedback: () -> Void
    let onCancelFeedback: () -> Void
    let onSaveFeedback: () -> Void
    let onSetLock: (PickyMemoryLockKind, Bool) -> Void
}

/// One line under a suggestion that says what the user did about it, with the way back.
struct PickyHubMemoryDreamOutcomeLine: View {
    /// Nil when the row already shows the same sign, as a locked suggestion does in place of its checkbox.
    var icon: String?
    var tint: Color = PickyHubTheme.Colors.textSecondary
    let text: String
    var quote: String?
    let link: PickyL10nKey
    var isBusy = false
    let action: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space1 / 2) {
            HStack(alignment: .firstTextBaseline, spacing: DS.Spacing.space1) {
                if let icon {
                    Image(systemName: icon)
                        .pickyFont(size: PickyHubTheme.Typography.glyph, weight: .semibold)
                        .foregroundColor(tint)
                        .accessibilityHidden(true)
                }
                Text(verbatim: text)
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
                PickyHubTextLink(title: link, action: action)
                    .disabled(isBusy)
            }
            if let quote {
                Text(verbatim: "“\(quote)”")
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .fixedSize(horizontal: false, vertical: true)
                    .pickyHubSelectableText()
            }
        }
    }
}

/// The feedback field that opens inside a suggestion row.
struct PickyHubMemoryDreamFeedbackForm: View {
    @Binding var text: String
    let isSaving: Bool
    let onCancel: () -> Void
    let onSave: () -> Void
    @FocusState private var isFocused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
            Text("hub.memory.dreaming.review.feedback.prompt")
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
            PickyHubMemoryDreamRuleField(text: $text, placeholder: "hub.memory.dreaming.review.feedback.placeholder", isFocused: $isFocused)
            Text(PickyMemoryDreamRuleDraft.isTooLong(text) ? "hub.memory.dreaming.rules.tooLong" : "hub.memory.dreaming.review.feedback.note")
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                .foregroundColor(PickyMemoryDreamRuleDraft.isTooLong(text) ? PickyHubTheme.Colors.danger : PickyHubTheme.Colors.textTertiary)
                .fixedSize(horizontal: false, vertical: true)
            HStack(spacing: PickyHubTheme.Spacing.related) {
                Spacer(minLength: 0)
                PickyHubButton(title: "common.cancel", role: .secondary, isEnabled: !isSaving, action: onCancel).fixedSize()
                PickyHubButton(
                    title: "hub.memory.dreaming.review.feedback.save",
                    role: .primary,
                    isBusy: isSaving,
                    isEnabled: PickyMemoryDreamRuleDraft.canSave(text) && !isSaving,
                    action: onSave
                )
                .fixedSize()
            }
        }
        .padding(PickyHubTheme.Spacing.rowHorizontal)
        .pickyHubCard(radius: PickyHubTheme.Radius.cardCompact, fill: PickyHubTheme.Colors.modal)
        .onAppear { isFocused = true }
    }
}

/// A rule's text field: grows with its text, up to a few lines.
struct PickyHubMemoryDreamRuleField: View {
    @Binding var text: String
    let placeholder: PickyL10nKey
    var isFocused: FocusState<Bool>.Binding

    var body: some View {
        TextField(L10n.t(placeholder.key), text: $text, axis: .vertical)
            .textFieldStyle(.plain)
            .lineLimit(1...6)
            .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
            .foregroundColor(PickyHubTheme.Colors.textPrimary)
            .focused(isFocused)
            .pickyHubInputChrome(isFocused: isFocused.wrappedValue, isInvalid: PickyMemoryDreamRuleDraft.isTooLong(text), isMultiline: true)
            .accessibilityLabel(Text(l10n: placeholder))
    }
}

// MARK: - Rules dialog

/// Every cleanup rule: read, add, correct, remove. Rules come from feedback on suggestions or are written here.
struct PickyHubMemoryDreamingRulesDialog: View {
    @ObservedObject var model: PickyHubMemoryDreamingViewModel
    let onClose: () -> Void
    @State private var newRule = ""
    @State private var editingID: String?
    @State private var editingText = ""
    @State private var confirmingRemovalID: String?
    @State private var isWorking = false
    @FocusState private var newRuleFocused: Bool
    @FocusState private var editFocused: Bool

    private var rules: [PickyMemoryDreamRule] { model.state?.rules ?? [] }

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            PickyHubModalHeader(meta: L10n.t("hub.memory.dreaming.rules.meta"), title: L10n.t("hub.memory.dreaming.rules.title"), onClose: onClose)
            HStack(alignment: .top, spacing: PickyHubTheme.Spacing.related) {
                PickyHubMemoryDreamRuleField(text: $newRule, placeholder: "hub.memory.dreaming.rules.placeholder", isFocused: $newRuleFocused)
                PickyHubButton(title: "hub.memory.dreaming.rules.add", role: .secondary, isBusy: isWorking && editingID == nil, isEnabled: PickyMemoryDreamRuleDraft.canSave(newRule) && !isWorking) {
                    Task { await add() }
                }
                .fixedSize()
            }
            if PickyMemoryDreamRuleDraft.isTooLong(newRule) {
                Text("hub.memory.dreaming.rules.tooLong")
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.danger)
            }
            if rules.isEmpty {
                Text("hub.memory.dreaming.rules.empty")
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(PickyHubTheme.Spacing.rowHorizontal)
                    .pickyHubCard(fill: PickyHubTheme.Colors.canvas)
            } else {
                ScrollView {
                    VStack(spacing: 0) {
                        ForEach(Array(rules.enumerated()), id: \.element.id) { index, rule in
                            if index > 0 { Rectangle().fill(PickyHubTheme.Colors.borderSoft).frame(height: 1) }
                            ruleRow(rule)
                        }
                    }
                }
                .frame(maxHeight: 360) // design-token-exception: list viewport of a 560pt dialog, as the memory detail's 320pt body
                .fixedSize(horizontal: false, vertical: true)
                .pickyHubCard(fill: PickyHubTheme.Colors.canvas)
                .clipShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.card, style: .continuous))
            }
            Text("hub.memory.dreaming.rules.note")
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .fixedSize(horizontal: false, vertical: true)
            if let feedback = model.feedback, feedback.isError {
                PickyHubInlineStatus(tone: .error, message: feedback.message)
            }
            HStack {
                Spacer(minLength: 0)
                PickyHubButton(title: "common.close", role: .primary, action: onClose).fixedSize()
            }
        }
        .padding(PickyHubTheme.Spacing.cardInset)
    }

    @ViewBuilder private func ruleRow(_ rule: PickyMemoryDreamRule) -> some View {
        if editingID == rule.id {
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                PickyHubMemoryDreamRuleField(text: $editingText, placeholder: "hub.memory.dreaming.rules.placeholder", isFocused: $editFocused)
                if PickyMemoryDreamRuleDraft.isTooLong(editingText) {
                    Text("hub.memory.dreaming.rules.tooLong")
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.danger)
                }
                HStack(spacing: PickyHubTheme.Spacing.related) {
                    Spacer(minLength: 0)
                    PickyHubButton(title: "common.cancel", role: .secondary, isEnabled: !isWorking) { editingID = nil }.fixedSize()
                    PickyHubButton(title: "hub.memory.dreaming.rules.save", role: .primary, isBusy: isWorking, isEnabled: PickyMemoryDreamRuleDraft.canSave(editingText) && !isWorking) {
                        Task { await saveEdit(of: rule) }
                    }
                    .fixedSize()
                }
            }
            .padding(.horizontal, PickyHubTheme.Spacing.rowHorizontal)
            .padding(.vertical, PickyHubTheme.Spacing.rowVertical)
            .onAppear { editFocused = true }
        } else {
            HStack(alignment: .top, spacing: PickyHubTheme.Spacing.related) {
                VStack(alignment: .leading, spacing: DS.Spacing.space1) {
                    Text(verbatim: rule.text)
                        .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textPrimary)
                        .fixedSize(horizontal: false, vertical: true)
                        .pickyHubSelectableText()
                    Text(verbatim: Self.meta(for: rule))
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: PickyHubTheme.Spacing.related)
                if confirmingRemovalID == rule.id {
                    PickyHubTextLink(title: "common.cancel", color: PickyHubTheme.Colors.textSecondary) { confirmingRemovalID = nil }
                    PickyHubTextLink(title: "hub.memory.dreaming.rules.remove.confirm", color: PickyHubTheme.Colors.danger) {
                        Task { await remove(rule) }
                    }
                } else {
                    PickyHubTextLink(title: "hub.memory.dreaming.rules.edit", color: PickyHubTheme.Colors.textSecondary) {
                        editingText = rule.text
                        editingID = rule.id
                        confirmingRemovalID = nil
                    }
                    PickyHubTextLink(title: "hub.memory.dreaming.rules.remove", color: PickyHubTheme.Colors.danger) { confirmingRemovalID = rule.id }
                }
            }
            .padding(.horizontal, PickyHubTheme.Spacing.rowHorizontal)
            .padding(.vertical, PickyHubTheme.Spacing.rowVertical)
            .disabled(isWorking)
        }
    }

    /// "Nov 30, 3:47 AM · Written on “…”", or "… · Written here" for a rule that did not come from a suggestion.
    static func meta(for rule: PickyMemoryDreamRule) -> String {
        let date = PickyMemoryDreamingStatus.displayDate(rule.createdAt)
        guard let origin = rule.origin, !origin.isEmpty else { return L10n.t("hub.memory.dreaming.rules.meta.written", date) }
        return L10n.t("hub.memory.dreaming.rules.meta.fromSuggestion", date, origin)
    }

    private func add() async {
        isWorking = true
        defer { isWorking = false }
        if await model.addRule(PickyMemoryDreamRuleDraft.trimmed(newRule)) != nil { newRule = "" }
    }

    private func saveEdit(of rule: PickyMemoryDreamRule) async {
        isWorking = true
        defer { isWorking = false }
        if await model.updateRule(rule, text: PickyMemoryDreamRuleDraft.trimmed(editingText)) { editingID = nil }
    }

    private func remove(_ rule: PickyMemoryDreamRule) async {
        isWorking = true
        defer { isWorking = false }
        await model.removeRule(rule)
        confirmingRemovalID = nil
    }
}

// MARK: - Locks on a memory

/// The three cleanup locks of one memory, in its detail dialog.
struct PickyHubMemoryLocksSection: View {
    let locks: PickyMemoryLocks
    let isSaving: Bool
    let onChange: (PickyMemoryLockKind, Bool) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
            Text("hub.memory.locks.title")
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .accessibilityAddTraits(.isHeader)
            VStack(spacing: 0) {
                ForEach(Array(PickyMemoryLockKind.allCases.enumerated()), id: \.element.id) { index, kind in
                    if index > 0 { PickyHubSettingsRowDivider() }
                    HStack(alignment: .center, spacing: PickyHubTheme.Spacing.related) {
                        VStack(alignment: .leading, spacing: DS.Spacing.space1 / 2) {
                            Text(verbatim: kind.title)
                                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                            Text(verbatim: kind.detail)
                                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        Spacer(minLength: PickyHubTheme.Spacing.related)
                        Toggle(kind.title, isOn: Binding(get: { locks[kind] }, set: { onChange(kind, $0) }))
                            .labelsHidden()
                            .toggleStyle(.pickySwitch(.hub))
                            .disabled(isSaving)
                            .accessibilityHint(Text(verbatim: kind.detail))
                    }
                    .padding(.horizontal, PickyHubTheme.Spacing.rowHorizontal)
                    .padding(.vertical, PickyHubTheme.Spacing.rowVertical)
                }
            }
            .pickyHubCard(radius: PickyHubTheme.Radius.control)
            Text("hub.memory.locks.note")
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}
