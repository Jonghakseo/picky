import Foundation

/// The user's answer to a Google invitation. Declined events are struck through and unanswered ones get a dashed edge, so the week
/// reads as the time the user actually committed to.
enum PickyCalendarResponse: Equatable {
    case accepted, declined, tentative, needsAction

    /// Whether the event is drawn as not yet decided.
    var isUndecided: Bool { self == .tentative || self == .needsAction }

    /// Whether the popover's "your response" line takes the caution color. An invitation nobody has answered yet is ordinary, and the
    /// dashed edge on its chip already says so; only "maybe" is worth a second look.
    var warrantsCaution: Bool { self == .tentative }
}

extension PickyCalendarEvent {
    /// `nil` when the user is not on the guest list, which is how Google lists an event the user made for themselves.
    var selfResponse: PickyCalendarResponse? {
        guard let response = attendees.first(where: \.isSelf)?.response else { return nil }
        switch response {
        case "declined": return .declined
        case "tentative": return .tentative
        case "needsAction": return .needsAction
        default: return .accepted
        }
    }
}

extension PickyCalendarItem {
    /// The user's answer to the Google event the item shows or was made from.
    var response: PickyCalendarResponse? { googleEvent?.selfResponse }

    /// A recording in progress or an event without an end still takes some room on the grid.
    func displayEnd(now: Date) -> Date {
        if let end, end > start { return end }
        if case .meeting(let meeting) = kind, meeting.status == .recording || meeting.status == .paused, now > start { return now }
        return start.addingTimeInterval(30 * 60)
    }
}

/// Where the week and day grids put timed items, and how they title them.
enum PickyCalendarTimeline {
    /// Separators a series of meetings repeats before the part that differs: `Weekly 1:1 - Minji`, `Review: API`, `1:1 (Sam)`.
    private static let separators = [" - ", " – ", " — ", ": ", " | ", " / ", " · ", " ("]

    /// Titles for back-to-back items (one starts within a minute of the previous one's end) whose titles share a prefix up to a
    /// separator. Two-line chips cut such titles before the part that differs, so the differing part moves to the front:
    /// `CTO 1:1 - Minji` reads `Minji · CTO 1:1`. The items stay separate. Returns only the titles that change, by item id.
    static func distinguishedTitles(_ items: [PickyCalendarItem], now: Date, calendar: Calendar) -> [String: String] {
        let timed = items.filter { !$0.allDay }.sorted { $0.start < $1.start }
        var titles: [String: String] = [:]
        var index = 0
        while index < timed.count {
            var run = [timed[index]]
            var prefix: String?
            var next = index + 1
            while next < timed.count {
                let previous = run[run.count - 1], candidate = timed[next]
                guard calendar.isDate(previous.start, inSameDayAs: candidate.start),
                      abs(candidate.start.timeIntervalSince(previous.displayEnd(now: now))) <= 60,
                      let shared = sharedPrefix(previous.title, candidate.title), prefix == nil || shared == prefix else { break }
                prefix = shared
                run.append(candidate)
                next += 1
            }
            if let prefix, run.count > 1 {
                for item in run {
                    let suffix = rest(of: item.title, after: prefix)
                    titles[item.id] = suffix + " · " + head(prefix).trimmingCharacters(in: .whitespaces)
                }
            }
            index = max(index + 1, next)
        }
        return titles
    }

    /// The longest prefix ending at a separator that both titles start with, when both have something after it and the parts differ.
    private static func sharedPrefix(_ lhs: String, _ rhs: String) -> String? {
        var best: String?
        for separator in separators {
            var search = lhs.startIndex..<lhs.endIndex
            while let range = lhs.range(of: separator, range: search) {
                let prefix = String(lhs[..<range.upperBound])
                if rhs.hasPrefix(prefix), prefix.count > (best?.count ?? 0) {
                    let left = rest(of: lhs, after: prefix), right = rest(of: rhs, after: prefix)
                    if !left.isEmpty, !right.isEmpty, left != right, !prefix.dropLast(separator.count).trimmingCharacters(in: .whitespaces).isEmpty {
                        best = prefix
                    }
                }
                search = range.upperBound..<lhs.endIndex
            }
        }
        return best
    }

    private static func rest(of title: String, after prefix: String) -> String {
        var rest = String(title.dropFirst(prefix.count)).trimmingCharacters(in: .whitespaces)
        if prefix.hasSuffix("("), rest.hasSuffix(")") { rest.removeLast() }
        return rest.trimmingCharacters(in: .whitespaces)
    }

