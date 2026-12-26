//
//  PickyHubMemoryDreamingViews.swift
//  Picky
//
//  Memory page: the cleanup card (toggle, status, schedule, and rules) and the
//  dialog that reviews a cleanup proposal. State lives in PickyHubMemoryDreamingViewModel.
//

import SwiftUI

struct PickyHubMemoryDreamingCard: View {
    @ObservedObject var model: PickyHubMemoryDreamingViewModel
    let onReview: (PickyMemoryDreamProposal) -> Void
    /// Opens the list of what the latest applied batch changed.
    let onShowApplied: (PickyMemoryDreamUndo) -> Void
    /// Memories with a cleanup lock on, counted from the list below the card.
    var lockedMemoryCount = 0
    let onShowRules: () -> Void
    let onShowHistory: () -> Void
    @State private var showsInfo = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: DS.Spacing.space1) {
                Text(l10n: "hub.memory.dreaming.title")
                    .pickyFont(size: PickyHubTheme.Typography.body, weight: .medium)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)
                // How cleanup works and what it sends stays one click away, so the card shows only what changes.
                PickyHubInboxQuietIconButton(title: L10n.t("hub.memory.dreaming.info"), systemImage: "info.circle") { showsInfo.toggle() }
                    .pickyInstantPopover(isPresented: $showsInfo, arrowEdge: .bottom) { PickyHubMemoryDreamingInfo() }
                Spacer(minLength: PickyHubTheme.Spacing.related)
                Toggle(L10n.t("hub.memory.dreaming.title"), isOn: Binding(
                    get: { model.state?.enabled ?? false },
                    set: { enabled in Task { await model.setEnabled(enabled) } }
                ))
                .labelsHidden()
                .toggleStyle(.pickySwitch(.hub))
                .disabled(model.state == nil || model.isSending)
            }
            .padding(.horizontal, PickyHubTheme.Spacing.rowHorizontal)
            .padding(.vertical, PickyHubTheme.Spacing.rowVertical)
            .overlay(alignment: .bottom) {
                if model.state != nil { PickyHubSettingsRowDivider() }
            }
            if let state = model.state, state.enabled || state.proposal != nil || state.undo != nil {
                statusRow(state)
            }
            if let state = model.state, let line = PickyMemoryDreamingScheduleLine.of(state) {
                scheduleRow(line, hasHistory: !(state.runs ?? []).isEmpty)
            }
            if let state = model.state {
                rulesRow(state)
            }
            if let feedback = model.feedback {
                PickyHubInlineStatus(tone: feedback.isError ? .error : .success, message: feedback.message)
                    .padding(.horizontal, PickyHubTheme.Spacing.rowHorizontal)
                    .padding(.bottom, PickyHubTheme.Spacing.rowVertical)
            }
        }
        .pickyHubCard(radius: PickyHubTheme.Radius.card)
    }

    @ViewBuilder private func statusRow(_ state: PickyMemoryDreamingState) -> some View {
        switch PickyMemoryDreamingStatus.of(state) {
        case .neverRun:
            row(icon: "clock", tint: PickyHubTheme.Colors.textTertiary, title: L10n.t("hub.memory.dreaming.status.neverRun"), detail: pendingText(state)) { runButton(state) }
        case .running(let conversations, let suggestions):
            HStack(spacing: PickyHubTheme.Spacing.related) {
                ProgressView().controlSize(.small)
                VStack(alignment: .leading, spacing: DS.Spacing.space1) {
                    Text(verbatim: conversations > 0 ? L10n.t("hub.memory.dreaming.status.runningCount", conversations) : L10n.t("hub.memory.dreaming.status.running"))
                        .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                        .foregroundColor(PickyHubTheme.Colors.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                    if suggestions > 0, let proposal = state.proposal {
                        HStack(alignment: .firstTextBaseline, spacing: PickyHubTheme.Spacing.related) {
                            Text(verbatim: L10n.t("hub.memory.dreaming.status.running.suggestions", suggestions))
                                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                                .fixedSize(horizontal: false, vertical: true)
                            PickyHubTextLink(title: "hub.memory.dreaming.review") { onReview(proposal) }
                        }
                    }
                }
                Spacer(minLength: PickyHubTheme.Spacing.related)
                PickyHubButton(title: "hub.memory.dreaming.stop", role: .secondary) { Task { await model.cancel() } }
                    .fixedSize()
            }
            .padding(.horizontal, PickyHubTheme.Spacing.rowHorizontal)
            .padding(.vertical, PickyHubTheme.Spacing.rowVertical)
            .overlay(alignment: .bottom) { PickyHubSettingsRowDivider() }
        case .pending(let count, let summary):
            row(icon: "sparkles", tint: PickyHubTheme.Colors.action, title: L10n.t("hub.memory.dreaming.status.pending", count), detail: summary, emphasized: true) {
                PickyHubButton(title: "hub.memory.dreaming.review", role: .primary) {
                    if let proposal = state.proposal { onReview(proposal) }
                }
                .fixedSize()
            }
        case .undoable(let text):
            row(icon: "checkmark.circle.fill", tint: PickyHubTheme.Colors.success, title: text, links: undoLinks(state)) { runButton(state) }
        case .undone(let text):
            row(icon: "clock", tint: PickyHubTheme.Colors.textTertiary, title: text) { runButton(state) }
        case .lastRun(let text):
            row(icon: "clock", tint: PickyHubTheme.Colors.textTertiary, title: text, detail: appliedEarlier(state) ?? pendingText(state), links: undoLinks(state)) { runButton(state) }
        case .failed(let text):
            row(icon: "exclamationmark.triangle.fill", tint: PickyHubTheme.Colors.danger, title: text, detail: appliedEarlier(state), isError: true, links: undoLinks(state)) {
                PickyHubButton(title: "hub.memory.dreaming.retry", role: .secondary, isBusy: model.isSending) { Task { await model.runNow() } }
                    .fixedSize()
            }
        }
    }

    /// When the next cleanup runs and what it waits for, with the way to the earlier ones.
    private func scheduleRow(_ line: PickyMemoryDreamingScheduleLine, hasHistory: Bool) -> some View {
        row(icon: "calendar.badge.clock", tint: PickyHubTheme.Colors.textTertiary, title: line.title, detail: line.detail) {
            if hasHistory {
                PickyHubButton(title: "hub.memory.dreaming.history.view", role: .secondary, action: onShowHistory)
                    .fixedSize()
            }
        }
    }

    /// The user's cleanup rules and locks: how many there are, and what the locks kept out of the last cleanup.
    private func rulesRow(_ state: PickyMemoryDreamingState) -> some View {
        let ruleCount = state.rules?.count ?? 0
        let lockedOut = state.lastRun?.lockedOutCount ?? 0
        let facts = [
            lockedMemoryCount > 0 ? L10n.t("hub.memory.dreaming.rules.lockedMemories", lockedMemoryCount) : nil,
            lockedOut > 0 ? L10n.t("hub.memory.dreaming.rules.lockedOut", lockedOut) : nil,
        ].compactMap { $0 }
        let detail = facts.isEmpty ? (ruleCount == 0 ? L10n.t("hub.memory.dreaming.rules.hint") : nil) : facts.joined(separator: " · ")
        return row(
            icon: "list.bullet.clipboard",
            tint: PickyHubTheme.Colors.textTertiary,
            title: ruleCount > 0 ? L10n.t("hub.memory.dreaming.rules.count", ruleCount) : L10n.t("hub.memory.dreaming.rules.title"),
            detail: detail,
            showsDivider: false
        ) {
            PickyHubButton(title: ruleCount > 0 ? "hub.memory.dreaming.rules.view" : "hub.memory.dreaming.rules.write", role: .secondary, action: onShowRules)
                .fixedSize()
        }
    }

    /// "What changed" and "Undo" for the latest applied batch, wherever the status line mentions it.
    private func undoLinks(_ state: PickyMemoryDreamingState) -> [(PickyL10nKey, () -> Void)] {
        guard let undo = state.undo else { return [] }
        var links: [(PickyL10nKey, () -> Void)] = []
        if !(undo.changes ?? []).isEmpty { links.append(("hub.memory.dreaming.showApplied", { onShowApplied(undo) })) }
        links.append(("hub.memory.dreaming.undo", { Task { await model.undo() } }))
        return links
    }

    /// Conversations (compactions and archived Pickles) the next idle cleanup will read, when there are any.
    private func pendingText(_ state: PickyMemoryDreamingState) -> String? {
        guard let count = state.pendingCompactions, count > 0 else { return nil }
        return L10n.t("hub.memory.dreaming.status.pending.conversations", count)
    }

    /// When a later run is shown, the batch that can still be undone is named below it.
    private func appliedEarlier(_ state: PickyMemoryDreamingState) -> String? {
        guard let undo = state.undo else { return nil }
        let key = undo.source == "auto" ? "hub.memory.dreaming.status.autoApplied" : "hub.memory.dreaming.status.applied"
        return L10n.t("hub.memory.dreaming.status.earlier", L10n.t(key, undo.changeCount, PickyMemoryDreamingStatus.displayDate(undo.appliedAt)))
    }

    private func runButton(_ state: PickyMemoryDreamingState) -> some View {
        PickyHubButton(title: "hub.memory.dreaming.runNow", role: .secondary, isBusy: model.isSending) { Task { await model.runNow() } }
            .fixedSize()
    }

    private func linkViews(_ links: [(PickyL10nKey, () -> Void)]) -> some View {
        ForEach(Array(links.enumerated()), id: \.offset) { _, link in
            PickyHubTextLink(title: link.0, action: link.1)
        }
    }

    private func row<Trailing: View>(
        icon: String,
        tint: Color,
        title: String,
        detail: String? = nil,
        emphasized: Bool = false,
        isError: Bool = false,
        links: [(PickyL10nKey, () -> Void)] = [],
        showsDivider: Bool = true,
        @ViewBuilder trailing: () -> Trailing
    ) -> some View {
        HStack(alignment: .center, spacing: PickyHubTheme.Spacing.related) {
            Image(systemName: icon)
                .pickyFont(size: 13, weight: .semibold)
                .foregroundColor(tint)
                .accessibilityHidden(true)
            // Links act on the applied batch, so they follow the line that names it: the detail when there is one.
            VStack(alignment: .leading, spacing: DS.Spacing.space1) {
                HStack(alignment: .firstTextBaseline, spacing: PickyHubTheme.Spacing.related) {
                    Text(verbatim: title)
                        .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: emphasized ? .semibold : .medium)
                        .foregroundColor(isError ? PickyHubTheme.Colors.danger : (emphasized ? PickyHubTheme.Colors.textPrimary : PickyHubTheme.Colors.textSecondary))
                        .fixedSize(horizontal: false, vertical: true)
                        .pickyHubSelectableText()
                    if detail == nil { linkViews(links) }
                }
                if let detail {
                    HStack(alignment: .firstTextBaseline, spacing: PickyHubTheme.Spacing.related) {
                        Text(verbatim: detail)
                            .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                            .foregroundColor(PickyHubTheme.Colors.textSecondary)
                            .fixedSize(horizontal: false, vertical: true)
                        linkViews(links)
                    }
                }
            }
            Spacer(minLength: PickyHubTheme.Spacing.related)
            trailing()
        }
        .padding(.horizontal, PickyHubTheme.Spacing.rowHorizontal)
        .padding(.vertical, PickyHubTheme.Spacing.rowVertical)
        .background(emphasized ? PickyHubTheme.Colors.actionTint : Color.clear)
        .overlay(alignment: .bottom) {
            if showsDivider { PickyHubSettingsRowDivider() }
        }
    }
}

