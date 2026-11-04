//
//  PickyHubMeetingsPresentation.swift
//  Picky
//
//  What the Hub's meetings page says about a meeting, as plain values: which section a meeting belongs to, the row's meta
//  line, the status words, times, sizes, and the message for a refused command. The views only lay these out. Wording follows
//  the approved mockup (build/render-gallery/meeting-final-src/MeetingFinalMockup.swift, scenes 09 to 12) and design/UX_WRITING.md.
//

import Foundation
import UniformTypeIdentifiers

enum PickyHubMeetingsPresentation {
    // MARK: - Sections

    enum SectionKind: String, CaseIterable, Equatable {
        case upcoming, today, yesterday, earlier

        var titleKey: PickyL10nKey {
            switch self {
            case .upcoming: "hub.meetings.section.upcoming"
            case .today: "hub.meetings.section.today"
            case .yesterday: "hub.meetings.section.yesterday"
            case .earlier: "hub.meetings.section.earlier"
            }
        }
    }

    struct Section: Equatable, Identifiable {
        let kind: SectionKind
        let meetings: [PickyMeetingSummary]
        var id: SectionKind { kind }
    }

    /// The time a meeting is placed by: when capture started (or the recording was made), else its event's start, else when
    /// the Host created it.
    static func referenceDate(_ meeting: PickyMeetingSummary) -> Date {
        meeting.startedAt ?? meeting.event?.start ?? meeting.createdAt
    }

    /// A planned meeting that has not ended yet. One whose time passed without a recording falls into the day it was planned for.
    static func isUpcoming(_ meeting: PickyMeetingSummary, now: Date) -> Bool {
        guard meeting.status == .planned else { return false }
        let start = referenceDate(meeting)
        let end = meeting.event?.end ?? start.addingTimeInterval(60 * 60)
        return end > now
    }

    /// Upcoming meetings soonest first, then today, yesterday, and earlier, each newest first. Recorded and imported meetings
    /// share the lists, placed by their start time. Empty sections are left out.
    static func sections(_ meetings: [PickyMeetingSummary], now: Date = Date(), calendar: Calendar = .current) -> [Section] {
        var buckets: [SectionKind: [PickyMeetingSummary]] = [:]
        let yesterday = calendar.date(byAdding: .day, value: -1, to: now)
        for meeting in meetings {
            let kind: SectionKind
            if isUpcoming(meeting, now: now) {
                kind = .upcoming
            } else {
                let date = referenceDate(meeting)
                if calendar.isDate(date, inSameDayAs: now) || date > now {
                    kind = .today
                } else if let yesterday, calendar.isDate(date, inSameDayAs: yesterday) {
                    kind = .yesterday
                } else {
                    kind = .earlier
                }
            }
            buckets[kind, default: []].append(meeting)
        }
        return SectionKind.allCases.compactMap { kind in
            guard let items = buckets[kind], !items.isEmpty else { return nil }
            let sorted = kind == .upcoming
                ? items.sorted { referenceDate($0) < referenceDate($1) }
                : items.sorted { referenceDate($0) > referenceDate($1) }
            return Section(kind: kind, meetings: sorted)
        }
    }

    // MARK: - Row

    /// Status words for a meeting that is not finished. nil for a ready meeting (its row shows duration and actions instead).
    static func statusLabel(_ meeting: PickyMeetingSummary) -> String? {
        switch meeting.status {
        case .recording: L10n.t("hub.meetings.status.recording")
        case .paused: L10n.t("hub.meetings.status.paused")
        case .transcribing: L10n.t("hub.meetings.status.transcribing")
        case .waitingApp:
            meeting.wait?.reason == .groqBudget ? L10n.t("hub.meetings.status.waitingBudget") : L10n.t("hub.meetings.status.waitingApp")
        case .summarizing: L10n.t("hub.meetings.status.summarizing")
        case .failed: L10n.t("hub.meetings.status.failed")
        case .planned, .ready: nil
        }
    }

    /// "42 min", "1 hr 5 min": a meeting's length. Under a minute reads as "under 1 min".
    static func durationText(milliseconds: Int) -> String {
        let minutes = Int((Double(milliseconds) / 60_000).rounded())
        if milliseconds < 30_000 || minutes == 0 { return L10n.t("hub.meetings.duration.underMinute") }
        let hours = minutes / 60
        let rest = minutes % 60
        if hours == 0 { return L10n.t("hub.meetings.duration.minutes", rest) }
        if rest == 0 { return L10n.t("hub.meetings.duration.hours", hours) }
        return L10n.t("hub.meetings.duration.hoursMinutes", hours, rest)
    }

