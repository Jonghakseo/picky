//
//  PickyScheduledMessagesPresentation.swift
//  Picky
//
//  Pure projection for the "scheduled messages" surface above the composer.
//  Two sources feed it: queued follow-ups (delivered when the current reply
//  ends) and delayed-action timed messages. Design: build/render-gallery
//  /steer-followup/11-scheduled-collapsed, 12-scheduled-expanded.
//

import Foundation

/// One row in the scheduled surface. `followUp` rows are addressed by
/// `PickyQueueItem.id`, `timed` rows by `PickyScheduledMessage.id`.
struct PickyScheduledMessageRow: Identifiable, Equatable {
    enum Kind: String, Codable {
        case followUp
        case timed
        /// A session-scoped Cron run. Read-only here: Cron owns the job, the
        /// Hub calendar shows it.
        case cron
        /// A queued input a stop set aside, with any screen images. It
        /// waits for the user; the per-item queue commands address it.
        case held
    }

    let id: String
    let kind: Kind
    /// The message as it is sent and edited. A Cron row's job name.
    let text: String
    /// What the row shows: `text` without the image paths attached to it, which the row draws as thumbnails.
    let displayText: String
    /// The images the message will send. None for a Cron row.
    let images: PickyScheduledRowImages
    /// Absolute send time. `nil` for follow-ups, which have no clock.
    let dueAt: Date?
    /// Trailing note: how many images a message sends, a Cron job's repeat rule or "한 번만 실행".
    var meta: String? = nil
    /// False for a queue entry an older daemon sent without an id: it can be
    /// listed, but no per-item command can address it, so it shows no toolbar.
    let isActionable: Bool

    init(
        id: String,
        kind: Kind,
        text: String,
        dueAt: Date?,
        meta: String? = nil,
        isActionable: Bool = true,
        screenContext: PickyScreenContextAttachment? = nil,
        attachedImagesCount: Int? = nil
    ) {
        self.id = id
        self.kind = kind
        self.text = text
        self.dueAt = dueAt
        self.isActionable = isActionable
        // A Cron row's text is the job's name, not a message.
        guard kind != .cron else {
            displayText = text
            images = .none
            self.meta = meta
            return
        }
        let attached = PickyAttachedImagePaths(text)
        displayText = attached.displayText
        images = PickyScheduledRowImages(attached: attached, screenContext: screenContext, attachedImagesCount: attachedImagesCount)
        self.meta = meta ?? images.note
    }
}

struct PickyScheduledMessageGroup: Identifiable, Equatable {
    let id: String
    /// Relative, coarse heading: "이번 응답이 끝나면", "5분 후", "2일 후".
    let title: String
    /// Absolute send time, shown next to the heading. `nil` for follow-ups.
    let detail: String?
    let rows: [PickyScheduledMessageRow]
}

struct PickyScheduledMessagesPresentation: Equatable {
    let groups: [PickyScheduledMessageGroup]

