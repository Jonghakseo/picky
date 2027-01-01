//
//  PickyHubCronRecoveryViews.swift
//  Picky
//
//  The calendar's views for Cron jobs that cannot run: the problem block in the
//  occurrence detail and its actions (`PickyCronJobRecoveryActions`). The jobs lane
//  lists such jobs first, in red, and opens this detail.
//

import SwiftUI

enum PickyCronBlockerPresentation {
    static func reason(_ blocker: PickyCronJobBlocker) -> String {
        switch blocker.reason {
        case .missingFolder: L10n.t("hub.calendar.blocked.missingFolder")
        case .failingGuard: L10n.t("hub.calendar.blocked.failingGuard")
        }
    }

    static func short(_ blocker: PickyCronJobBlocker) -> String {
        let reason = blocker.reason == .missingFolder
            ? L10n.t("hub.calendar.blocked.short.missingFolder") : L10n.t("hub.calendar.blocked.short.failingGuard")
        return blocker.streak > 0 ? reason + " · " + L10n.t("hub.calendar.blocked.streakCount", Int64(blocker.streak)) : reason
    }

    /// "Since 10/28 1:10 PM · 311 in a row", or nil when Cron kept no count.
    static func streak(_ blocker: PickyCronJobBlocker) -> String? {
        guard blocker.streak > 0 else { return nil }
        guard let since = blocker.since else { return L10n.t("hub.calendar.blocked.streakCount", Int64(blocker.streak)) }
        return L10n.t("hub.calendar.blocked.streak", time(since), Int64(blocker.streak))
    }

    static func time(_ date: Date) -> String {
        date.formatted(.dateTime.month().day().hour().minute().locale(LocaleManager.nonisolatedEffectiveLocale))
    }
}

/// The problem block at the top of a blocked job's occurrence detail.
struct PickyHubCronBlockerDetail: View {
    let job: PickyCronJobPresentation
    let blocker: PickyCronJobBlocker
    let recovery: PickyCronJobRecoveryActions?

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
            HStack(spacing: PickyHubTheme.Spacing.related) {
                Image(systemName: "exclamationmark.triangle.fill")
                    .foregroundColor(PickyHubTheme.Colors.danger)
                    .accessibilityHidden(true)
                Text(PickyCronBlockerPresentation.reason(blocker))
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.danger)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let summary = summary {
                Text(summary)
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            switch blocker.reason {
            case .missingFolder:
                if let cwd = blocker.cwd { field(L10n.t("hub.calendar.blocked.folder"), cwd, badge: L10n.t("hub.calendar.blocked.missingBadge")) }
                hint(L10n.t("hub.calendar.blocked.folderHint"))
            case .failingGuard:
                if let error = blocker.lastError { field(L10n.t("hub.calendar.blocked.error"), PickyErrorText.display(error), badge: nil) }
                if let command = blocker.guardCommand { field(L10n.t("hub.calendar.blocked.command"), command, badge: nil) }
                hint(L10n.t("hub.calendar.blocked.guardHint"))
            }
            if recovery != nil {
                PickyHubCronRecoveryButtons(job: job, recovery: recovery)
                PickyHubCronRecoveryNote(state: recovery?.state(for: job))
                hint(L10n.t("hub.calendar.blocked.askHint", recovery?.agentName ?? ""))
            }
        }
        .padding(PickyHubTheme.Spacing.field)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous).fill(PickyHubTheme.Colors.dangerTint))
        .overlay(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous)
            .stroke(PickyHubTheme.Colors.danger.opacity(0.35), lineWidth: 1))
    }

    private var summary: String? {
        var parts = [PickyCronBlockerPresentation.streak(blocker)].compactMap { $0 }
        if let checked = blocker.lastCheck { parts.append(L10n.t("hub.calendar.blocked.lastCheck", PickyCronBlockerPresentation.time(checked))) }
        if job.lastRunAt == nil, job.executions.isEmpty { parts.append(L10n.t("hub.calendar.blocked.noRuns")) }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    private func hint(_ text: String) -> some View {
        Text(text)
            .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
            .foregroundColor(PickyHubTheme.Colors.textTertiary)
            .fixedSize(horizontal: false, vertical: true)
    }

    private func field(_ title: String, _ value: String, badge: String?) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: PickyHubTheme.Spacing.related) {
            Text(title)
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .frame(width: 64, alignment: .leading)
            Text(value)
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .regular)
                .monospaced()
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
            if let badge {
                Text(badge)
                    .pickyFont(size: 11, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.danger)
                    .padding(.horizontal, 6).padding(.vertical, 1)
                    .background(Capsule().stroke(PickyHubTheme.Colors.danger.opacity(0.5)))
                    .fixedSize()
            }
        }
        .accessibilityElement(children: .combine)
    }
}

/// Ask, recreate the folder (only when it is missing), and delete.
struct PickyHubCronRecoveryButtons: View {
    let job: PickyCronJobPresentation
    let recovery: PickyCronJobRecoveryActions?

    var body: some View {
        if let recovery {
            let working = recovery.state(for: job) == .working
            let folderCreated: Bool = { if case .folderCreated = recovery.state(for: job) { return true }; return false }()
            ViewThatFits(in: .horizontal) {
                HStack(spacing: PickyHubTheme.Spacing.related) { buttons(recovery, working: working, folderCreated: folderCreated) }
                VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) { buttons(recovery, working: working, folderCreated: folderCreated) }
            }
        }
    }

    @ViewBuilder
    private func buttons(_ recovery: PickyCronJobRecoveryActions, working: Bool, folderCreated: Bool) -> some View {
        PickyHubButton(title: L10n.t("hub.calendar.blocked.ask", recovery.agentName), role: .secondary,
                       systemImage: "bubble.left.and.text.bubble.right", isEnabled: !working, titleIsLiteral: true) {
            recovery.ask(job)
        }
        .fixedSize()
        if job.blocker?.reason == .missingFolder, !folderCreated {
            PickyHubButton(title: L10n.t("hub.calendar.blocked.createFolder"), role: .secondary,
                           systemImage: "folder.badge.plus", isEnabled: !working, titleIsLiteral: true) {
                recovery.createFolder(job)
            }
            .fixedSize()
        }
        PickyHubButton(title: L10n.t("hub.calendar.blocked.delete"), role: .danger,
                       systemImage: "trash", isBusy: working, titleIsLiteral: true) {
            recovery.delete(job)
        }
        .fixedSize()
    }
}

struct PickyHubCronRecoveryNote: View {
    let state: PickyCronJobRecoveryState?
    var body: some View {
        switch state {
        case .folderCreated:
            PickyHubInlineStatus(tone: .success, message: L10n.t("hub.calendar.blocked.folderCreated"))
        case .failed(let message):
            PickyHubInlineStatus(tone: .error, message: message)
        case .working, nil:
            EmptyView()
        }
    }
}
