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
        /// An event the user keeps in Picky. It can be changed and deleted here, and it is never a meeting: nothing offers to record, plan,
        /// or link it.
        case localEvent(PickyLocalCalendarEvent)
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
        case .localEvent(let event): "local:\(event.id)"
        }
    }

    var isMeeting: Bool {
        switch kind {
        case .plannedMeeting, .meeting: true
        case .event, .localEvent: false
        }
    }

    var isLocal: Bool { localEvent != nil }

    var localEvent: PickyLocalCalendarEvent? {
        if case .localEvent(let event) = kind { return event }
        return nil
    }

    /// The place of the event the item shows.
    var location: String? { googleEvent?.location ?? localEvent?.location }

    var meeting: PickyMeetingSummary? {
        switch kind {
        case .plannedMeeting(let meeting), .meeting(let meeting): meeting
        case .event, .localEvent: nil
        }
    }
}

enum PickyCalendarItems {
    /// The items that fall in `interval`, earliest first: one that began before it and runs into it is in it.
    ///
    /// A meeting linked to a Google event (`event.ref`) stands for that event, so the event is not drawn twice. A planned meeting sits at
    /// its event's start; a recorded or imported one at the time it was recorded, falling back to its event. A meeting with neither has no
    /// place on the calendar.
    static func make(meetings: [PickyMeetingSummary], events: [PickyCalendarEvent], localEvents: [PickyLocalCalendarEvent] = [], interval: DateInterval,
                     calendar: Calendar = .current) -> [PickyCalendarItem] {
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
        items += localEvents.compactMap { item(for: $0, calendar: calendar) }.filter { contains(interval, $0) }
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

    /// An all-day event covers its days as they are in `calendar`'s time zone, so it stays on them when the Mac travels.
    private static func item(for event: PickyLocalCalendarEvent, calendar: Calendar) -> PickyCalendarItem? {
        switch event.time {
        case .timed(let start, let end):
            return PickyCalendarItem(kind: .localEvent(event), start: start, end: end, allDay: false, title: event.title, googleEvent: nil)
        case .allDay(let firstDay, let lastDay):
            guard let start = firstDay.start(calendar: calendar), let end = lastDay.start(offset: 1, calendar: calendar) else { return nil }
            return PickyCalendarItem(kind: .localEvent(event), start: start, end: end, allDay: true, title: event.title, googleEvent: nil)
        }
    }

    static func contains(_ interval: DateInterval, _ item: PickyCalendarItem) -> Bool {
        guard item.allDay else {
            return item.start < interval.end && (item.start >= interval.start || (item.end ?? item.start) > interval.start)
        }
        let end = item.end ?? item.start.addingTimeInterval(24 * 60 * 60)
        return item.start < interval.end && end > interval.start
    }

    /// The days an item covers inside `days`: all of an all-day one's (its end is exclusive), and for a timed one that runs past midnight each
    /// day it reaches into.
    static func days(of item: PickyCalendarItem, in days: [Date], calendar: Calendar) -> [Date] {
        guard item.allDay else {
            return days.filter { day in
                calendar.isDate(day, inSameDayAs: item.start) || (item.start < day && (item.end ?? item.start) > day)
            }
        }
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

    /// The time in a list of `day`: the span on the day the item begins (its start alone when it goes on for a day or more, which would read as
    /// hours of that one day), and what `lineTime` says on a later day.
    static func listTime(_ item: PickyCalendarItem, on day: Date, allDay: String, calendar: Calendar = .current,
                         locale: Locale = LocaleManager.nonisolatedEffectiveLocale) -> String? {
        guard !item.allDay, item.start < calendar.startOfDay(for: day) || (item.end ?? item.start).timeIntervalSince(item.start) >= 86_400 else {
            return timeText(item, range: true, allDay: allDay, calendar: calendar, locale: locale)
        }
        return lineTime(item, on: day, calendar: calendar, locale: locale)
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
        case .event, .localEvent:
            return nil
        }
    }

    /// The time on an item's line on `day`: its start or, on a later day it runs into, its end (`~오전 3:00`). Nothing on a day it fills.
    static func lineTime(_ item: PickyCalendarItem, on day: Date, short: Bool = false, calendar: Calendar = .current,
                         locale: Locale = LocaleManager.nonisolatedEffectiveLocale) -> String? {
        guard !item.allDay else { return nil }
        guard item.start < calendar.startOfDay(for: day), let end = item.end else { return clock(item.start, short: short, calendar: calendar, locale: locale) }
        return calendar.isDate(end, inSameDayAs: day) ? L10n.t("hub.calendar.until", clock(end, short: short, calendar: calendar, locale: locale)) : nil
    }

    /// The second line of a week or day chip. Meeting information comes first (the briefing, the to-dos), then the place. The answer to
    /// an invitation is not written here when it is unanswered or accepted (the dashed edge says it, and the popover repeats it); a
    /// "maybe" or a decline is, when nothing else is.
    static func chipMeta(_ item: PickyCalendarItem) -> String? {
        if let info = meta(item) { return info }
        if let location = item.location, !location.isEmpty { return location }
        if let response = item.response, response == .tentative || response == .declined { return PickyCalendarResponseText.short(response) }
        return nil
    }

    static func symbol(_ item: PickyCalendarItem) -> String {
        switch item.kind {
        case .plannedMeeting(let meeting): meeting.autoRecord == true ? "record.circle" : "calendar"
        case .meeting(let meeting):
            meeting.status == .recording || meeting.status == .paused ? "mic.fill"
                : (meeting.source == .imported ? "square.and.arrow.down" : "waveform")
        // An invitation the user has not answered is hollow, as Google Calendar draws it.
        case .event: item.response?.isUndecided == true ? "circle" : "circle.fill"
        case .localEvent: "square.fill"
        }
    }

    /// The start (`오전 10:30`, `10:30 AM`), or the span (`오전 10:30–11:30`, `10:30–11:30 AM`), in the app's language; `allDay` for an
    /// all-day event. The meridiem is said once when both ends fall in the same half of the day. A narrow cell passes `short`.
    static func timeText(_ item: PickyCalendarItem, range: Bool, allDay: String, short: Bool = false, calendar: Calendar = .current,
                         locale: Locale = LocaleManager.nonisolatedEffectiveLocale) -> String {
        if item.allDay { return allDay }
        guard range, let end = item.end, end > item.start else { return clock(item.start, short: short, calendar: calendar, locale: locale) }
        guard !uses24Hours(locale) else { return clock(item.start, calendar: calendar, locale: locale) + "–" + clock(end, calendar: calendar, locale: locale) }
        let sameHalf = calendar.isDate(item.start, inSameDayAs: end) && (calendar.component(.hour, from: item.start) < 12) == (calendar.component(.hour, from: end) < 12)
        let meridiemFirst = meridiemLeads(locale)
        return clock(item.start, calendar: calendar, locale: locale, meridiem: !sameHalf || meridiemFirst)
            + "–" + clock(end, calendar: calendar, locale: locale, meridiem: !sameHalf || !meridiemFirst)
    }

    /// A time in the locale's own format: `오전 10:30` / `10:30 AM`, or `13:00` on a 24-hour Mac. `short` drops the minutes on the hour
    /// (`오전 11시`, `11 AM`) for a month cell, where the title needs the room. `meridiem: false` leaves out the AM/PM marker, for the
    /// second half of a span.
    static func clock(_ date: Date, short: Bool = false, calendar: Calendar = .current, locale: Locale = LocaleManager.nonisolatedEffectiveLocale,
                      meridiem: Bool = true) -> String {
        let hour = calendar.component(.hour, from: date), minute = calendar.component(.minute, from: date)
        if uses24Hours(locale) { return String(format: "%02d:%02d", hour, minute) }
        let formatter = DateFormatter()
        formatter.locale = locale
        formatter.calendar = calendar
        formatter.timeZone = calendar.timeZone
        formatter.setLocalizedDateFormatFromTemplate(short && minute == 0 ? "j" : "jmm")
        if !meridiem { formatter.dateFormat = removingMeridiem(from: formatter.dateFormat) }
        return formatter.string(from: date)
    }

    /// Whether the locale writes the AM/PM marker before the digits (`오전 10:30`) rather than after them (`10:30 AM`).
    static func meridiemLeads(_ locale: Locale) -> Bool {
        let pattern = DateFormatter.dateFormat(fromTemplate: "jmm", options: 0, locale: locale) ?? ""
        guard let marker = pattern.firstIndex(of: "a"), let digit = pattern.firstIndex(where: { $0 == "h" || $0 == "K" }) else { return false }
        return marker < digit
    }

    /// The pattern without its AM/PM marker and the space beside it. Quoted literals (`'시'`) are kept as written.
    private static func removingMeridiem(from pattern: String) -> String {
        var kept = "", quoted = false
        for character in pattern {
            if character == "'" { quoted.toggle() }
            if character == "a", !quoted { continue }
            kept.append(character)
        }
        return kept.trimmingCharacters(in: .whitespaces)
    }

    /// Whether times read on a 24-hour clock, from the locale and the Mac's time setting (`j` resolves to `H` for 24 hours).
    static func uses24Hours(_ locale: Locale) -> Bool {
        (DateFormatter.dateFormat(fromTemplate: "j", options: 0, locale: locale) ?? "").contains("H")
    }

    /// How a guest reads: Google gives only the address for many guests, and `maya.kim@company.com` reads as `maya.kim`.
    static func guestName(_ name: String) -> String {
        guard let at = name.firstIndex(of: "@"), at > name.startIndex, !name.contains(" ") else { return name }
        return String(name[..<at])
    }
}

/// What the calendar's toolbar says about Google, and where. The next item always leads when there is one, so an account that is not
/// connected never takes its place; the way to connect is a quiet button, and a sentence in the body only when the calendar has nothing
/// to show.
enum PickyCalendarToolbar {
    enum Headline: Equatable {
        /// The next meeting or event after now.
        case next(PickyCalendarItem)
        /// Reading the events failed; the line says so and offers a retry.
        case failed
        /// The first read of the shown period is under way and there is nothing to show yet.
        case loading
        case none
    }

    static func headline(status: PickyCalendarGoogleStatus?, items: [PickyCalendarItem], after now: Date) -> Headline {
        if status == .failed { return .failed }
        if let next = PickyCalendarItems.next(items, after: now) { return .next(next) }
        return status == .loading ? .loading : .none
    }

    /// The quiet "connect Google Calendar" button, for as long as Google is not connected.
    static func offersConnect(status: PickyCalendarGoogleStatus?) -> Bool { status == .notConnected }

    /// The sentence in the body that says what connecting adds: only when Google is not connected and the period has nothing in it.
    static func showsConnectSentence(status: PickyCalendarGoogleStatus?, hasItems: Bool, hasJobRuns: Bool) -> Bool {
        status == .notConnected && !hasItems && !hasJobRuns
    }
}
