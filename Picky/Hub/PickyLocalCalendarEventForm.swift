import Foundation

/// What the event editor holds. `start` and `end` serve both kinds: two times for a timed event, and for an all-day one any time on its
/// first and last day (both included). Switching to all day and back keeps the times.
struct PickyLocalCalendarEventForm: Equatable {
    enum Problem: Equatable { case endNotAfterStart, lastDayBeforeFirst }

    var title = ""
    var allDay = false
    private(set) var start: Date
    var end: Date
    var location = ""
    var notes = ""

    /// A new event on `day`: at the next half hour when the day is today, else at 9:00, for an hour.
    init(newOn day: Date, now: Date, calendar: Calendar = .current) {
        if calendar.isDate(day, inSameDayAs: now) {
            let hour = calendar.dateInterval(of: .hour, for: now)?.start ?? now
            start = hour.addingTimeInterval(now.timeIntervalSince(hour) < 30 * 60 ? 30 * 60 : 60 * 60)
        } else {
            start = calendar.date(bySettingHour: 9, minute: 0, second: 0, of: day) ?? day
        }
        end = start.addingTimeInterval(60 * 60)
    }

    init(_ event: PickyLocalCalendarEvent, calendar: Calendar = .current) {
        title = event.title
        location = event.location ?? ""
        notes = event.notes ?? ""
        switch event.time {
        case .timed(let start, let end):
            self.start = start
            self.end = end
        case .allDay(let firstDay, let lastDay):
            allDay = true
            func morning(_ day: PickyCalendarDay, _ hour: Int) -> Date {
                let date = day.start(calendar: calendar) ?? Date()
                return calendar.date(bySettingHour: hour, minute: 0, second: 0, of: date) ?? date
            }
            start = morning(firstDay, 9)
            end = morning(lastDay, 10)
        }
    }

    /// Moves the event: the end goes along, so it keeps its length.
    mutating func moveStart(to date: Date, calendar: Calendar = .current) {
        if calendar.isDate(date, inSameDayAs: start) {
            end = end.addingTimeInterval(date.timeIntervalSince(start))
        } else {
            // By whole days first, so a night the clocks change does not shift the time of day.
            let days = calendar.dateComponents([.day], from: calendar.startOfDay(for: start), to: calendar.startOfDay(for: date)).day ?? 0
            let moved = calendar.date(byAdding: .day, value: days, to: start) ?? date
            end = (calendar.date(byAdding: .day, value: days, to: end) ?? end).addingTimeInterval(date.timeIntervalSince(moved))
        }
        start = date
    }

    func problem(calendar: Calendar = .current) -> Problem? {
        if allDay { return calendar.startOfDay(for: end) < calendar.startOfDay(for: start) ? .lastDayBeforeFirst : nil }
        return end <= start ? .endNotAfterStart : nil
    }

    var hasTitle: Bool { !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    /// What is saved, with each text within the Host's limits; nil while the form cannot be saved.
    func draft(calendar: Calendar = .current) -> PickyLocalCalendarDraft? {
        guard hasTitle, problem(calendar: calendar) == nil else { return nil }
        func text(_ value: String, _ limit: Int) -> String {
            var text = String(value.trimmingCharacters(in: .whitespacesAndNewlines).prefix(limit))
            // The Host counts UTF-16 units: an emoji is more than one.
            while text.utf16.count > limit { text.removeLast() }
            return text
        }
        return PickyLocalCalendarDraft(
            title: text(title, 300),
            time: allDay ? .allDay(firstDay: PickyCalendarDay(start, calendar: calendar), lastDay: PickyCalendarDay(end, calendar: calendar)) : .timed(start: start, end: end),
            location: text(location, 500), notes: text(notes, 8_000))
    }

    /// The day a new event starts on: today when the calendar shows it, else the shown day, the first day of the shown week, or the first day
    /// of the shown month (whose grid may start in the month before).
    static func defaultDay(showing interval: DateInterval, now: Date, calendar: Calendar = .current) -> Date {
        if interval.start <= now, now < interval.end { return calendar.startOfDay(for: now) }
        guard interval.duration > 8 * 86_400 else { return interval.start }
        return calendar.dateInterval(of: .month, for: interval.start.addingTimeInterval(interval.duration / 2))?.start ?? interval.start
    }

    /// The times a menu offers on `date`'s day, every five minutes, with `date` itself where it falls.
    static func timeChoices(on date: Date, calendar: Calendar = .current) -> [Date] {
        guard let day = calendar.dateInterval(of: .day, for: date) else { return [date] }
        return Set(stride(from: 0, to: day.duration, by: 300).map { day.start.addingTimeInterval($0) } + [date]).sorted()
    }
}
