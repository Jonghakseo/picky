//
//  PickyHubInboxPresentation.swift
//  Picky
//
//  What the inbox page says about an item: who it came from, when, and what the buttons beside it are called.
//  Pure functions over the Host's summary, so the wording is checked without a view.
//

import Foundation

enum PickyHubInboxPresentation {
    // MARK: - Source

    static func sourceSymbol(_ kind: PickyInboxSourceKind) -> String {
        switch kind {
        case .main: "bubble.left"
        case .task: "checklist"
        case .pickle: "bubble.left.and.text.bubble.right"
        case .cron: "calendar"
        case .cli: "terminal"
        case .meeting: "waveform"
        case .remote: "antenna.radiowaves.left.and.right"
        case .unknown: "tray"
        }
    }

    /// "Picky", "피클 · 결제 모듈 리팩터", "명령줄 · deploy-bot", "원격 접속 · Galaxy Fold". The label is what the source called
    /// itself (a paired device's name for `remote`), so it is shown as is.
    static func sourceLabel(_ source: PickyInboxSource, mainAgentName: String) -> String {
        let trimmed = source.label?.trimmingCharacters(in: .whitespacesAndNewlines)
        let label = trimmed?.isEmpty == false ? trimmed : nil
        let kindName: String
        switch source.kind {
        case .main, .unknown: return label ?? mainAgentName
        case .task: kindName = L10n.t("hub.inbox.source.task", mainAgentName)
        case .pickle: kindName = L10n.t("hub.inbox.source.pickle")
        case .cron: kindName = L10n.t("hub.inbox.source.cron")
        case .cli: kindName = L10n.t("hub.inbox.source.cli")
        case .remote: kindName = L10n.t("hub.inbox.source.remote")
        // The post's title already names the meeting, so the source says only what kind of post it is.
        case .meeting: return L10n.t("hub.inbox.source.meeting")
        }
        guard let label else { return kindName }
        return "\(kindName) · \(label)"
    }

    /// The button that goes back to where the item came from. An item from outside Picky has nowhere to go back to.
    static func openTitleKey(_ kind: PickyInboxSourceKind) -> PickyL10nKey? {
        switch kind {
        case .main: "hub.inbox.open.main"
        case .task: "hub.inbox.open.task"
        case .pickle: "hub.inbox.open.pickle"
        case .cron: "hub.inbox.open.cron"
        case .cli, .remote, .unknown: nil
        case .meeting: "hub.inbox.open.meeting"
        }
    }

    // MARK: - List row

    /// What the list's check button, its menu, and the E key do with an item: a handled one goes back to the remaining tab;
    /// any other is handled, a scheduled one too (it comes in handled instead of arriving later).
    enum RowStateAction: Equatable {
        case markDone, markPending

        var titleKey: PickyL10nKey {
            switch self {
            case .markDone: "hub.inbox.action.done"
            case .markPending: "hub.inbox.action.backToRemaining"
            }
        }

        var systemImage: String {
            switch self {
            case .markDone: "checkmark"
            case .markPending: "arrow.uturn.backward"
            }
        }
    }

    static func rowStateAction(_ state: PickyInboxItemState) -> RowStateAction {
        state == .done ? .markPending : .markDone
    }

    /// The row the arrow keys move to: the next or previous one, the first when none is open, nothing past either end.
    static func adjacentID(in ids: [String], from current: String?, down: Bool) -> String? {
        guard let current, let index = ids.firstIndex(of: current) else { return down ? ids.first : ids.last }
        let next = down ? index + 1 : index - 1
        return ids.indices.contains(next) ? ids[next] : nil
    }

    // MARK: - Meeting posts

    /// What a meeting post says about its meeting. Meetings post only their briefing; notes stay with the meeting. `other` is
    /// a post the meeting no longer names, such as the briefing of a meeting that was planned again.
    enum MeetingPostKind: Equatable {
        case briefing
        case other
    }

    /// A post is the meeting's briefing when the meeting names it so.
    static func meetingPostKind(of item: PickyInboxItemSummary, meeting: PickyMeetingSummary?) -> MeetingPostKind {
        meeting?.briefingItemId == item.id ? .briefing : .other
    }

    /// A meeting's post whose meeting Picky no longer has: the meeting was planned again (the old record goes with it) or deleted. The
    /// button that opened it would be disabled, so it is not drawn; the post says a new briefing will come instead.
    static func offersOpenButton(sourceKind: PickyInboxSourceKind, canOpenSource: Bool) -> Bool {
        sourceKind != .meeting || canOpenSource
    }

    static func showsNoNewBriefingNote(sourceKind: PickyInboxSourceKind, canOpenSource: Bool) -> Bool {
        sourceKind == .meeting && !canOpenSource
    }