/// How cleanup works and what it sends to the model, behind the card's info button.
struct PickyHubMemoryDreamingInfo: View {
    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            paragraph("hub.memory.dreaming.info.when")
            paragraph("hub.memory.dreaming.info.what")
            paragraph("hub.memory.dreaming.note")
        }
        .padding(PickyHubTheme.Spacing.cardInset)
        .frame(width: PickyHubTheme.Control.maximumFieldWidth + 2 * PickyHubTheme.Spacing.cardInset)
    }

    private func paragraph(_ key: PickyL10nKey) -> some View {
        Text(l10n: key)
            .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
            .foregroundColor(PickyHubTheme.Colors.textPrimary)
            .fixedSize(horizontal: false, vertical: true)
    }
}

// MARK: - Review

struct PickyHubMemoryDreamingReviewDialog: View {
    @ObservedObject var model: PickyHubMemoryDreamingViewModel
    let displayName: (String?) -> String
    let onClose: () -> Void
    /// What the user is deciding about: the proposal as opened, or as last brought up to date with "Show them too".
    @State private var proposal: PickyMemoryDreamProposal
    /// The review while a decision is sent, so the list does not change under the button before the dialog closes.
    @State private var decided: PickyMemoryDreamReview?
    @State private var selected: Set<String>
    @State private var expanded: Set<String>
    @State private var isWorking = false
    /// The suggestion whose feedback field is open, and what is typed in it.
    @State private var feedbackChangeID: String?
    @State private var feedbackDraft = ""
    /// Feedback saved from this dialog, by suggestion, so it can be shown and corrected until the dialog closes.
    @State private var savedFeedback: [String: PickyMemoryDreamRule] = [:]
    /// The suggestion whose feedback or lock is being saved.
    @State private var busyChangeID: String?