    /// How far the action list has come: nothing yet, some handed off, all handed off, all done.
    static func actionProgressText(_ counts: PickyMeetingActionCounts) -> String {
        guard counts.total > 0 else { return L10n.t("hub.meetings.row.actions.none") }
        if counts.done == counts.total { return L10n.t("hub.meetings.row.actions.allDone", counts.total) }
        if counts.open == 0 { return L10n.t("hub.meetings.row.actions.allHandled", counts.total) }
        if counts.open == counts.total { return L10n.t("hub.meetings.row.actions.open", counts.total) }
        return L10n.t("hub.meetings.row.actions.partial", counts.total, counts.total - counts.open)
    }

    /// The row's second line, parts joined by a middle dot: "imported recording", the status or length, and the action progress.
    static func rowMeta(_ meeting: PickyMeetingSummary, now: Date = Date(), calendar: Calendar = .current, locale: Locale = LocaleManager.nonisolatedEffectiveLocale) -> String {
        var parts: [String] = []
        if meeting.status == .planned {
            parts.append(timeRange(start: referenceDate(meeting), end: meeting.event?.end, calendar: calendar, locale: locale))
            return parts.joined(separator: " · ")
        }
        if meeting.source == .imported { parts.append(L10n.t("hub.meetings.row.imported")) }
        if let status = statusLabel(meeting) { parts.append(status) }
        if meeting.status == .ready || meeting.status == .failed, let duration = meeting.durationMs {
            parts.append(durationText(milliseconds: duration))
        }
        if meeting.status == .ready { parts.append(actionProgressText(meeting.actionCounts)) }
        return parts.joined(separator: " · ")
    }

    /// The right edge of a row: the start time of day, or for an upcoming meeting the day.
    static func rowTime(_ meeting: PickyMeetingSummary, now: Date = Date(), calendar: Calendar = .current, locale: Locale = LocaleManager.nonisolatedEffectiveLocale) -> String {
        let date = referenceDate(meeting)
        if isUpcoming(meeting, now: now) { return dayLabel(date, now: now, calendar: calendar, locale: locale) }
        return timeOfDay(date, calendar: calendar, locale: locale)
    }

    /// "Today", "Tomorrow", or the date.
    static func dayLabel(_ date: Date, now: Date, calendar: Calendar, locale: Locale) -> String {
        if calendar.isDate(date, inSameDayAs: now) { return L10n.t("hub.meetings.day.today") }
        if let tomorrow = calendar.date(byAdding: .day, value: 1, to: now), calendar.isDate(date, inSameDayAs: tomorrow) {
            return L10n.t("hub.meetings.day.tomorrow")
        }
        return date.formatted(Date.FormatStyle(locale: locale, calendar: calendar, timeZone: calendar.timeZone).month().day())
    }

    static func timeOfDay(_ date: Date, calendar: Calendar = .current, locale: Locale = LocaleManager.nonisolatedEffectiveLocale) -> String {
        date.formatted(Date.FormatStyle(date: .omitted, time: .shortened, locale: locale, calendar: calendar, timeZone: calendar.timeZone))
    }

    /// "11:00 – 11:42", or just the start when there is no end.
    static func timeRange(start: Date, end: Date?, calendar: Calendar = .current, locale: Locale = LocaleManager.nonisolatedEffectiveLocale) -> String {
        let from = timeOfDay(start, calendar: calendar, locale: locale)
        guard let end, end > start else { return from }
        return "\(from)–\(timeOfDay(end, calendar: calendar, locale: locale))"
    }

    // MARK: - Detail

    /// "Nov 4, 11:00–11:42": the date and the span of the meeting.
    static func whenText(_ meeting: PickyMeetingSummary, calendar: Calendar = .current, locale: Locale = LocaleManager.nonisolatedEffectiveLocale) -> String {
        let start = referenceDate(meeting)
        let day = start.formatted(Date.FormatStyle(locale: locale, calendar: calendar, timeZone: calendar.timeZone).month().day())
        let end = meeting.endedAt ?? meeting.event?.end
        return "\(day) \(timeRange(start: start, end: end, calendar: calendar, locale: locale))"
    }

