//
//  PickyHubInboxDetail.swift
//  Picky
//
//  The right side of the inbox page: the selected item's title, where and when it came from, its body and
//  attachments, the field to write back, and the buttons. Layout follows the approved mockup
//  (build/render-gallery/inbox-proposal-src/InboxMockup.swift); what the buttons do is the page's business.
//

import AppKit
import SwiftUI

struct PickyHubInboxDetail: View {
    struct Actions {
        var markDone: () -> Void
        var markPending: () -> Void
        var remind: (Date) -> Void
        var receiveNow: () -> Void
        var openSource: () -> Void
        var copyLink: () -> Void
        var delete: () -> Void
        var send: () -> Void
        /// Opens another item on the same topic, in its own tab.
        var openItem: (String) -> Void
    }

    let item: PickyInboxItemSummary
    /// Every item on `item`'s topic, `item` included, newest first; just `item` when it has no topic.
    let topicItems: [PickyInboxItemSummary]
    /// The body and attachments, once the Host answered; the summary above them does not wait for it.
    let content: PickyInboxItem?
    let sourceLabel: String
    /// The name the write-back field speaks to.
    let continueTarget: String
    let canOpenSource: Bool
    /// What a meeting's post adds: its live action list and, for a briefing, the auto-record switch. Nil for any other post.
    let meetingPost: PickyHubInboxMeetingPost?
    @Binding var draft: String
    let isSending: Bool
    let sendFailed: Bool
    let actions: Actions