    init(model: PickyHubMemoryDreamingViewModel, proposal: PickyMemoryDreamProposal, displayName: @escaping (String?) -> String, onClose: @escaping () -> Void) {
        self.model = model
        self.displayName = displayName
        self.onClose = onClose
        _proposal = State(initialValue: proposal)
        _selected = State(initialValue: Set(proposal.changes.filter(\.isApplicable).map(\.id)))
        _expanded = State(initialValue: Set(proposal.changes.prefix(1).map(\.id)))
    }

    /// Follows the live state, so a memory edited while the dialog is open shows as no longer applicable.
    private var review: PickyMemoryDreamReview { decided ?? PickyMemoryDreamReview.of(proposal, in: model.state) }
    private var changes: [PickyMemoryDreamChange] { review.changes }
    private var applicable: [PickyMemoryDreamChange] { changes.filter(\.isApplicable) }
    private var selectedIDs: [String] { applicable.map(\.id).filter(selected.contains) }

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            PickyHubModalHeader(
                meta: L10n.t("hub.memory.dreaming.review.meta", PickyMemoryDreamingStatus.displayDate(proposal.createdAt), proposal.sessionsReviewed, proposal.memoriesReviewed),
                title: L10n.t("hub.memory.dreaming.review.title"),
                onClose: onClose
            )
            if review.newCount > 0 {
                PickyHubInlineStatus(
                    tone: .neutral,
                    message: L10n.t("hub.memory.dreaming.review.newArrived", review.newCount),
                    actionTitle: "hub.memory.dreaming.review.showNew",
                    action: showNewSuggestions
                )
            }
            selectAll
            ScrollView {
                VStack(spacing: 0) {
                    ForEach(Array(changes.enumerated()), id: \.element.id) { index, change in
                        if index > 0 { Rectangle().fill(PickyHubTheme.Colors.borderSoft).frame(height: 1) }
                        PickyHubMemoryDreamChangeRow(
                            change: change,
                            isSelected: selected.contains(change.id) && change.isApplicable,
                            isExpanded: expanded.contains(change.id) || feedbackChangeID == change.id,
                            displayName: displayName,
                            review: reviewActions(for: change),
                            onToggleExpanded: { toggle(&expanded, change.id) }
                        )
                    }
                }
            }
            .frame(maxHeight: 440)
            .fixedSize(horizontal: false, vertical: true)
            .pickyHubCard(fill: PickyHubTheme.Colors.canvas)
            .clipShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.card, style: .continuous))
            Text("hub.memory.dreaming.review.backupNote")
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .fixedSize(horizontal: false, vertical: true)
            if let feedback = model.feedback, feedback.isError {
                PickyHubInlineStatus(tone: .error, message: feedback.message)
            }
            if review.isCleanupRunning {
                PickyHubInlineStatus(tone: .neutral, message: L10n.t("hub.memory.dreaming.review.waitForRun"))
            }
            HStack(spacing: PickyHubTheme.Spacing.related) {
                PickyHubButton(title: "hub.memory.dreaming.review.discard", role: .danger, isEnabled: !isWorking && !changes.isEmpty && !review.isCleanupRunning) {
                    Task { await finish { await model.discard(proposal) } }
                }
                .fixedSize()
                Spacer(minLength: 0)
                PickyHubButton(title: "hub.memory.dreaming.review.later", role: .secondary, isEnabled: !isWorking, action: onClose)
                    .fixedSize()
                PickyHubButton(
                    title: L10n.t("hub.memory.dreaming.review.apply", selectedIDs.count),
                    role: .primary,
                    isBusy: isWorking,
                    isEnabled: !selectedIDs.isEmpty && !isWorking && !review.isCleanupRunning,
                    titleIsLiteral: true
                ) {
                    let ids = selectedIDs
                    Task { await finish { await model.apply(proposal, changeIDs: ids) } }
                }
                .fixedSize()
            }
        }
        .padding(PickyHubTheme.Spacing.cardInset)
    }

    private var selectAll: some View {
        let all = !applicable.isEmpty && selectedIDs.count == applicable.count
        let some = !selectedIDs.isEmpty && !all
        return Button {
            selected = all ? [] : Set(applicable.map(\.id))
        } label: {
            HStack(spacing: PickyHubTheme.Spacing.related) {
                PickyHubMemoryDreamCheckbox(isOn: all, isMixed: some, isEnabled: !applicable.isEmpty)
                Text("hub.memory.dreaming.review.selectAll")
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                Text(verbatim: "\(selectedIDs.count)/\(applicable.count)")
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .monospacedDigit()
                Spacer(minLength: 0)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(applicable.isEmpty)
        .padding(.horizontal, PickyHubTheme.Spacing.rowHorizontal)
        .accessibilityValue(Text(verbatim: "\(selectedIDs.count)/\(applicable.count)"))
    }

    private func toggle(_ set: inout Set<String>, _ id: String) {
        if set.contains(id) { set.remove(id) } else { set.insert(id) }
    }

    /// Takes in what arrived since, selected like the rest; what the user already decided stays.
    private func showNewSuggestions() {
        guard let live = model.state?.proposal else { return }
        let known = Set(proposal.changes.map(\.id))
        selected.formUnion(live.changes.filter { $0.isApplicable && !known.contains($0.id) }.map(\.id))
        proposal = live
    }

    private func reviewActions(for change: PickyMemoryDreamChange) -> PickyHubMemoryDreamChangeReview {
        let feedback: PickyHubMemoryDreamChangeReview.Feedback
        if feedbackChangeID == change.id {
            feedback = .editing($feedbackDraft)
        } else if let rule = savedFeedback[change.id] {
            feedback = .saved(rule.text)
        } else {
            feedback = .none
        }
        return PickyHubMemoryDreamChangeReview(
            feedback: feedback,
            isBusy: busyChangeID == change.id,
            onToggleSelected: { toggle(&selected, change.id) },
            onStartFeedback: {
                feedbackDraft = savedFeedback[change.id]?.text ?? ""
                feedbackChangeID = change.id
            },
            onCancelFeedback: { feedbackChangeID = nil },
            onSaveFeedback: { Task { await saveFeedback(for: change) } },
            onSetLock: { kind, isOn in
                Task {
                    busyChangeID = change.id
                    await model.setLock(kind, for: change, to: isOn)
                    busyChangeID = nil
                }
            }
        )
    }

    /// Feedback becomes a cleanup rule right away, whatever happens to the suggestion afterwards. Giving it unchecks
    /// the suggestion, since it says the suggestion is wrong; the user can check it again.
    private func saveFeedback(for change: PickyMemoryDreamChange) async {
        busyChangeID = change.id
        defer { busyChangeID = nil }
        if let rule = savedFeedback[change.id] {
            guard await model.updateRule(rule, text: feedbackDraft) else { return }
            savedFeedback[change.id] = model.state?.rules?.first { $0.id == rule.id } ?? rule
        } else {
            guard let rule = await model.addRule(feedbackDraft, origin: change.title) else { return }
            savedFeedback[change.id] = rule
            selected.remove(change.id)
        }
        feedbackChangeID = nil
    }

    private func finish(_ work: () async -> Bool) async {
        decided = review
        isWorking = true
        let done = await work()
        isWorking = false
        if done { onClose() } else { decided = nil }
    }
}

/// What the latest applied batch changed. Read-only; undo lives here and on the card.
struct PickyHubMemoryDreamingAppliedDialog: View {
    @ObservedObject var model: PickyHubMemoryDreamingViewModel
    let undo: PickyMemoryDreamUndo
    let displayName: (String?) -> String
    let onClose: () -> Void
    @State private var expanded: Set<String> = []
    @State private var isWorking = false

    private var changes: [PickyMemoryDreamChange] { undo.changes ?? [] }
    /// Undo applies to the latest batch only; once another batch or an undo replaces it, this one is history.
    private var canUndo: Bool { model.state?.undo?.backupId == undo.backupId }

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            PickyHubModalHeader(
                meta: L10n.t(undo.source == "auto" ? "hub.memory.dreaming.status.autoApplied" : "hub.memory.dreaming.status.applied",
                             undo.changeCount, PickyMemoryDreamingStatus.displayDate(undo.appliedAt)),
                title: L10n.t("hub.memory.dreaming.applied.title"),
                onClose: onClose
            )
            ScrollView {
                VStack(spacing: 0) {
                    ForEach(Array(changes.enumerated()), id: \.element.id) { index, change in
                        if index > 0 { Rectangle().fill(PickyHubTheme.Colors.borderSoft).frame(height: 1) }
                        PickyHubMemoryDreamChangeRow(
                            change: change,
                            isSelected: false,
                            isExpanded: changes.count == 1 || expanded.contains(change.id),
                            displayName: displayName,
                            review: nil,
                            onToggleExpanded: { if expanded.contains(change.id) { expanded.remove(change.id) } else { expanded.insert(change.id) } }
                        )
                    }
                }
            }
            .frame(maxHeight: 440) // design-token-exception: same list viewport as the review dialog
            .fixedSize(horizontal: false, vertical: true)
            .pickyHubCard(fill: PickyHubTheme.Colors.canvas)
            .clipShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.card, style: .continuous))
            if let feedback = model.feedback, feedback.isError {
                PickyHubInlineStatus(tone: .error, message: feedback.message)
            }
            HStack(spacing: PickyHubTheme.Spacing.related) {
                if canUndo {
                    PickyHubButton(title: "hub.memory.dreaming.undo", role: .secondary, isBusy: isWorking, isEnabled: !isWorking) {
                        Task {
                            isWorking = true
                            await model.undo()
                            isWorking = false
                            if model.state?.undo?.backupId != undo.backupId { onClose() }
                        }
                    }
                    .fixedSize()
                }
                Spacer(minLength: 0)
                PickyHubButton(title: "common.close", role: .primary, action: onClose).fixedSize()
            }
        }
        .padding(PickyHubTheme.Spacing.cardInset)
    }
}