    /// Follow-ups keep queue order; timed messages are grouped by the minute
    /// they are due so "send both of these in 5 minutes" reads as one block.
    /// `pendingFollowUps` are follow-ups just sent from the composer that agentd
    /// has not queued yet. They list after the queue and take no per-item action.
    /// `heldInputs` come first: nothing sends them until the user picks one.
    init(
        heldInputs: [PickyHeldInput] = [],
        followUps: [PickyQueueItem],
        pendingFollowUps: [PickyComposerOptimisticMessage] = [],
        scheduledMessages: [PickyScheduledMessage],
        cronSchedules: [PickyCronSessionSchedule] = [],
        now: Date = Date(),
        calendar: Calendar = .current,
        locale: Locale = LocaleManager.nonisolatedEffectiveLocale
    ) {
        var groups: [PickyScheduledMessageGroup] = []
        if !heldInputs.isEmpty {
            groups.append(
                PickyScheduledMessageGroup(
                    id: "held",
                    title: L10n.t("hud.scheduled.group.held"),
                    detail: nil,
                    rows: heldInputs.map { held in
                        PickyScheduledMessageRow(
                            id: held.id,
                            kind: .held,
                            text: held.text,
                            dueAt: nil,
                            screenContext: held.screenContext,
                            attachedImagesCount: held.attachedImagesCount
                        )
                    }
                )
            )
        }
        if !followUps.isEmpty || !pendingFollowUps.isEmpty {
            let queuedRows = followUps.enumerated().map { index, item in
                PickyScheduledMessageRow(
                    id: item.id ?? "follow-up-\(index)",
                    kind: .followUp,
                    text: item.userFacingText,
                    dueAt: nil,
                    isActionable: item.id != nil,
                    screenContext: item.screenContext,
                    attachedImagesCount: item.attachedImagesCount
                )
            }
            let pendingRows = pendingFollowUps.map {
                PickyScheduledMessageRow(
                    id: "optimistic-\($0.id.uuidString)",
                    kind: .followUp,
                    text: $0.text,
                    dueAt: nil,
                    isActionable: false
                )
            }
            groups.append(
                PickyScheduledMessageGroup(
                    id: "follow-up",
                    title: L10n.t("hud.scheduled.group.afterCurrentReply"),
                    detail: nil,
                    rows: queuedRows + pendingRows
                )
            )
        }

        // Timed messages and Cron runs share minute buckets: from the user's
        // side both are input that reaches this Pickle at that time.
        var timedRows: [(dueAt: Date, row: PickyScheduledMessageRow)] = scheduledMessages.map {
            ($0.dueAt, PickyScheduledMessageRow(id: $0.id, kind: .timed, text: $0.text, dueAt: $0.dueAt))
        }
        timedRows += cronSchedules.map {
            ($0.nextRunAt, PickyScheduledMessageRow(
                id: "cron:" + $0.id, kind: .cron, text: $0.name, dueAt: $0.nextRunAt, meta: $0.scheduleText
            ))
        }
        var bucketOrder: [Date] = []
        var buckets: [Date: [(dueAt: Date, row: PickyScheduledMessageRow)]] = [:]
        for entry in timedRows.sorted(by: { $0.dueAt < $1.dueAt }) {
            let minute = Self.minuteBucket(entry.dueAt, calendar: calendar)
            if buckets[minute] == nil {
                buckets[minute] = []
                bucketOrder.append(minute)
            }
            buckets[minute]?.append(entry)
        }
        for minute in bucketOrder {
            let entries = buckets[minute] ?? []
            guard let first = entries.first else { continue }
            groups.append(
                PickyScheduledMessageGroup(
                    id: "timed-\(minute.timeIntervalSince1970)",
                    title: Self.relativeTitle(from: now, to: first.dueAt),
                    detail: Self.absoluteDetail(for: first.dueAt, now: now, calendar: calendar, locale: locale),
                    rows: entries.map(\.row)
                )
            )
        }
        self.groups = groups
    }

    init(groups: [PickyScheduledMessageGroup]) {
        self.groups = groups
    }

    static let empty = PickyScheduledMessagesPresentation(groups: [])

    /// The composer's scheduled panel: agentd's queued follow-ups, the follow-ups this
    /// composer just sent that agentd has not taken over yet, and timed messages.
    @MainActor static func composer(
        _ session: PickyConversationComposerProjection,
        optimisticFollowUps: [PickyComposerOptimisticMessage],
        cronSchedules: [PickyCronSessionSchedule] = []
    ) -> PickyScheduledMessagesPresentation {
        let followUps = session.visibleQueue.followUps
        let scheduledMessages = session.scheduledMessages
        let heldInputs = session.heldInputs
        let pendingFollowUps = optimisticFollowUps.isEmpty ? [] : PickyComposerOptimisticMessageVisibility.visible(
            optimisticFollowUps,
            committedUserMessages: session.messageContext.submittedUserMessages,
            queuedInputs: session.queuedSteers + session.queuedFollowUps
        )
        // The composer re-renders on every keystroke; with nothing pending there is
        // no locale, calendar, or relative-time work worth doing on that path.
        guard !heldInputs.isEmpty || !followUps.isEmpty || !pendingFollowUps.isEmpty || !scheduledMessages.isEmpty || !cronSchedules.isEmpty
        else { return .empty }
        return PickyScheduledMessagesPresentation(
            heldInputs: heldInputs,
            followUps: followUps,
            pendingFollowUps: pendingFollowUps,
            scheduledMessages: scheduledMessages,
            cronSchedules: cronSchedules,
            now: currentMinute()
        )
    }