    /// "회의 브리핑 · 오후 1:00 시작": the source line of a meeting's briefing. Any other meeting post, or one whose meeting is not in
    /// the list (not loaded yet, or deleted), says just "회의".
    static func meetingSourceLabel(item: PickyInboxItemSummary, meeting: PickyMeetingSummary?, calendar: Calendar = .current, locale: Locale = LocaleManager.nonisolatedEffectiveLocale) -> String {
        guard let meeting else { return L10n.t("hub.inbox.source.meeting") }
        switch meetingPostKind(of: item, meeting: meeting) {
        case .briefing:
            guard let start = meeting.event?.start else { return L10n.t("hub.inbox.source.meeting.briefing") }
            let time = start.formatted(Date.FormatStyle(date: .omitted, time: .shortened, locale: locale, calendar: calendar, timeZone: calendar.timeZone))
            return L10n.t("hub.inbox.source.meeting.briefing.time", time)
        case .other:
            return L10n.t("hub.inbox.source.meeting")
        }
    }

    // MARK: - Times

    /// Today and yesterday by name, the weekday within the last week, then the date.
    static func relativeTime(_ date: Date, now: Date = Date(), calendar: Calendar = .current, locale: Locale = LocaleManager.nonisolatedEffectiveLocale) -> String {
        let time = date.formatted(Date.FormatStyle(date: .omitted, time: .shortened, locale: locale, calendar: calendar, timeZone: calendar.timeZone))
        if calendar.isDate(date, inSameDayAs: now) { return L10n.t("hub.inbox.time.today", time) }
        if let yesterday = calendar.date(byAdding: .day, value: -1, to: now), calendar.isDate(date, inSameDayAs: yesterday) {
            return L10n.t("hub.inbox.time.yesterday", time)
        }
        if let weekAgo = calendar.date(byAdding: .day, value: -6, to: calendar.startOfDay(for: now)), date >= weekAgo, date <= now {
            let weekday = date.formatted(Date.FormatStyle(locale: locale, calendar: calendar, timeZone: calendar.timeZone).weekday(.wide))
            return "\(weekday) \(time)"
        }
        let sameYear = calendar.isDate(date, equalTo: now, toGranularity: .year)
        let style = Date.FormatStyle(locale: locale, calendar: calendar, timeZone: calendar.timeZone)
        return date.formatted(sameYear ? style.month().day() : style.year().month().day())
    }

    /// "11월 11일 (화) 오후 3:30": when a scheduled item arrives.
    static func scheduledTime(_ date: Date, calendar: Calendar = .current, locale: Locale = LocaleManager.nonisolatedEffectiveLocale) -> String {
        date.formatted(Date.FormatStyle(locale: locale, calendar: calendar, timeZone: calendar.timeZone).month().day().weekday(.abbreviated).hour().minute())
    }

    /// The time the row shows: when a scheduled item arrives, otherwise when the item arrived.
    static func rowTime(_ item: PickyInboxItemSummary, now: Date = Date(), calendar: Calendar = .current, locale: Locale = LocaleManager.nonisolatedEffectiveLocale) -> String {
        if item.state == .scheduled, let deliverAt = item.deliverAt { return scheduledTime(deliverAt, calendar: calendar, locale: locale) }
        return relativeTime(arrivedAt(item), now: now, calendar: calendar, locale: locale)
    }

    static func arrivedAt(_ item: PickyInboxItemSummary) -> Date { item.deliveredAt ?? item.createdAt }

    /// The scheduled item that arrives first, for the empty 남은 것 tab. Items without a time come last.
    static func nextArrival(_ items: [PickyInboxItemSummary]) -> PickyInboxItemSummary? {
        items.filter { $0.state == .scheduled }
            .min { ($0.deliverAt ?? .distantFuture) < ($1.deliverAt ?? .distantFuture) }
    }

    /// A scheduled item that came in later than it was meant to, because the Mac slept or Picky was off.
    private static let lateArrivalThreshold: TimeInterval = 120

    /// The parts of the detail's metadata line after the source: when, how often it was updated, and its schedule.
    static func metadataParts(_ item: PickyInboxItemSummary, now: Date = Date(), calendar: Calendar = .current, locale: Locale = LocaleManager.nonisolatedEffectiveLocale) -> [String] {
        let created = relativeTime(item.createdAt, now: now, calendar: calendar, locale: locale)
        var parts: [String]
        if item.state == .scheduled {
            parts = [L10n.t("hub.inbox.meta.scheduled", created)]
        } else {
            parts = [relativeTime(arrivedAt(item), now: now, calendar: calendar, locale: locale)]
            if item.deliverAt != nil, item.deliveredAt != nil { parts.append(L10n.t("hub.inbox.meta.scheduled", created)) }
            if let deliverAt = item.deliverAt, let deliveredAt = item.deliveredAt, deliveredAt.timeIntervalSince(deliverAt) > lateArrivalThreshold {
                parts.append(L10n.t("hub.inbox.meta.due", scheduledTime(deliverAt, calendar: calendar, locale: locale)))
            }
        }
        if item.updates > 0 { parts.append(L10n.t("hub.inbox.meta.updated", item.updates)) }
        return parts
    }

    static func sizeText(_ bytes: Int) -> String {
        ByteCountFormatter.string(fromByteCount: Int64(bytes), countStyle: .file)
    }