struct PickyHubMemoryDreamCheckbox: View {
    let isOn: Bool
    var isMixed = false
    var isEnabled = true

    var body: some View {
        Image(systemName: isMixed ? "minus.square.fill" : (isOn ? "checkmark.square.fill" : "square"))
            .pickyFont(size: 16, weight: .regular)
            .foregroundColor(!isEnabled ? PickyHubTheme.Colors.textTertiary.opacity(0.5) : (isOn || isMixed ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.textTertiary))
            .accessibilityHidden(true)
    }
}

private struct PickyHubMemoryDreamChangeRow: View {
    let change: PickyMemoryDreamChange
    let isSelected: Bool
    let isExpanded: Bool
    let displayName: (String?) -> String
    /// Nil for a change that was already applied: the row has no checkbox, feedback, or lock.
    let review: PickyHubMemoryDreamChangeReview?
    let onToggleExpanded: () -> Void

    var body: some View {
        HStack(alignment: .top, spacing: PickyHubTheme.Spacing.related) {
            if let review {
                if change.locked != nil {
                    // A locked suggestion cannot be chosen; the lock says why in place of the checkbox.
                    Image(systemName: "lock.fill")
                        .pickyFont(size: PickyHubTheme.Typography.body, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        .padding(.top, 1) // design-token-exception: optical nudge aligning the lock with the first text line
                        .accessibilityHidden(true)
                } else {
                    Button(action: review.onToggleSelected) {
                        PickyHubMemoryDreamCheckbox(isOn: isSelected, isEnabled: !change.stale)
                            .padding(.top, 1) // design-token-exception: optical nudge aligning the checkbox with the first text line
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(change.stale)
                    .accessibilityLabel(Text(verbatim: "\(change.changeKind.title), \(change.title)"))
                    .accessibilityValue(Text(isSelected ? "hub.memory.dreaming.review.selected" : "hub.memory.dreaming.review.notSelected"))
                }
            }

            VStack(alignment: .leading, spacing: DS.Spacing.space1) {
                Button(action: onToggleExpanded) {
                    HStack(alignment: .firstTextBaseline, spacing: PickyHubTheme.Spacing.related) {
                        PickyHubMemoryDreamKindBadge(kind: change.changeKind)
                        Text(verbatim: change.title)
                            .pickyFont(size: PickyHubTheme.Typography.body, weight: .semibold)
                            .foregroundColor(PickyHubTheme.Colors.textPrimary)
                            .lineLimit(isExpanded ? nil : 1)
                            .fixedSize(horizontal: false, vertical: isExpanded)
                        Spacer(minLength: 0)
                        Image(systemName: isExpanded ? "chevron.down" : "chevron.right")
                            .pickyFont(size: 11, weight: .semibold)
                            .foregroundColor(PickyHubTheme.Colors.textTertiary)
                            .accessibilityHidden(true)
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityHint(Text("hub.memory.dreaming.review.expandHint"))
                if change.stale {
                    Text("hub.memory.dreaming.review.stale")
                        .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.warning)
                        .fixedSize(horizontal: false, vertical: true)
                } else if !reason.isEmpty {
                    Text(verbatim: reason)
                        .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if let unusedFacts {
                    Text(verbatim: unusedFacts)
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if let review, !change.stale {
                    if let kind = change.lockedKind {
                        PickyHubMemoryDreamOutcomeLine(
                            text: L10n.t("hub.memory.dreaming.review.locked", kind.title),
                            link: "hub.memory.dreaming.review.unlock",
                            isBusy: review.isBusy,
                            action: { review.onSetLock(kind, false) }
                        )
                    }
                    if case .saved(let text) = review.feedback {
                        PickyHubMemoryDreamOutcomeLine(
                            icon: "checkmark.circle.fill",
                            tint: PickyHubTheme.Colors.success,
                            text: L10n.t("hub.memory.dreaming.review.feedbackSaved"),
                            quote: text,
                            link: "hub.memory.dreaming.rules.edit",
                            isBusy: review.isBusy,
                            action: review.onStartFeedback
                        )
                    }
                }
                if isExpanded {
                    if let review, case .editing(let draft) = review.feedback {
                        PickyHubMemoryDreamFeedbackForm(text: draft, isSaving: review.isBusy, onCancel: review.onCancelFeedback, onSave: review.onSaveFeedback)
                            .padding(.top, PickyHubTheme.Spacing.related)
                    } else {
                        details.padding(.top, PickyHubTheme.Spacing.related)
                    }
                }
            }
        }
        .padding(.horizontal, PickyHubTheme.Spacing.rowHorizontal)
        .padding(.vertical, PickyHubTheme.Spacing.rowVertical)
        .background(isExpanded ? PickyHubTheme.Colors.surface : Color.clear)
        .opacity(change.stale ? 0.7 : 1)
    }

    /// Under an open suggestion: tell cleanup why it is wrong, or lock its memory against this kind of change.
    @ViewBuilder private var reviewButtons: some View {
        if let review, !change.stale {
            HStack(spacing: PickyHubTheme.Spacing.related) {
                if case .none = review.feedback {
                    PickyHubButton(title: "hub.memory.dreaming.review.feedback", role: .secondary, systemImage: "text.bubble", isEnabled: !review.isBusy, action: review.onStartFeedback)
                        .fixedSize()
                }
                if change.locked == nil, let kind = change.lockToOffer {
                    PickyHubButton(
                        title: L10n.t("hub.memory.dreaming.review.lock", kind.title),
                        role: .secondary,
                        systemImage: "lock",
                        isBusy: review.isBusy,
                        isEnabled: !review.isBusy,
                        titleIsLiteral: true
                    ) { review.onSetLock(kind, true) }
                    .fixedSize()
                    .help(Text(verbatim: kind.detail))
                }
                Spacer(minLength: 0)
            }
            .padding(.top, DS.Spacing.space1)
        }
    }

    /// A masked secret has no model-written reason; before and after differ only where the value was.
    private var reason: String {
        change.reason.isEmpty && change.changeKind == .redact ? L10n.t("hub.memory.dreaming.redact.reason") : change.reason
    }

    /// For a deletion recommended because nothing read the memory: the measured days and conversations, whatever the model wrote.
    private var unusedFacts: String? {
        guard change.principle == "unused", !change.stale else { return nil }
        return change.removes.first.flatMap { PickyMemoryUsagePresentation.unusedReason(for: $0) }
    }

    private var details: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
            // The original of a masked secret is never sent, so only the result is worth showing.
            if !change.removes.isEmpty, change.changeKind != .redact {
                label(change.adds.isEmpty ? "hub.memory.dreaming.review.toDelete" : "hub.memory.dreaming.review.before")
                ForEach(change.removes) { entry in
                    memoryBox(title: entry.title, content: entry.content, tier: entry.tier, place: place(entry.scope, entry.projectId, entry.topic), isAdded: false)
                }
            }
            if !change.adds.isEmpty {
                label("hub.memory.dreaming.review.after")
                ForEach(Array(change.adds.enumerated()), id: \.offset) { _, draft in
                    memoryBox(title: draft.title, content: draft.content, tier: draft.tier, place: place(draft.scope, draft.projectId, draft.topic), isAdded: true)
                }
            }
            if !change.evidence.isEmpty {
                HStack(alignment: .firstTextBaseline, spacing: DS.Spacing.space1) {
                    Image(systemName: "text.bubble").accessibilityHidden(true)
                    Text(verbatim: L10n.t("hub.memory.dreaming.review.evidence", change.evidence))
                        .fixedSize(horizontal: false, vertical: true)
                        .pickyHubSelectableText()
                }
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
            }
            reviewButtons
        }
    }

    private func place(_ scope: PickyMemoryScope, _ projectID: String?, _ topic: String) -> String {
        "\(displayName(scope == .project ? projectID : nil)) · \(topic)"
    }

    private func label(_ key: LocalizedStringKey) -> some View {
        Text(key)
            .pickyFont(size: PickyHubTheme.Typography.caption, weight: .semibold)
            .foregroundColor(PickyHubTheme.Colors.textSecondary)
    }

    private func memoryBox(title: String, content: String, tier: PickyMemoryTier, place: String, isAdded: Bool) -> some View {
        let tint = isAdded ? PickyHubTheme.Colors.success : PickyHubTheme.Colors.danger
        return HStack(alignment: .top, spacing: PickyHubTheme.Spacing.related) {
            Image(systemName: isAdded ? "plus" : "minus")
                .pickyFont(size: 10, weight: .bold)
                .foregroundColor(tint)
                .padding(.top, 3) // design-token-exception: optical nudge aligning the 10pt sign with the first text line
                .accessibilityLabel(Text(isAdded ? "hub.memory.dreaming.review.after" : "hub.memory.dreaming.review.before"))
            VStack(alignment: .leading, spacing: DS.Spacing.space1) {
                HStack(alignment: .firstTextBaseline, spacing: PickyHubTheme.Spacing.related) {
                    Text(verbatim: title)
                        .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
                        .foregroundColor(PickyHubTheme.Colors.textPrimary)
                        .fixedSize(horizontal: false, vertical: true)
                    PickyHubMemoryTierBadge(tier: tier)
                    Text(verbatim: place)
                        .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        .lineLimit(1)
                }
                Text(verbatim: content)
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .pickyHubSelectableText()
            }
            Spacer(minLength: 0)
        }
        .padding(PickyHubTheme.Spacing.related)
        .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous).fill(isAdded ? PickyHubTheme.Colors.successBackground.opacity(0.45) : PickyHubTheme.Colors.dangerTint))
        .overlay(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous).stroke(tint.opacity(0.25), lineWidth: 1))
    }
}

private struct PickyHubMemoryDreamKindBadge: View {
    let kind: PickyMemoryDreamChangeKind

    var body: some View {
        Text(verbatim: kind.title)
            .pickyFont(size: 11, weight: .semibold)
            .foregroundColor(foreground)
            .padding(.horizontal, DS.Spacing.space2)
            .padding(.vertical, DS.Spacing.space1 / 2)
            .background(Capsule().fill(fill))
            .fixedSize()
    }

    private var foreground: Color {
        switch kind {
        case .add: PickyHubTheme.Colors.success
        case .delete, .redact: PickyHubTheme.Colors.danger
        default: PickyHubTheme.Colors.action
        }
    }

    private var fill: Color {
        switch kind {
        case .add: PickyHubTheme.Colors.successBackground
        case .delete, .redact: PickyHubTheme.Colors.dangerTint
        default: PickyHubTheme.Colors.actionTint
        }
    }
}
