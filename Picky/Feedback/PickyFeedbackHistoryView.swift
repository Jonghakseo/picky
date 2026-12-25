//
//  PickyFeedbackHistoryView.swift
//  Picky
//
//  The "Sent feedback" tab of the feedback dialog: submissions still in the
//  outbox and confirmed deliveries in one list, newest first. The form closes
//  on Send, so this is where a queued, failed, or unconfirmed submission stays
//  recoverable and where a delivered one can be reread and copied.
//

import AppKit
import SwiftUI

/// One row of the list, from the outbox or from the sent history.
struct PickyFeedbackHistoryEntry: Equatable, Identifiable {
    enum Status: Equatable {
        case outbox(PickyFeedbackOutboxState)
        case sent
    }

    let id: UUID
    /// When Slack confirmed a sent entry; when the user pressed Send for the rest.
    let date: Date
    let category: PickyFeedbackCategory
    let message: String
    let appVersion: String
    let attachmentNames: [String]
    let source: PickyFeedbackSource?
    let status: Status

    /// Stopped in a way only the user can resolve.
    var needsAttention: Bool {
        if case .outbox(let state) = status { return state.needsAttention }
        return false
    }

    static func entries(
        outbox: [PickyFeedbackOutboxItem],
        sent: [PickySentFeedbackRecord]
    ) -> [PickyFeedbackHistoryEntry] {
        let waiting = outbox.map { item in
            PickyFeedbackHistoryEntry(
                id: item.id,
                date: item.createdAt,
                category: item.category,
                message: item.message,
                appVersion: item.appVersion,
                attachmentNames: item.attachments.map(\.filename),
                source: item.source,
                status: .outbox(item.state)
            )
        }
        let delivered = sent.map { record in
            PickyFeedbackHistoryEntry(
                id: record.id,
                date: record.sentAt,
                category: record.category,
                message: record.message,
                appVersion: record.appVersion,
                attachmentNames: record.attachmentNames,
                source: record.source,
                status: .sent
            )
        }
        return (waiting + delivered).sorted { $0.date > $1.date }
    }
}

struct PickyFeedbackHistoryView: View {
    /// Fits the smallest Hub window with the dialog's title and tabs above it.
    private static let maximumListHeight: CGFloat = 340

    @ObservedObject var outbox: PickyFeedbackOutboxCenter
    /// Shown at the top of the list when the tab opens, so an old entry that
    /// needs attention is not left below newer sent ones.
    let scrollTargetID: UUID?
    @State var expandedID: UUID?
    @State private var deleteFailed = false
    @State private var listHeight = Self.maximumListHeight

    init(outbox: PickyFeedbackOutboxCenter, scrollTargetID: UUID? = nil, expandedID: UUID? = nil) {
        self.outbox = outbox
        self.scrollTargetID = scrollTargetID
        _expandedID = State(initialValue: expandedID)
    }