    /// The attendees' names, from the linked event. nil when there are none.
    static func attendeeNames(_ meeting: PickyMeetingSummary) -> String? {
        guard let attendees = meeting.event?.attendees, !attendees.isEmpty else { return nil }
        return attendees.map(\.name).joined(separator: ", ")
    }

    /// "Apple", "Groq whisper-large-v3-turbo": the name a transcriber id stands for.
    static func transcriberName(_ transcriber: String) -> String {
        if transcriber == PickyMeetingTranscriber.apple { return "Apple" }
        if PickyMeetingTranscriber.isGroq(transcriber) { return "Groq \(transcriber.dropFirst("groq:".count))" }
        return transcriber
    }

    static func sizeText(_ bytes: Int) -> String {
        ByteCountFormatter.string(fromByteCount: Int64(bytes), countStyle: .file)
    }

    /// "03:58", or "1:03:58" past an hour: a position in the recording.
    static func clock(milliseconds: Int) -> String {
        let total = max(0, milliseconds) / 1000
        let hours = total / 3600
        let minutes = (total % 3600) / 60
        let seconds = total % 60
        if hours > 0 { return String(format: "%lld:%02lld:%02lld", hours, minutes, seconds) }
        return String(format: "%02lld:%02lld", minutes, seconds)
    }

    static func speakerLabel(_ speaker: PickyMeetingSpeaker?) -> String? {
        switch speaker {
        case .me: L10n.t("hub.meetings.speaker.me")
        case .them: L10n.t("hub.meetings.speaker.them")
        case nil: nil
        }
    }

    // MARK: - What a meeting is doing

    /// A line that says what the meeting waits for or why it failed, for the detail's banner. nil when it is ready or planned.
    static func banner(_ meeting: PickyMeetingSummary, calendar: Calendar = .current, locale: Locale = LocaleManager.nonisolatedEffectiveLocale) -> String? {
        switch meeting.status {
        case .recording: return L10n.t("hub.meetings.banner.recording")
        case .paused: return L10n.t("hub.meetings.banner.paused")
        case .transcribing: return L10n.t("hub.meetings.banner.transcribing")
        case .waitingApp:
            if meeting.wait?.reason == .groqBudget, let resumeAt = meeting.wait?.resumeAt {
                return L10n.t("hub.meetings.banner.waitingBudget", timeOfDay(resumeAt, calendar: calendar, locale: locale))
            }
            return L10n.t("hub.meetings.banner.waitingApp")
        case .summarizing: return L10n.t("hub.meetings.banner.summarizing")
        case .failed:
            if let failure = meeting.failure, !failure.isEmpty { return L10n.t("hub.meetings.banner.failedWithReason", failure) }
            return L10n.t("hub.meetings.banner.failed")
        case .planned, .ready: return nil
        }
    }

    /// Work in progress shows a spinner beside its banner.
    static func isWorking(_ meeting: PickyMeetingSummary) -> Bool {
        switch meeting.status {
        case .transcribing, .summarizing: true
        default: false
        }
    }

    /// What the retry button of a failed meeting does. A meeting that has a transcript is summarized again; one without is
    /// transcribed again.
    enum Retry: Equatable {
        case summarize
        case retranscribe
    }

    static func retry(for meeting: PickyMeetingSummary) -> Retry? {
        guard meeting.status == .failed else { return nil }
        return meeting.visibleRunId != nil ? .summarize : .retranscribe
    }

    // MARK: - Actions

    /// What the chip at the end of an action row says, and whether it does anything.
    enum ActionChip: Equatable {
        /// An open action: hand it off. `again` after a failure or a deleted Pickle.
        case handOff(again: Bool)
        /// An action of the user's own, still open.
        case mine
        case handing
        /// A Pickle works on it; `sessionID` opens it.
        case running(sessionID: String?)
        /// Finished; `sessionID` opens the Pickle that did it.
        case done(sessionID: String?)
    }

    static func chip(for action: PickyMeetingAction) -> ActionChip {
        switch action.status {
        case .open:
            if action.kind == .mine { return .mine }
            return .handOff(again: action.reason != nil)
        case .handing: return .handing
        case .running: return .running(sessionID: action.pickleSessionId)
        case .done: return .done(sessionID: action.pickleSessionId)
        }
    }

