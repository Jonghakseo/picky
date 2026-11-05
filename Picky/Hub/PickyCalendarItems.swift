import Foundation

/// A meeting or a calendar event on the Hub calendar, beside the scheduled jobs. Jobs keep their own model
/// (`PickyCronCalendarOccurrence`); the calendar draws both.
struct PickyCalendarItem: Identifiable, Equatable {
    enum Kind: Equatable {
        /// A meeting Picky planned (from the calendar sync or by hand) and has not recorded yet.
        case plannedMeeting(PickyMeetingSummary)
        /// A meeting that was recorded or imported, or is being recorded now.
        case meeting(PickyMeetingSummary)
        /// A Google event Picky keeps no meeting for. A title or a guest list does not tell whether it is a meeting, so every
        /// event is shown and the user decides (record it, or plan it as a meeting).
        case event(PickyCalendarEvent)
    }

    let kind: Kind
    let start: Date
    let end: Date?
    let allDay: Bool
    let title: String
    /// The Google event the item shows, or the one its meeting was made from (for the video link and the place).
    let googleEvent: PickyCalendarEvent?

    var id: String {
        switch kind {
        case .plannedMeeting(let meeting), .meeting(let meeting): "meeting:\(meeting.id)"
        case .event(let event): "event:\(event.ref)"
        }
    }

    var isMeeting: Bool {
        if case .event = kind { return false }
        return true
    }

    var meeting: PickyMeetingSummary? {
        switch kind {
        case .plannedMeeting(let meeting), .meeting(let meeting): meeting
        case .event: nil
        }
    }
}

enum PickyCalendarItems {
    /// The items that start inside `interval` (an all-day event: that overlaps it), earliest first.
    ///
    /// A meeting linked to a Google event (`event.ref`) stands for that event, so the event is not drawn twice. A planned meeting sits at
    /// its event's start; a recorded or imported one at the time it was recorded, falling back to its event. A meeting with neither has no
    /// place on the calendar.
    static func make(meetings: [PickyMeetingSummary], events: [PickyCalendarEvent], interval: DateInterval) -> [PickyCalendarItem] {
        let eventsByRef = Dictionary(events.map { ($0.ref, $0) }, uniquingKeysWith: { first, _ in first })
        var claimed = Set<String>()
        var items: [PickyCalendarItem] = []
        for meeting in meetings {
            let linked = meeting.event?.ref.flatMap { eventsByRef[$0] }
            if let ref = meeting.event?.ref { claimed.insert(ref) }
            guard let item = item(for: meeting, linked: linked), contains(interval, item) else { continue }
            items.append(item)
        }
        for event in events where !claimed.contains(event.ref) && event.status != .cancelled {
            let item = PickyCalendarItem(kind: .event(event), start: event.start, end: event.end, allDay: event.allDay, title: event.title, googleEvent: event)
            if contains(interval, item) { items.append(item) }
        }
        return items.sorted { lhs, rhs in
            if lhs.start != rhs.start { return lhs.start < rhs.start }
            if lhs.allDay != rhs.allDay { return lhs.allDay }
            return lhs.title.localizedStandardCompare(rhs.title) == .orderedAscending
        }
    }

    private static func item(for meeting: PickyMeetingSummary, linked: PickyCalendarEvent?) -> PickyCalendarItem? {
        if meeting.status == .planned {
            guard let event = meeting.event else { return nil }
            return PickyCalendarItem(kind: .plannedMeeting(meeting), start: event.start, end: event.end, allDay: false, title: meeting.title, googleEvent: linked)
        }
        guard let start = meeting.startedAt ?? meeting.event?.start else { return nil }
        let end = meeting.endedAt
            ?? meeting.durationMs.map { start.addingTimeInterval(TimeInterval($0) / 1000) }
            ?? (meeting.startedAt == nil ? meeting.event?.end : nil)
        return PickyCalendarItem(kind: .meeting(meeting), start: start, end: end, allDay: false, title: meeting.title, googleEvent: linked)
    }

    private static func contains(_ interval: DateInterval, _ item: PickyCalendarItem) -> Bool {
        guard item.allDay else { return interval.start <= item.start && item.start < interval.end }
        let end = item.end ?? item.start.addingTimeInterval(24 * 60 * 60)
        return item.start < interval.end && end > interval.start
    }

    /// The days an all-day item covers inside `days` (Google's end date is exclusive).
    static func days(of item: PickyCalendarItem, in days: [Date], calendar: Calendar) -> [Date] {
        guard item.allDay else { return days.filter { calendar.isDate($0, inSameDayAs: item.start) } }
        let end = item.end ?? item.start.addingTimeInterval(24 * 60 * 60)
        return days.filter { day in
            let next = calendar.date(byAdding: .day, value: 1, to: day) ?? day
            return item.start < next && end > day
        }
    }

    /// The first item that starts after `now`, all-day ones aside.
    static func next(_ items: [PickyCalendarItem], after now: Date) -> PickyCalendarItem? {
        items.first { !$0.allDay && $0.start > now }
    }

    /// The meeting's to-dos in a few words, as the meetings list says them.
    static func actionsText(_ counts: PickyMeetingActionCounts) -> String {
        if counts.total == 0 { return L10n.t("hub.meetings.row.actions.none") }
        if counts.open > 0 { return L10n.t("hub.meetings.row.actions.open", Int64(counts.open)) }
        if counts.handing + counts.running > 0 { return L10n.t("hub.meetings.row.actions.allHandled", Int64(counts.total)) }
        return L10n.t("hub.meetings.row.actions.allDone", Int64(counts.total))
    }

    /// The short line under an item's title on the calendar, if it has one.
    static func meta(_ item: PickyCalendarItem) -> String? {
        switch item.kind {
        case .plannedMeeting(let meeting):
            return meeting.briefingItemId != nil ? L10n.t("hub.meetings.briefing.arrived") : nil
        case .meeting(let meeting):
            if meeting.status == .recording || meeting.status == .paused { return L10n.t("hub.meetings.status.recording") }
            return actionsText(meeting.actionCounts)
        case .event:
            return nil
        }
    }

    static func symbol(_ item: PickyCalendarItem) -> String {
        switch item.kind {
        case .plannedMeeting(let meeting): meeting.autoRecord == true ? "record.circle" : "calendar"
        case .meeting(let meeting):
            meeting.status == .recording || meeting.status == .paused ? "mic.fill"
                : (meeting.source == .imported ? "square.and.arrow.down" : "waveform")
        case .event: "circle.fill"
        }
    }

    /// The start (`오전 9:00`), or the span (`오전 9:00~9:45`), in the app's language like the job chips and the summary line;
    /// `allDay` for an all-day event.
    static func timeText(_ item: PickyCalendarItem, range: Bool, allDay: String, locale: Locale = LocaleManager.nonisolatedEffectiveLocale) -> String {
        if item.allDay { return allDay }
        guard range, let end = item.end, end > item.start else { return clock(item.start, locale: locale) }
        return (item.start..<end).formatted(Date.IntervalFormatStyle(date: .omitted, time: .shortened, locale: locale))
    }

    static func clock(_ date: Date, locale: Locale = LocaleManager.nonisolatedEffectiveLocale) -> String {
        date.formatted(Date.FormatStyle(date: .omitted, time: .shortened, locale: locale))
    }

    /// How a guest reads: Google gives only the address for many guests, and `maya.kim@company.com` reads as `maya.kim`.
    static func guestName(_ name: String) -> String {
        guard let at = name.firstIndex(of: "@"), at > name.startIndex, !name.contains(" ") else { return name }
        return String(name[..<at])
    }
}