    @State private var isRemindPresented = false
    @State private var isChangeTimePresented = false
    @State private var isTopicPresented = false
    @State private var didCopyLink = false
    @FocusState private var isDraftFocused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                HStack(alignment: .firstTextBaseline, spacing: PickyHubTheme.Spacing.related) {
                    Text(verbatim: item.title)
                        .pickyFont(size: PickyHubTheme.Typography.cardTitle, weight: .semibold)
                        .foregroundColor(PickyHubTheme.Colors.textPrimary)
                        .fixedSize(horizontal: false, vertical: true)
                        .pickyHubSelectableText()
                    if topicItems.count > 1 {
                        Spacer(minLength: 0)
                        topicButton
                    }
                }
                metadata
                autoRecordRow
                seriesRow
            }
            .padding(.bottom, PickyHubTheme.Spacing.field)

            if item.state == .scheduled, let deliverAt = item.deliverAt {
                scheduledBanner(deliverAt)
            }

            Rectangle().fill(PickyHubTheme.Colors.borderSoft).frame(height: 1)

            ScrollView(.vertical, showsIndicators: false) {
                VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
                    if let content {
                        PickyReadingText(markdown: content.body, style: .hubReading)
                            .frame(maxWidth: PickyHubTheme.Layout.readingMaxWidth, alignment: .leading)
                        if PickyHubInboxPresentation.showsNoNewBriefingNote(sourceKind: item.source.kind, canOpenSource: canOpenSource) {
                            Text("hub.inbox.meeting.noNewBriefing")
                                .pickyFont(size: PickyHubTheme.Typography.caption)
                                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                        }
                        if !content.attachments.isEmpty {
                            LazyVGrid(columns: [GridItem(.adaptive(minimum: 170), spacing: PickyHubTheme.Spacing.related, alignment: .leading)], alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                                ForEach(content.attachments) { PickyHubInboxAttachmentChip(attachment: $0) }
                            }
                        }
                    } else {
                        ProgressView().controlSize(.small)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.vertical, PickyHubTheme.Spacing.field)
            }
            .frame(maxHeight: .infinity)

            if item.state != .scheduled {
                continueField
                    .padding(.bottom, PickyHubTheme.Spacing.related)
            }

            actionRow
        }
        .padding(PickyHubTheme.Spacing.cardInset)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    // MARK: - Header

    private var metadata: some View {
        HStack(spacing: 6) {
            Image(systemName: PickyHubInboxPresentation.sourceSymbol(item.source.kind))
                .pickyFont(size: 11, weight: .medium)
                .accessibilityHidden(true)
            Text(verbatim: sourceLabel).lineLimit(1)
            Text(verbatim: "·")
            Text(verbatim: PickyHubInboxPresentation.metadataParts(item).joined(separator: " · "))
                .lineLimit(2)
                .fixedSize(horizontal: false, vertical: true)
            if item.state != .scheduled, let latest = PickyHubInboxPresentation.latestArrived(in: topicItems, otherThan: item.id) {
                Text(verbatim: "·")
                PickyHubInboxInlineLink(title: "hub.inbox.topic.latest") { actions.openItem(latest.id) }
            }
        }
        .pickyFont(size: PickyHubTheme.Typography.caption)
        .foregroundColor(PickyHubTheme.Colors.textTertiary)
    }

    /// "같은 주제 N개 ▾": the items the same source posted with this one's key, wherever each one is.
    private var topicButton: some View {
        PickyHubInboxTopicButton(count: topicItems.count, isPresented: isTopicPresented) { isTopicPresented = true }
            .pickyInstantPopover(isPresented: $isTopicPresented, arrowEdge: .top) {
                PickyHubInboxTopicMenu(items: topicItems, currentID: item.id) { id in
                    isTopicPresented = false
                    if id != item.id { actions.openItem(id) }
                }
            }
    }

    private func scheduledBanner(_ deliverAt: Date) -> some View {
        HStack(spacing: 8) {
            Image(systemName: "clock").pickyFont(size: 12, weight: .semibold).accessibilityHidden(true)
            Text(verbatim: L10n.t("hub.inbox.scheduled.banner", PickyHubInboxPresentation.scheduledTime(deliverAt)))
                .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
            Spacer(minLength: 0)
        }
        .foregroundColor(PickyHubTheme.Colors.action)
        .padding(.horizontal, 12)
        .frame(minHeight: PickyHubTheme.Control.minimumHeight)
        .background(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous).fill(PickyHubTheme.Colors.actionTint))
        .padding(.bottom, PickyHubTheme.Spacing.field)
        .accessibilityElement(children: .combine)
    }

    // MARK: - Writing back

    private var canSend: Bool { !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !isSending }

    private var continueField: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: PickyHubTheme.Spacing.related) {
                TextField(L10n.t("hub.inbox.continue.placeholder", continueTarget), text: $draft)
                    .textFieldStyle(.plain)
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    .focused($isDraftFocused)
                    .onSubmit { if canSend { actions.send() } }
                    .accessibilityLabel(Text(verbatim: L10n.t("hub.inbox.continue.placeholder", continueTarget)))
                Button { actions.send() } label: {
                    Image(systemName: "arrow.up")
                        .pickyFont(size: 11, weight: .semibold)
                        .foregroundColor(canSend ? PickyHubTheme.Colors.textOnAction : PickyHubTheme.Colors.textTertiary)
                        .frame(width: 22, height: 22)
                        .background(Circle().fill(canSend ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.navHighlight))
                }
                .buttonStyle(PickyHubPressStyle())
                .disabled(!canSend)
                .accessibilityLabel(Text(l10n: "hub.inbox.continue.send"))
            }
            .pickyHubInputChrome(isFocused: isDraftFocused)
            if sendFailed {
                PickyHubInlineStatus(tone: .error, message: L10n.t("hub.inbox.continue.failed"))
            }
        }
    }

    // MARK: - Buttons

    /// One row when it fits the pane, two when it does not (the main buttons above, open and the quiet icons below), so the page's
    /// right margin holds at any width.
    @ViewBuilder private var actionRow: some View {
        if item.state == .scheduled {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: PickyHubTheme.Spacing.related) {
                    receiveNowButton
                    changeTimeButton
                    openButton
                    Spacer(minLength: 0)
                    deleteButton
                }
                VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                    HStack(spacing: PickyHubTheme.Spacing.related) { receiveNowButton; changeTimeButton }
                    HStack(spacing: PickyHubTheme.Spacing.related) { openButton; Spacer(minLength: 0); deleteButton }
                }
            }
        } else {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: PickyHubTheme.Spacing.related) {
                    stateButton
                    remindButton
                    openButton
                    Spacer(minLength: 0)
                    linkButton
                    deleteButton
                }
                VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
                    HStack(spacing: PickyHubTheme.Spacing.related) { stateButton; remindButton }
                    HStack(spacing: PickyHubTheme.Spacing.related) { openButton; Spacer(minLength: 0); linkButton; deleteButton }
                }
            }
        }
    }

    /// A briefing's auto-record switch, under the header: the same label and shape as on the meetings page and the calendar popover.
    @ViewBuilder private var autoRecordRow: some View {
        if let meetingPost, meetingPost.offersAutoRecord, item.state != .done {
            HStack(spacing: PickyHubTheme.Spacing.related) {
                Text("hub.inbox.meeting.autoRecord")
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                Toggle("hub.inbox.meeting.autoRecord", isOn: Binding(get: { meetingPost.autoRecord }, set: { meetingPost.setAutoRecord($0) }))
                    .labelsHidden()
                    .toggleStyle(.pickySwitch(.hub))
                    .controlSize(.mini)
                Spacer(minLength: 0)
            }
        }
    }

    /// Under a briefing of a recurring event: the way to stop getting one for every occurrence.
    @ViewBuilder private var seriesRow: some View {
        if let meetingPost, meetingPost.offersSeriesExclusion, item.state != .done {
            HStack(spacing: 6) {
                Image(systemName: "repeat")
                    .pickyFont(size: 11, weight: .medium)
                    .accessibilityHidden(true)
                Text("hub.meetings.series.inboxNote")
                PickyHubInboxInlineLink(title: "hub.meetings.series.exclude", action: meetingPost.excludeSeries)
                Spacer(minLength: 0)
            }
            .pickyFont(size: PickyHubTheme.Typography.caption)
            .foregroundColor(PickyHubTheme.Colors.textTertiary)
        }
    }

    /// The main button while the item still needs handling; a quiet way back once it is handled.
    @ViewBuilder private var stateButton: some View {
        if item.state == .done {
            PickyHubButton(title: "hub.inbox.action.backToRemaining", role: .secondary, systemImage: "arrow.uturn.backward", action: actions.markPending).fixedSize()
        } else {
            PickyHubButton(title: "hub.inbox.action.done", role: .primary, systemImage: "checkmark", action: actions.markDone).fixedSize()
        }
    }

    /// Puts a delivered item back on the schedule, for example when the release it waits for slipped. A briefing is about one
    /// moment, so it has no reminder.
    @ViewBuilder private var remindButton: some View {
        if item.state != .done, meetingPost?.kind != .briefing {
            PickyHubButton(title: "hub.inbox.action.remind", role: .secondary, systemImage: "clock.arrow.circlepath") { isRemindPresented = true }
                .fixedSize()
                .pickyInstantPopover(isPresented: $isRemindPresented, arrowEdge: .top) {
                    PickyHubInboxReminderMenu(
                        title: "hub.inbox.action.remind",
                        onConfirm: { date in
                            isRemindPresented = false
                            actions.remind(date)
                        },
                        onCancel: { isRemindPresented = false }
                    )
                }
        }
    }

    private var receiveNowButton: some View {
        PickyHubButton(title: "hub.inbox.action.receiveNow", role: .secondary, systemImage: "tray.and.arrow.down", action: actions.receiveNow).fixedSize()
    }

    private var changeTimeButton: some View {
        PickyHubButton(title: "hub.inbox.action.changeTime", role: .secondary, systemImage: "clock.arrow.circlepath") { isChangeTimePresented = true }
            .fixedSize()
            .pickyInstantPopover(isPresented: $isChangeTimePresented, arrowEdge: .top) {
                PickyHubInboxReminderMenu(
                    title: "hub.inbox.action.changeTime",
                    initial: item.deliverAt,
                    onConfirm: { date in
                        isChangeTimePresented = false
                        actions.remind(date)
                    },
                    onCancel: { isChangeTimePresented = false }
                )
            }
    }

    @ViewBuilder private var openButton: some View {
        if let title = PickyHubInboxPresentation.openTitleKey(item.source.kind),
           PickyHubInboxPresentation.offersOpenButton(sourceKind: item.source.kind, canOpenSource: canOpenSource) {
            PickyHubButton(title: title.key, role: .secondary, systemImage: "arrow.up.right", isEnabled: canOpenSource, action: actions.openSource).fixedSize()
        }
    }

    private var linkButton: some View {
        PickyHubInboxQuietIconButton(
            title: L10n.t("hub.inbox.action.copyLink"),
            systemImage: didCopyLink ? "checkmark" : "link"
        ) {
            actions.copyLink()
            didCopyLink = true
            Task { @MainActor in
                try? await Task.sleep(for: .seconds(1.5))
                didCopyLink = false
            }
        }
    }

    private var deleteButton: some View {
        PickyHubInboxQuietIconButton(title: L10n.t("hub.inbox.action.delete"), systemImage: "trash", action: actions.delete)
    }
}