    /// `now` truncated to the minute. Group headings are minute-coarse anyway, so
    /// this keeps the presentation equal between keystrokes instead of producing a
    /// new value (and a new diff) on every render.
    static func currentMinute(_ date: Date = Date(), calendar: Calendar = .current) -> Date {
        minuteBucket(date, calendar: calendar)
    }

    var totalCount: Int { groups.reduce(0) { $0 + $1.rows.count } }
    var isVisible: Bool { totalCount > 0 }
    var rows: [PickyScheduledMessageRow] { groups.flatMap(\.rows) }

    private var includesCron: Bool { rows.contains { $0.kind == .cron } }

    /// Held inputs wait for the user, so the collapsed line names them first.
    var heldCount: Int { rows.filter { $0.kind == .held }.count }
    private var scheduledCount: Int { totalCount - heldCount }

    /// Collapsed line: always one line, whatever the count. Once Cron runs are
    /// in the list it is no longer only messages, so the label drops the noun.
    var summaryText: String {
        if heldCount > 0 { return L10n.t("hud.scheduled.summary.held", Int64(heldCount)) }
        return L10n.t(includesCron ? "hud.scheduled.summary.withRuns" : "hud.scheduled.summary", Int64(totalCount))
    }

    /// Pause while something waits for the user, a clock when every row is a
    /// Cron run, the scheduled-message mark otherwise.
    var symbolName: String {
        if heldCount > 0 { return "pause.circle" }
        return rows.allSatisfy { $0.kind == .cron } ? "clock" : "calendar.badge.clock"
    }

    /// The first group that goes out by itself; held inputs never do.
    var nextGroupTitle: String? { groups.first { $0.id != "held" }?.title }

    var nextText: String? {
        if heldCount > 0 {
            return scheduledCount > 0 ? L10n.t("hud.scheduled.summary.alsoScheduled", Int64(scheduledCount)) : nil
        }
        return nextGroupTitle.map { L10n.t("hud.scheduled.summary.next", $0) }
    }

    var accessibilityValue: String {
        if heldCount > 0 { return [summaryText, nextText].compactMap { $0 }.joined(separator: " ") }
        guard let nextGroupTitle else { return summaryText }
        return L10n.t("hud.scheduled.summary.accessibilityValue", Int64(totalCount), nextGroupTitle)
    }

    func row(id: String) -> PickyScheduledMessageRow? {
        rows.first { $0.id == id }
    }

    private static func minuteBucket(_ date: Date, calendar: Calendar) -> Date {
        let components = calendar.dateComponents([.year, .month, .day, .hour, .minute], from: date)
        return calendar.date(from: components) ?? date
    }

    /// Coarse single-unit relative heading. Anything under a minute reads as
    /// "soon" rather than a second count that is stale by the time it renders.
    static func relativeTitle(from now: Date, to dueAt: Date) -> String {
        let seconds = dueAt.timeIntervalSince(now)
        guard seconds >= 60 else { return L10n.t("hud.scheduled.relative.soon") }
        let minutes = Int(seconds / 60)
        if minutes < 60 { return L10n.t("hud.scheduled.relative.minutes", Int64(minutes)) }
        let hours = minutes / 60
        if hours < 24 { return L10n.t("hud.scheduled.relative.hours", Int64(hours)) }
        return L10n.t("hud.scheduled.relative.days", Int64(hours / 24))
    }

    /// Time only on the same day, date plus weekday otherwise.
    static func absoluteDetail(
        for dueAt: Date,
        now: Date,
        calendar: Calendar = .current,
        locale: Locale = LocaleManager.nonisolatedEffectiveLocale
    ) -> String {
        // Written in the calendar's time zone, the same one that decides whether it is the same day.
        let time = dueAt.formatted(
            Date.FormatStyle(date: .omitted, time: .shortened, locale: locale, calendar: calendar, timeZone: calendar.timeZone)
        )
        guard !calendar.isDate(dueAt, inSameDayAs: now) else { return time }
        // Month/day/weekday only: the year never helps for a send time the user
        // just picked, and it pushes the row into truncation.
        let day = dueAt.formatted(
            Date.FormatStyle(locale: locale, calendar: calendar, timeZone: calendar.timeZone)
                .month(.abbreviated).day().weekday(.abbreviated)
        )
        return "\(day) \(time)"
    }
}
