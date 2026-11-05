//
//  PickyHubPickleCardView.swift
//  Picky
//
//  The live card for a Pickle the main agent handed work to. It replaces the
//  one-line "Handed to a Pickle" record, so the conversation shows one entry
//  for that handoff, not a line and a card. Completion is passive here: the
//  card shows the outcome whether or not macOS notifications are on.
//

import AppKit
import SwiftUI

/// Owns the per-Pickle store for the life of the transcript row.
struct PickyHubPickleCardEntry: View {
    @StateObject private var store: PickyHubPickleCardStore

    init(
        row: PickyMainDelegationRowModel,
        sessions: PickySessionListViewModel,
        opener: PickyPickleOpener,
        notificationAuthorization: PickyHubNotificationAuthorization = .live
    ) {
        _store = StateObject(wrappedValue: PickyHubPickleCardStore(
            sessionID: row.pickleSessionID ?? row.decision.id,
            fallbackTitle: row.decision.title,
            sessions: sessions,
            opener: opener,
            notificationAuthorization: notificationAuthorization
        ))
    }

    var body: some View {
        PickyHubPickleCard(store: store)
            .frame(maxWidth: PickyHubConversationEntryLayout.maxWidth, alignment: .leading)
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct PickyHubPickleCard: View {
    @ObservedObject var store: PickyHubPickleCardStore

    private var model: PickyHubPickleCardModel { store.model }

    var body: some View {
        VStack(spacing: 0) {
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
                titleRow
                detail
                if let error = store.actionError {
                    PickyHubInlineStatus(
                        tone: .error,
                        message: error,
                        actionTitle: "hub.tasks.error.dismiss",
                        action: { store.dismissError() }
                    )
                }
                actions
            }
            .padding(PickyHubTheme.Spacing.field)
            .frame(maxWidth: .infinity, alignment: .leading)

            if model.phase != .unavailable {
                Divider().overlay(PickyHubTheme.Colors.borderSoft)
                notificationRow
            }
        }
        .frame(maxWidth: .infinity)
        .pickyHubCard()
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Text(verbatim: "\(L10n.t("hub.pickleCard.label")), \(model.title), \(L10n.t(statusKey))"))
        // Reads the macOS answer without prompting, so "on" is never shown as a delivery guarantee.
        .task(id: model.notifiesMacOSOnCompletion) { await store.refreshNotificationAuthorization() }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
            Task { await store.refreshNotificationAuthorization() }
        }
    }

    // MARK: - Title and status

    private var titleRow: some View {
        HStack(alignment: .firstTextBaseline, spacing: PickyHubTheme.Spacing.related) {
            Image(systemName: symbolName)
                .pickyFont(size: 16, weight: .medium)
                .foregroundColor(tone)
                .accessibilityHidden(true)
            Text(verbatim: model.title)
                .pickyFont(size: PickyHubTheme.Typography.body, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                .lineLimit(2)
                .fixedSize(horizontal: false, vertical: true)
                .help(model.title)
            Spacer(minLength: PickyHubTheme.Spacing.related)
            Text(LocalizedStringKey(statusKey))
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                .foregroundColor(tone)
                .fixedSize()
        }
    }

    @ViewBuilder
    private var detail: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
            Text(LocalizedStringKey(detailKey))
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
            if let summary = model.summary {
                Text(verbatim: summary)
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .lineLimit(4)
                    .fixedSize(horizontal: false, vertical: true)
                    .pickyHubSelectableText()
            }
        }
    }

    // MARK: - Actions

    /// One way in: the Pickle itself. Its links and files can be inputs as
    /// easily as outputs, so the card does not guess which one is "the result".
    @ViewBuilder
    private var actions: some View {
        if model.canOpenTask {
            HStack(spacing: PickyHubTheme.Spacing.field) {
                PickyHubButton(
                    title: "hub.pickleCard.openPickle",
                    role: model.phase == .completed || needsAttention ? .primary : .secondary,
                    minWidth: 104,
                    action: { store.openTask() }
                )
                Spacer(minLength: 0)
            }
        }
    }

    private var needsAttention: Bool {
        model.phase == .waitingForInput || model.phase == .blocked
    }

    // MARK: - Completion notification

    private var notificationRow: some View {
        let isBlocked = store.isNotificationBlockedBySystem && model.allowsNotificationChange
        return HStack(alignment: .top, spacing: PickyHubTheme.Spacing.related) {
            Image(systemName: isBlocked ? "bell.slash.fill" : (model.notifiesMacOSOnCompletion ? "bell.fill" : "bell.slash"))
                .pickyFont(size: 14, weight: .medium)
                .foregroundColor(isBlocked ? PickyHubTheme.Colors.warning : (model.notifiesMacOSOnCompletion ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.textTertiary))
                .frame(width: 20)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text("hub.pickleCard.notify.title")
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                if let detailKey = isBlocked ? (model.notifiesMacOSOnCompletion ? "hub.pickleCard.notify.detail.blocked" : "hub.pickleCard.notify.detail.blockedOff") : notifyDetailKey {
                    Text(LocalizedStringKey(detailKey))
                        .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            Spacer(minLength: PickyHubTheme.Spacing.related)
            if model.allowsNotificationChange {
                HStack(spacing: PickyHubTheme.Spacing.related) {
                    if isBlocked {
                        PickyHubButton(
                            title: "hub.pickleCard.notify.openSettings",
                            role: .primary,
                            action: { store.openNotificationSettings() }
                        )
                    }
                    PickyHubButton(
                        title: model.notifiesMacOSOnCompletion ? "hub.pickleCard.notify.turnOff" : "hub.pickleCard.notify.turnOn",
                        role: .secondary,
                        isBusy: store.isChangingNotification,
                        action: { Task { await store.setMacOSNotification(!model.notifiesMacOSOnCompletion) } }
                    )
                }
            }
        }
        .padding(.horizontal, PickyHubTheme.Spacing.field)
        .padding(.vertical, PickyHubTheme.Spacing.rowVertical)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    // MARK: - Presentation

    /// The dock's own status words, so a card and its dock entry never disagree.
    private var statusKey: String {
        switch model.phase {
        case .unavailable: "hub.pickleCard.status.unavailable"
        case .queued: "hud.conversation.status.queued"
        case .running: "hud.conversation.status.running"
        case .waitingForInput: "hud.conversation.status.waiting"
        case .blocked: "hud.conversation.status.blocked"
        case .completed: "hud.conversation.status.completed"
        case .failed: "hud.conversation.status.failed"
        case .cancelled: "hud.conversation.status.cancelled"
        }
    }

    private var detailKey: String {
        switch model.phase {
        case .unavailable: "hub.pickleCard.detail.unavailable"
        case .queued, .running: "hub.pickleCard.detail.running"
        case .waitingForInput: "hub.pickleCard.detail.waiting"
        case .blocked: "hub.pickleCard.detail.blocked"
        case .completed: "hub.pickleCard.detail.completed"
        case .failed: "hub.pickleCard.detail.failed"
        case .cancelled: "hub.pickleCard.detail.cancelled"
        }
    }

    /// A finished Pickle can no longer change its notification, so it gets no explanation line.
    private var notifyDetailKey: String? {
        guard model.phase.canStillComplete else { return nil }
        return model.notifiesMacOSOnCompletion ? "hub.pickleCard.notify.detail.on" : "hub.pickleCard.notify.detail.off"
    }

    private var symbolName: String {
        switch model.phase {
        case .unavailable: "questionmark.circle"
        case .queued: "clock"
        case .running: "circle.dotted"
        case .waitingForInput: "questionmark.bubble.fill"
        case .blocked: "exclamationmark.triangle.fill"
        case .completed: "checkmark.circle.fill"
        case .failed: "xmark.octagon.fill"
        case .cancelled: "stop.circle"
        }
    }

    private var tone: Color {
        switch model.phase {
        case .unavailable, .queued, .cancelled: PickyHubTheme.Colors.textTertiary
        case .running: PickyHubTheme.Colors.action
        case .waitingForInput, .blocked: PickyHubTheme.Colors.warning
        case .completed: PickyHubTheme.Colors.success
        case .failed: PickyHubTheme.Colors.danger
        }
    }
}