    var body: some View {
        let entries = PickyFeedbackHistoryEntry.entries(outbox: outbox.items, sent: outbox.sent)
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            if entries.isEmpty {
                PickyHubEmptyState(
                    systemImage: "paperplane",
                    title: "feedback.history.empty.title",
                    message: "feedback.history.empty.message"
                )
            } else {
                list(entries)
                if deleteFailed {
                    PickyHubInlineStatus(tone: .error, message: L10n.t("feedback.history.deleteFailed"))
                }
                Text(L10n.t("feedback.history.note", Int64(PickySentFeedbackStore.maxRecords)))
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private func list(_ entries: [PickyFeedbackHistoryEntry]) -> some View {
        ScrollViewReader { proxy in
            ScrollView(.vertical) {
                LazyVStack(spacing: PickyHubTheme.Spacing.related) {
                    ForEach(entries) { entry in
                        PickyFeedbackHistoryRow(
                            entry: entry,
                            isExpanded: expandedID == entry.id,
                            onToggle: { expandedID = expandedID == entry.id ? nil : entry.id },
                            onRetry: { duplicateRisk in outbox.retry(id: entry.id, acceptingDuplicateRisk: duplicateRisk) },
                            onDiscard: { outbox.discard(id: entry.id) },
                            onDeleteRecord: { deleteFailed = !outbox.deleteSent(id: entry.id) }
                        )
                    }
                }
                // Clamped before observing, so a full viewport is not invalidated
                // while lazy height estimates change on scroll.
                .onGeometryChange(for: CGFloat.self) { proxy in
                    min(proxy.size.height, Self.maximumListHeight)
                } action: { listHeight = $0 }
            }
            .scrollBounceBehavior(.basedOnSize)
            .frame(height: listHeight)
            .onAppear {
                if let scrollTargetID { proxy.scrollTo(scrollTargetID, anchor: .top) }
            }
        }
    }
}

private struct PickyFeedbackHistoryRow: View {
    let entry: PickyFeedbackHistoryEntry
    let isExpanded: Bool
    let onToggle: () -> Void
    /// Receives whether sending again may post the feedback twice.
    let onRetry: (Bool) -> Void
    let onDiscard: () -> Void
    let onDeleteRecord: () -> Void

    @State private var didCopy = false
    @FocusState private var isFocused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
            Button(action: onToggle) { summary }
                .buttonStyle(.plain)
                .focused($isFocused)
                .pickyHubFocusRing(isFocused: isFocused, cornerRadius: PickyHubTheme.Radius.control)
                .accessibilityValue(Text(isExpanded ? "common.expanded" : "common.collapsed"))

            if let reason = state?.reason {
                Text(reason)
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(presentation.tint)
                    .fixedSize(horizontal: false, vertical: true)
                    .pickyHubSelectableText()
            }

            if isExpanded { detail }

            if isExpanded || state?.needsAttention == true { actions }
        }
        .padding(.horizontal, PickyHubTheme.Spacing.rowHorizontal)
        .padding(.vertical, PickyHubTheme.Spacing.rowVertical)
        .frame(maxWidth: .infinity, alignment: .leading)
        .pickyHubCard()
    }