    // MARK: - Transcript

    /// The action each segment carries a tag for: an action is tagged on the segment that contains its evidence time, or the
    /// last segment that starts before it. Keyed by the segment's index.
    static func actionTags(segments: [PickyMeetingSegment], actions: [PickyMeetingAction]) -> [Int: [PickyMeetingAction]] {
        guard !segments.isEmpty else { return [:] }
        var tags: [Int: [PickyMeetingAction]] = [:]
        for action in actions {
            guard let evidence = action.evidenceMs else { continue }
            let index = segments.firstIndex { $0.startMs <= evidence && evidence < $0.endMs }
                ?? segments.lastIndex { $0.startMs <= evidence }
            if let index { tags[index, default: []].append(action) }
        }
        return tags
    }

    /// How many segments contain `query`, ignoring case.
    static func matchCount(_ segments: [PickyMeetingSegment], query: String) -> Int {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return 0 }
        return segments.filter { $0.text.range(of: trimmed, options: [.caseInsensitive, .diacriticInsensitive]) != nil }.count
    }

    /// The ranges of `query` in `text`, ignoring case, for the highlight.
    static func matchRanges(in text: String, query: String) -> [Range<String.Index>] {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return [] }
        var ranges: [Range<String.Index>] = []
        var cursor = text.startIndex
        while cursor < text.endIndex, let found = text.range(of: trimmed, options: [.caseInsensitive, .diacriticInsensitive], range: cursor..<text.endIndex) {
            ranges.append(found)
            cursor = found.upperBound
        }
        return ranges
    }

    /// The transcript run the page shows: the one the user picked if it still exists, else the meeting's visible one, else the
    /// newest finished run.
    static func shownRun(in runs: [PickyMeetingTranscriptRun], picked: String?, visibleRunID: String?) -> PickyMeetingTranscriptRun? {
        if let picked, let run = runs.first(where: { $0.id == picked }) { return run }
        if let visibleRunID, let run = runs.first(where: { $0.id == visibleRunID }) { return run }
        return runs.filter { $0.state == .done }.max { $0.createdAt < $1.createdAt }
    }

    // MARK: - Errors

    /// What to tell the user when a command did not go through.
    static func errorMessage(_ error: Error) -> String {
        guard let error = error as? PickyMeetingCommandError else { return L10n.t("hub.meetings.error.generic") }
        switch error {
        case .disconnected, .notSent: return L10n.t("hub.meetings.error.disconnected")
        case .timedOut: return L10n.t("hub.meetings.error.timedOut")
        case .malformedResult: return L10n.t("hub.meetings.error.generic")
        case .refused:
            switch error.meetingCode {
            case .meetingNotFound: return L10n.t("hub.meetings.error.notFound")
            case .meetingRecordingBusy: return L10n.t("hub.meetings.error.recordingBusy")
            case .meetingWrongState: return L10n.t("hub.meetings.error.wrongState")
            case .meetingNoWorker: return L10n.t("hub.meetings.error.noWorker")
            case .meetingActionBusy: return L10n.t("hub.meetings.error.actionBusy")
            case .meetingImportInvalid: return L10n.t("hub.meetings.error.importInvalid")
            case .meetingWriteFailed: return L10n.t("hub.meetings.error.writeFailed")
            case .meetingsUnavailable: return L10n.t("hub.meetings.error.unavailable")
            case .meetingInvalid, .meetingRemoteRefused, .meetingCallerRejected, .none: return L10n.t("hub.meetings.error.generic")
            }
        }
    }

    // MARK: - Importing

    /// Whether a file looks like audio or video, which is what the Host can open. The Host has the last word.
    static func isImportable(_ url: URL) -> Bool {
        guard url.isFileURL, let type = UTType(filenameExtension: url.pathExtension) else { return false }
        return type.conforms(to: .audio) || type.conforms(to: .movie) || type.conforms(to: .audiovisualContent)
    }

    // MARK: - Transcribers

    /// The transcribers a person can pick, in the order the settings picker lists them.
    static let transcriberChoices = [PickyMeetingTranscriber.apple, PickyMeetingTranscriber.groqTurbo, PickyMeetingTranscriber.groqAccurate]
}