/// The quiet menu button beside the title of an item on a topic.
private struct PickyHubInboxTopicButton: View {
    let count: Int
    let isPresented: Bool
    let action: () -> Void
    @State private var isHovering = false
    @FocusState private var isFocused: Bool

    var body: some View {
        Button(action: action) {
            HStack(spacing: 4) {
                Text(verbatim: L10n.t("hub.inbox.topic.menu", count))
                    .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .medium)
                    .monospacedDigit()
                Image(systemName: "chevron.down")
                    .pickyFont(size: 9, weight: .semibold)
                    .accessibilityHidden(true)
            }
            .foregroundColor(isHovering || isPresented ? PickyHubTheme.Colors.textPrimary : PickyHubTheme.Colors.textSecondary)
            .padding(.horizontal, PickyHubTheme.Control.horizontalInset)
            .frame(minHeight: PickyHubTheme.Control.minimumHeight)
            .background(
                RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous)
                    .fill(isHovering || isPresented ? PickyHubTheme.Colors.navHighlight : Color.clear)
            )
            .contentShape(RoundedRectangle(cornerRadius: PickyHubTheme.Radius.control, style: .continuous))
        }
        .buttonStyle(.plain)
        .focused($isFocused)
        .pickyHubFocusRing(isFocused: isFocused, cornerRadius: PickyHubTheme.Radius.control)
        .onHover { isHovering = $0 }
        .fixedSize()
    }
}

/// A link that sits inside the caption-sized metadata line, where `PickyHubTextLink`'s body size would not fit.
private struct PickyHubInboxInlineLink: View {
    let title: PickyL10nKey
    let action: () -> Void
    @State private var isHovering = false

    var body: some View {
        Button(action: action) {
            Text(l10n: title)
                .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                .foregroundColor(PickyHubTheme.Colors.action)
                .underline(isHovering)
        }
        .buttonStyle(.plain)
        .onHover { isHovering = $0 }
        .fixedSize()
    }
}