    /// `prefix` with its trailing separator removed, for the shortened title.
    private static func head(_ prefix: String) -> String {
        for separator in separators where prefix.hasSuffix(separator) {
            return String(prefix.dropLast(separator.count))
        }
        return prefix
    }

    /// Side-by-side columns for overlapping timed items of one day: each item takes the first free column, and every item of an
    /// overlapping cluster shares the cluster's column count.
    static func columns(_ items: [PickyCalendarItem], now: Date) -> [String: (column: Int, count: Int)] {
        let sorted = items.filter { !$0.allDay }.sorted { $0.start == $1.start ? $0.displayEnd(now: now) > $1.displayEnd(now: now) : $0.start < $1.start }
        var result: [String: (column: Int, count: Int)] = [:]
        var cluster: [(id: String, column: Int)] = []
        var columnEnds: [Date] = []
        var clusterEnd = Date.distantPast
        func close() {
            for entry in cluster { result[entry.id] = (entry.column, columnEnds.count) }
            cluster = []
            columnEnds = []
        }
        for item in sorted {
            let end = item.displayEnd(now: now)
            if item.start >= clusterEnd { close() }
            if let free = columnEnds.firstIndex(where: { $0 <= item.start }) {
                columnEnds[free] = end
                cluster.append((item.id, free))
            } else {
                columnEnds.append(end)
                cluster.append((item.id, columnEnds.count - 1))
            }
            clusterEnd = max(clusterEnd, end)
        }
        close()
        return result
    }

    /// Google events a recording might belong to, and recordings an event might have: a recorded meeting linked to no event and an
    /// event no meeting stands for that overlap in time. The user confirms a link; Picky never links on a guess.
    static func linkCandidates(for item: PickyCalendarItem, in items: [PickyCalendarItem], now: Date) -> [PickyCalendarItem] {
        func isUnlinkedRecording(_ candidate: PickyCalendarItem) -> Bool {
            if case .meeting(let meeting) = candidate.kind { return meeting.event == nil }
            return false
        }
        func isEvent(_ candidate: PickyCalendarItem) -> Bool {
            if case .event = candidate.kind { return !candidate.allDay }
            return false
        }
        let wantsEvents = isUnlinkedRecording(item)
        guard wantsEvents || isEvent(item) else { return [] }
        func overlap(_ candidate: PickyCalendarItem) -> TimeInterval {
            min(item.displayEnd(now: now), candidate.displayEnd(now: now)).timeIntervalSince(max(item.start, candidate.start))
        }
        return items.filter { $0.id != item.id && (wantsEvents ? isEvent($0) : isUnlinkedRecording($0)) && overlap($0) > 0 }
            .sorted { overlap($0) > overlap($1) }
    }
}

/// What a meeting's or event's popover offers for recording, given that the Host records one meeting at a time.
enum PickyCalendarRecordChoice: Equatable {
    /// Nothing is recording: the popover's "start recording" starts it.
    case record
    /// Another meeting is recording and does not overlap this one: "start recording" still leads, and starting it ends the other
    /// recording (the Host's `switchRecording`, as the dock's "record next meeting" does). The popover says so under the button.
    case recordAndSwitch(from: PickyMeetingSummary)
    /// The recording in progress overlaps this event, so it is most likely the event's own meeting: the popover offers to link them
    /// and no "start recording".
    case linkToRecording(PickyMeetingSummary)
    /// Not inside the record window (see `PickyMeetingRecordWindow`), and no recording to link.
    case unavailable

    /// Whether the popover shows "start recording".
    var startsRecording: Bool {
        switch self {
        case .record, .recordAndSwitch: true
        case .linkToRecording, .unavailable: false
        }
    }

    /// - Parameters:
    ///   - recording: the meeting being captured now, if any.
    ///   - candidates: `PickyCalendarTimeline.linkCandidates` for the item.
    static func choose(for item: PickyCalendarItem, recording: PickyMeetingSummary?, candidates: [PickyCalendarItem],
                       canRecordNow: Bool) -> PickyCalendarRecordChoice {
        if item.isLocal { return .unavailable }
        let other = recording.flatMap { $0.id == item.meeting?.id ? nil : $0 }
        if let other, case .event = item.kind, candidates.contains(where: { $0.meeting?.id == other.id }) { return .linkToRecording(other) }
        guard canRecordNow else { return .unavailable }
        if let other { return .recordAndSwitch(from: other) }
        return .record
    }
}