    // MARK: - Topic

    /// Items a source posted with the same key: every one shows by itself in its own tab, and the detail lists them together.
    /// `item` included, newest first (one still scheduled on top). Just `item` when it was posted without a key.
    static func topicItems(of item: PickyInboxItemSummary, in items: [PickyInboxItemSummary]) -> [PickyInboxItemSummary] {
        guard let topic = item.topic else { return [item] }
        return items.filter { $0.topic == topic }.sorted { topicDate($0) > topicDate($1) }
    }

    /// The newest item on the topic that arrived, when the open one is not it: the detail offers a way to it.
    static func latestArrived(in topicItems: [PickyInboxItemSummary], otherThan id: String) -> PickyInboxItemSummary? {
        guard let latest = topicItems.filter({ $0.state != .scheduled }).max(by: { arrivedAt($0) < arrivedAt($1) }),
              latest.id != id else { return nil }
        return latest
    }

    /// The time a topic menu row shows: the time of day for today, otherwise the date (with the year when it is not this year).
    static func topicRowTime(_ item: PickyInboxItemSummary, now: Date = Date(), calendar: Calendar = .current, locale: Locale = LocaleManager.nonisolatedEffectiveLocale) -> String {
        let date = topicDate(item)
        let style = Date.FormatStyle(locale: locale, calendar: calendar, timeZone: calendar.timeZone)
        if calendar.isDate(date, inSameDayAs: now) { return date.formatted(style.hour().minute()) }
        return date.formatted(calendar.isDate(date, equalTo: now, toGranularity: .year) ? style.month().day() : style.year().month().day())
    }

    /// When an item arrived, or when a scheduled one will.
    private static func topicDate(_ item: PickyInboxItemSummary) -> Date { item.deliveredAt ?? item.deliverAt ?? item.createdAt }

    // MARK: - Reminding again

    /// Presets spaced for mail, which comes back far less often than a message is scheduled: tomorrow, three days, and a
    /// week from now at the current time, each with its date and time, then the composer's "Custom time".
    static let reminderPresetDays = [1, 3, 7]
    static let reminderPresetTitles = ["hub.inbox.remind.tomorrowSameTime", "hub.inbox.remind.inThreeDays", "hub.inbox.remind.inOneWeek"]

    /// A preset's arrival time, in whole minutes so a row's time is the time it arrives. The list's menu, which shows no time
    /// beside its rows, measures it when a row is picked.
    static func reminderPresetDate(days: Int, now: Date = Date(), calendar: Calendar = .current) -> Date? {
        let start = Date(timeIntervalSinceReferenceDate: (now.timeIntervalSinceReferenceDate / 60).rounded(.down) * 60)
        return calendar.date(byAdding: .day, value: days, to: start)
    }

    static func reminderOptions(
        now: Date = Date(),
        calendar: Calendar = .current,
        locale: Locale = LocaleManager.nonisolatedEffectiveLocale
    ) -> [PickySendTimingOption] {
        var options: [PickySendTimingOption] = zip(reminderPresetDays, reminderPresetTitles).compactMap { days, title in
            guard let date = reminderPresetDate(days: days, now: now, calendar: calendar) else { return nil }
            return PickySendTimingOption(
                timing: .at(date),
                title: L10n.t(title),
                detail: PickyScheduledMessagesPresentation.absoluteDetail(for: date, now: now, calendar: calendar, locale: locale),
                isEnabled: true
            )
        }
        options.append(PickySendTimingOption(timing: .custom, title: L10n.t("hud.composer.sendTiming.custom"), detail: nil, isEnabled: true))
        return options
    }

    /// The arrival time a picked row stands for, measured when it is picked; nil for rows that pick no time.
    static func reminderDate(for timing: PickySendTiming, now: Date = Date()) -> Date? {
        switch timing {
        case .delay(let seconds): now.addingTimeInterval(TimeInterval(seconds))
        case .at(let date): date
        case .afterCurrentReply, .custom: nil
        }
    }

    /// "Custom time" opens on `initial` when it is still ahead (changing a scheduled item's time), otherwise on the next
    /// full hour as the composer does. The month grid stops at the Host's limit.
    static func customReminderDraft(
        initial: Date?,
        now: Date = Date(),
        calendar: Calendar = .current,
        locale: Locale = LocaleManager.nonisolatedEffectiveLocale
    ) -> PickyCustomSendTimeDraft {
        var draft = PickyCustomSendTimePolicy.makeDraft(now: now, calendar: calendar, locale: locale)
        if let initial, initial > now {
            let day = calendar.startOfDay(for: initial)
            draft.day = day
            draft.timeText = PickyCustomSendTimePolicy.timeText(for: initial, calendar: calendar, locale: locale)
            draft.displayedMonth = PickyCustomSendTimePolicy.startOfMonth(for: day, calendar: calendar)
        }
        draft.maxDaysAhead = maxReminderDays
        return draft
    }

    /// The Host accepts an arrival time up to 90 days ahead (docs/inbox-plan.md 4.1).
    static let maxReminderDays = 90
}
