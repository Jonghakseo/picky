//
//  PickyHubMemoryCleanupHistoryViews.swift
//  Picky
//
//  When memory cleanup runs next and what it did, on the Hub's Memory page:
//  the words of the cleanup card's schedule line and the dialog that lists
//  the finished runs. See docs/memory-dreaming.md.
//

import SwiftUI

/// The cleanup card's schedule line. Pure, so the copy for each state can be checked without a view.
struct PickyMemoryDreamingScheduleLine: Equatable {
    let title: String
    let detail: String?

    /// Nil when there is nothing to say: cleanup is off or running with no history, or the daemon sends no schedule.
    static func of(_ state: PickyMemoryDreamingState) -> PickyMemoryDreamingScheduleLine? {
        let dropped = state.droppedSinceLastRun?.total ?? 0
        let droppedText = dropped > 0 ? L10n.t("hub.memory.dreaming.schedule.dropped", dropped) : nil
        guard let schedule = state.schedule else {
            guard droppedText != nil || !(state.runs ?? []).isEmpty else { return nil }
            return PickyMemoryDreamingScheduleLine(title: L10n.t("hub.memory.dreaming.history.title"), detail: droppedText)
        }
        let title: String
        switch schedule.waitingFor {
        case "conversations": title = L10n.t("hub.memory.dreaming.schedule.nothingQueued")
        case "nextCheck": title = L10n.t("hub.memory.dreaming.schedule.soon")
        default:
            title = schedule.runBy.map { L10n.t("hub.memory.dreaming.schedule.runBy", PickyMemoryDreamingStatus.displayDate($0)) }
                ?? L10n.t("hub.memory.dreaming.history.title")
        }
        let facts = [reason(for: schedule), droppedText].compactMap { $0 }
        return PickyMemoryDreamingScheduleLine(title: title, detail: facts.isEmpty ? nil : facts.joined(separator: "\n"))
    }

    /// What the next cleanup waits for before its deadline. A reason from a newer daemon is left out; the deadline still shows.
    private static func reason(for schedule: PickyMemoryDreamSchedule) -> String? {
        switch schedule.waitingFor {
        case "quiet": L10n.t("hub.memory.dreaming.schedule.waiting.quiet")
        case "interval": schedule.notBefore.map { L10n.t("hub.memory.dreaming.schedule.waiting.interval", PickyMemoryDreamingStatus.displayDate($0)) }
        case "review": L10n.t("hub.memory.dreaming.schedule.waiting.review")
        case "retry": L10n.t("hub.memory.dreaming.schedule.waiting.retry")
        default: nil
        }
    }
}

extension PickyMemoryDreamRun {
    var outcomeText: String {
        switch outcome {
        case "failed": return L10n.t("hub.memory.dreaming.history.outcome.failed")
        case "cancelled": return L10n.t("hub.memory.dreaming.history.outcome.cancelled")
        default:
            let parts = [
                autoAppliedCount > 0 ? L10n.t("hub.memory.dreaming.history.outcome.applied", autoAppliedCount) : nil,
                proposedCount > 0 ? L10n.t("hub.memory.dreaming.history.outcome.proposed", proposedCount) : nil,
            ].compactMap { $0 }
            return parts.isEmpty ? L10n.t("hub.memory.dreaming.history.outcome.noChanges") : parts.joined(separator: " · ")
        }
    }

    /// Why it started. Nil for a reason from a newer daemon.
    var triggerText: String? {
        switch trigger {
        case "quiet": L10n.t("hub.memory.dreaming.history.trigger.quiet")
        case "deadline": L10n.t("hub.memory.dreaming.history.trigger.deadline")
        case "queueFull": L10n.t("hub.memory.dreaming.history.trigger.queueFull")
        case "manual": L10n.t("hub.memory.dreaming.history.trigger.manual")
        default: nil
        }
    }

    var detailText: String {
        [triggerText, L10n.t("hub.memory.dreaming.history.read", sessionsReviewed, memoriesReviewed)].compactMap { $0 }.joined(separator: " · ")
    }
}

/// The finished cleanups, newest first: when, why it started, what came of it, and what never got read before it.
struct PickyHubMemoryDreamingHistoryDialog: View {
    @ObservedObject var model: PickyHubMemoryDreamingViewModel
    let onClose: () -> Void

    private var runs: [PickyMemoryDreamRun] { model.state?.runs ?? [] }

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            PickyHubModalHeader(meta: L10n.t("hub.memory.dreaming.history.meta"), title: L10n.t("hub.memory.dreaming.history.title"), onClose: onClose)
            if let dropped = model.state?.droppedSinceLastRun?.total, dropped > 0 {
                PickyHubInlineStatus(tone: .neutral, message: L10n.t("hub.memory.dreaming.schedule.dropped", dropped))
            }
            ScrollView {
                VStack(spacing: 0) {
                    ForEach(Array(runs.enumerated()), id: \.offset) { index, run in
                        if index > 0 { Rectangle().fill(PickyHubTheme.Colors.borderSoft).frame(height: 1) }
                        row(run)
                    }
                }
            }
            .frame(maxHeight: 360) // design-token-exception: same list viewport as the rules dialog
            .fixedSize(horizontal: false, vertical: true)
            .pickyHubCard(fill: PickyHubTheme.Colors.canvas)
            .clipShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.card, style: .continuous))
            Text("hub.memory.dreaming.history.note")
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .fixedSize(horizontal: false, vertical: true)
            HStack {
                Spacer(minLength: 0)
                PickyHubButton(title: "common.close", role: .primary, action: onClose).fixedSize()
            }
        }
        .padding(PickyHubTheme.Spacing.cardInset)
    }

    private func row(_ run: PickyMemoryDreamRun) -> some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space1) {
            HStack(alignment: .firstTextBaseline, spacing: PickyHubTheme.Spacing.related) {
                Text(verbatim: PickyMemoryDreamingStatus.displayDate(run.finishedAt))
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                Spacer(minLength: PickyHubTheme.Spacing.related)
                Text(verbatim: run.outcomeText)
                    .foregroundColor(run.outcome == "failed" ? PickyHubTheme.Colors.danger : PickyHubTheme.Colors.textSecondary)
            }
            .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
            caption(run.detailText, color: PickyHubTheme.Colors.textSecondary)
            if let error = run.errorMessage, !error.isEmpty {
                caption(error, color: PickyHubTheme.Colors.danger).pickyHubSelectableText()
            }
            if run.dropped.total > 0 {
                caption(L10n.t("hub.memory.dreaming.history.dropped", run.dropped.total), color: PickyHubTheme.Colors.textTertiary)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, PickyHubTheme.Spacing.rowHorizontal)
        .padding(.vertical, PickyHubTheme.Spacing.rowVertical)
        .accessibilityElement(children: .combine)
    }

    private func caption(_ text: String, color: Color) -> some View {
        Text(verbatim: text)
            .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
            .foregroundColor(color)
            .fixedSize(horizontal: false, vertical: true)
    }
}