    private var summary: some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space1) {
            HStack(alignment: .firstTextBaseline, spacing: PickyHubTheme.Spacing.related) {
                Image(systemName: presentation.iconName)
                    .pickyFont(size: PickyHubTheme.Typography.glyph, weight: .medium)
                    .foregroundColor(presentation.tint)
                    .accessibilityHidden(true)
                Text(presentation.stateLabel)
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                    .foregroundColor(presentation.tint)
                Text(L10n.t("feedback.category.\(entry.category.rawValue)"))
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                Spacer(minLength: PickyHubTheme.Spacing.related)
                Text(dateText)
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .monospacedDigit()
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                Image(systemName: isExpanded ? "chevron.up" : "chevron.down")
                    .pickyFont(size: PickyHubTheme.Typography.glyphMark, weight: .medium)
                    .foregroundColor(PickyHubTheme.Colors.textTertiary)
                    .accessibilityHidden(true)
            }
            if !isExpanded {
                Text(verbatim: preview)
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
                    .lineLimit(2)
                    .multilineTextAlignment(.leading)
            }
        }
        .frame(maxWidth: .infinity, minHeight: PickyHubTheme.Control.minimumHeight, alignment: .leading)
        .contentShape(Rectangle())
    }

    private var detail: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
            Text(verbatim: entry.message)
                .pickyFont(size: PickyHubTheme.Typography.body, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                .fixedSize(horizontal: false, vertical: true)
                .pickyHubSelectableText()
            Text(verbatim: metadata)
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .fixedSize(horizontal: false, vertical: true)
                .pickyHubSelectableText()
        }
    }

    private var actions: some View {
        HStack(spacing: PickyHubTheme.Spacing.related) {
            if let state, state.needsAttention {
                PickyHubTextLink(title: PickyL10nKey(presentation.retryLabelKey)) { onRetry(state.hasDuplicateRisk) }
                PickyHubTextLink(title: "feedback.outbox.discard", color: PickyHubTheme.Colors.textSecondary, action: onDiscard)
                    .accessibilityLabel(L10n.t("feedback.outbox.discard.accessibilityLabel"))
            }
            Spacer(minLength: 0)
            if isExpanded {
                PickyHubTextLink(
                    title: didCopy ? "feedback.history.copied" : "feedback.history.copy",
                    color: PickyHubTheme.Colors.textSecondary,
                    action: copyMessage
                )
                if entry.status == .sent {
                    PickyHubTextLink(title: "feedback.history.delete", color: PickyHubTheme.Colors.danger, action: onDeleteRecord)
                }
            }
        }
        // The links carry their own inset; line their text up with the message.
        .padding(.horizontal, -DS.Spacing.space1)
    }

    private func copyMessage() {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(entry.message, forType: .string)
        didCopy = true
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(2))
            didCopy = false
        }
    }

    private var state: PickyFeedbackOutboxState? {
        if case .outbox(let state) = entry.status { return state }
        return nil
    }

    /// The message on one flowing line, so a blank line in it does not use up the two-line preview.
    private var preview: String {
        entry.message.split(whereSeparator: \.isNewline).joined(separator: " ")
    }

    private var dateText: String {
        entry.date.formatted(
            .dateTime.year().month().day().hour().minute().locale(LocaleManager.nonisolatedEffectiveLocale)
        )
    }

    /// Version, entry point, and attachment names. Text the user did not write
    /// but may want when asking about this feedback later.
    private var metadata: String {
        var parts = ["Picky \(entry.appVersion)"]
        switch entry.source {
        case .form: parts.append(L10n.t("feedback.history.source.form"))
        case .cli: parts.append(L10n.t("feedback.history.source.cli"))
        case nil: break
        }
        let summary = parts.joined(separator: " · ")
        guard !entry.attachmentNames.isEmpty else { return summary }
        return summary + "\n" + L10n.t("feedback.history.attachments", entry.attachmentNames.joined(separator: ", "))
    }

    private var presentation: Presentation {
        switch state {
        case nil, .sent, .discarded:
            // Terminal outbox records are dropped during recovery and never
            // reach the list; this keeps the switch total.
            return Presentation(
                iconName: "checkmark.circle.fill",
                tint: PickyHubTheme.Colors.success,
                stateLabelKey: "feedback.history.state.sent"
            )
        case .pending:
            return Presentation(
                iconName: "clock",
                tint: PickyHubTheme.Colors.textSecondary,
                stateLabelKey: "feedback.outbox.state.queued"
            )
        case .inFlight:
            return Presentation(
                iconName: "arrow.up.circle",
                tint: PickyHubTheme.Colors.textSecondary,
                stateLabelKey: "feedback.outbox.state.pending"
            )
        case .failed, .storageBlocked(_, duplicateRisk: false):
            return Presentation(
                iconName: "exclamationmark.circle.fill",
                tint: PickyHubTheme.Colors.danger,
                stateLabelKey: "feedback.outbox.state.failed"
            )
        case .deliveryUncertain, .storageBlocked(_, duplicateRisk: true):
            // A storage error on a job that may already be in Slack keeps the
            // warning treatment and the "send again" wording.
            return Presentation(
                iconName: "questionmark.circle.fill",
                tint: PickyHubTheme.Colors.warning,
                stateLabelKey: "feedback.outbox.state.uncertain",
                retryLabelKey: "feedback.outbox.retryAnyway"
            )
        }
    }

    private struct Presentation {
        let iconName: String
        let tint: Color
        let stateLabelKey: String
        var retryLabelKey = "feedback.outbox.retry"

        var stateLabel: String { L10n.t(stateLabelKey) }
    }
}
