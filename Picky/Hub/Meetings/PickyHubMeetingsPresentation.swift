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
    // MARK: - Notes

    /// The summary, then the decisions under their label, as one text so a drag can sweep across both.
    static func notesBlocks(_ notes: PickyMeetingNotes) -> [PickyReadingBlock] {
        var blocks = PickyReadingBlock.blocks(markdown: notes.summary)
        if !notes.decisions.isEmpty {
            blocks.append(.sectionLabel(L10n.t("hub.meetings.decisions")))
            blocks += notes.decisions.map(PickyReadingBlock.bullet)
        }
        return blocks
    }

    // MARK: - Sections

    /// Where a meeting sits in the list. Past meetings get finer the closer they are: the day for today and yesterday, the week
    /// for this week and last week, and the month before that, so "the one last week" can be found without reading every row.
    enum SectionKind: Hashable {
        case upcoming, today, yesterday, thisWeek, lastWeek
        case month(year: Int, month: Int)
    }

    struct Section: Equatable, Identifiable {
        let kind: SectionKind
        let meetings: [PickyMeetingSummary]
        var id: SectionKind { kind }
    }

    /// A section's heading. A month reads "October", with its year when that is not this year.
    static func sectionTitle(_ kind: SectionKind, now: Date = Date(), calendar: Calendar = .current, locale: Locale = LocaleManager.nonisolatedEffectiveLocale) -> String {
        switch kind {
        case .upcoming: return L10n.t("hub.meetings.section.upcoming")
        case .today: return L10n.t("hub.meetings.section.today")
        case .yesterday: return L10n.t("hub.meetings.section.yesterday")
        case .thisWeek: return L10n.t("hub.meetings.section.thisWeek")
        case .lastWeek: return L10n.t("hub.meetings.section.lastWeek")
        case .month(let year, let month):
            guard let date = calendar.date(from: DateComponents(year: year, month: month, day: 1)) else { return "" }
            let style = Date.FormatStyle(locale: locale, calendar: calendar, timeZone: calendar.timeZone)
            return date.formatted(year == calendar.component(.year, from: now) ? style.month(.wide) : style.year().month(.wide))
        }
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

    /// The section of a meeting that is not upcoming. The week is the calendar's own (it starts on the locale's first weekday).
    static func pastSectionKind(for date: Date, now: Date, calendar: Calendar) -> SectionKind {
        let today = calendar.startOfDay(for: now)
        if date >= today { return .today }
        if let yesterday = calendar.date(byAdding: .day, value: -1, to: today), date >= yesterday { return .yesterday }
        if let weekStart = calendar.dateInterval(of: .weekOfYear, for: now)?.start {
            if date >= weekStart { return .thisWeek }
            if let lastWeekStart = calendar.date(byAdding: .weekOfYear, value: -1, to: weekStart), date >= lastWeekStart { return .lastWeek }
        }
        let parts = calendar.dateComponents([.year, .month], from: date)
        return .month(year: parts.year ?? 0, month: parts.month ?? 0)
    }

    /// Upcoming meetings soonest first, then today, yesterday, this week, last week, and each earlier month, all newest first.
    /// Recorded and imported meetings share the lists, placed by their start time. Empty sections are left out.
    static func sections(_ meetings: [PickyMeetingSummary], now: Date = Date(), calendar: Calendar = .current) -> [Section] {
        var upcoming: [PickyMeetingSummary] = []
        var past: [PickyMeetingSummary] = []
        for meeting in meetings {
            if isUpcoming(meeting, now: now) { upcoming.append(meeting) } else { past.append(meeting) }
        }
        var result: [Section] = []
        if !upcoming.isEmpty {
            result.append(Section(kind: .upcoming, meetings: upcoming.sorted { referenceDate($0) < referenceDate($1) }))
        }
        // Newest first, so the sections come out in order and each one's meetings are already sorted.
        var current: (kind: SectionKind, meetings: [PickyMeetingSummary])?
        for meeting in past.sorted(by: { referenceDate($0) > referenceDate($1) }) {
            let kind = pastSectionKind(for: referenceDate(meeting), now: now, calendar: calendar)
            if current?.kind == kind {
                current?.meetings.append(meeting)
            } else {
                if let current { result.append(Section(kind: current.kind, meetings: current.meetings)) }
                current = (kind, [meeting])
            }
        }
        if let current { result.append(Section(kind: current.kind, meetings: current.meetings)) }
        return result
    }

    // MARK: - Row

    /// Status words for a meeting that is not finished. nil for a ready meeting (its row shows duration and actions instead).
    static func statusLabel(_ meeting: PickyMeetingSummary) -> String? {
        if groqBudgetResumeAt(meeting) != nil { return L10n.t("hub.meetings.status.waitingBudget") }
        switch meeting.status {
        case .recording: return L10n.t("hub.meetings.status.recording")
        case .paused: return L10n.t("hub.meetings.status.paused")
        case .transcribing: return L10n.t("hub.meetings.status.transcribing")
        case .waitingApp: return L10n.t("hub.meetings.status.waitingApp")
        case .summarizing: return L10n.t("hub.meetings.status.summarizing")
        case .failed: return L10n.t("hub.meetings.status.failed")
        case .planned, .ready: return nil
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

    /// Where a planned meeting's briefing stands: not written (offered, or written by itself later), being written, waiting for its
    /// time in the mailbox, in the mailbox already, or failed.
    enum BriefingState: Equatable {
        case none
        /// Nothing written, and nothing will be unless the user asks: the dock offers it `leadMinutes` before the start.
        case offered(leadMinutes: Int)
        /// Nothing written yet; written by itself to arrive `leadMinutes` before the start.
        case automatic(leadMinutes: Int)
        /// Being written now; `hasPost`: an earlier post is still in the mailbox and can be opened meanwhile.
        case writing(hasPost: Bool)
        case scheduled
        case arrived
        /// The last run failed and there is no post.
        case failed

        /// The list row's line: only a briefing that exists, is being written, or failed. One that is merely offered or due adds
        /// nothing to a row that already shows the time.
        var labelKey: PickyL10nKey? {
            switch self {
            case .none, .offered, .automatic: nil
            case .writing: "hub.meetings.briefing.writing"
            case .scheduled: "hub.meetings.briefing.scheduled"
            case .arrived: "hub.meetings.briefing.arrived"
            case .failed: "hub.meetings.briefing.failed"
            }
        }

        /// The planned panel's line, which also says what happens to a briefing not written yet.
        var panelText: String? {
            switch self {
            case .none: nil
            case .offered(let lead): L10n.t("hub.meetings.briefing.offered", Int64(lead))
            case .automatic(let lead): L10n.t("hub.meetings.briefing.automatic", Int64(lead))
            case .writing, .scheduled, .arrived, .failed: labelKey?.resolved
            }
        }

        /// There is a post to open.
        var canOpen: Bool {
            switch self {
            case .none, .offered, .automatic, .failed: false
            case .writing(let hasPost): hasPost
            case .scheduled, .arrived: true
            }
        }

        /// "지금 준비" (or "다시 준비" after a failure) has something to do.
        var canPrepare: Bool {
            switch self {
            case .offered, .automatic, .failed: true
            case .none, .writing, .scheduled, .arrived: false
            }
        }
    }

    /// The meeting's briefing state: being written (a Task can take minutes), else from its post in the mailbox, else a failed run, else
    /// what the settings will do about it. `postState` is that post's state, nil when the Host names no post or the post is not in the
    /// mailbox list (deleted). Without `settings` (not arrived yet) a briefing not written says nothing.
    static func briefingState(of meeting: PickyMeetingSummary, postState: PickyInboxItemState?, settings: PickyMeetingSettings? = nil) -> BriefingState {
        guard meeting.status == .planned else { return .none }
        let hasPost = meeting.briefingItemId != nil && postState != nil
        if meeting.briefingWriting != nil { return .writing(hasPost: hasPost) }
        if hasPost, let postState { return postState == .scheduled ? .scheduled : .arrived }
        if meeting.briefingFailure != nil { return .failed }
        guard let settings, settings.briefings else { return .none }
        // The Host writes by itself only for a meeting with someone else in it; any other is offered like one in the asking mode.
        let hasGuests = meeting.people.contains { !$0.isSelf }
        return settings.briefingAuto && hasGuests
            ? .automatic(leadMinutes: settings.briefingLeadMinutes) : .offered(leadMinutes: settings.briefingLeadMinutes)
    }

    /// The row's second line, parts joined by a middle dot: "imported recording", the status or length, and the action progress.
    static func rowMeta(_ meeting: PickyMeetingSummary, now: Date = Date(), calendar: Calendar = .current, locale: Locale = LocaleManager.nonisolatedEffectiveLocale) -> String {
        if meeting.isVirtual { return PickyHubVirtualMeetingPresentation.rowMeta(meeting) }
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

    /// The right edge of a row: the day for an upcoming meeting, the start time of day for today's and yesterday's, and the date
    /// for an older one (its section spans several days, so a time alone would not say which).
    static func rowTime(_ meeting: PickyMeetingSummary, now: Date = Date(), calendar: Calendar = .current, locale: Locale = LocaleManager.nonisolatedEffectiveLocale) -> String {
        let date = referenceDate(meeting)
        if isUpcoming(meeting, now: now) { return dayLabel(date, now: now, calendar: calendar, locale: locale) }
        switch pastSectionKind(for: date, now: now, calendar: calendar) {
        case .upcoming, .today, .yesterday: return timeOfDay(date, calendar: calendar, locale: locale)
        case .thisWeek, .lastWeek, .month:
            return date.formatted(Date.FormatStyle(locale: locale, calendar: calendar, timeZone: calendar.timeZone).month().day())
        }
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

    /// The line under the detail's title: when it was, then who was there ("Nov 5 9:22–10:04 PM · Me, Maya"). The transcriber and the
    /// file size are facts for the info tab, not the header.
    static func headerMeta(_ meeting: PickyMeetingSummary, calendar: Calendar = .current, locale: Locale = LocaleManager.nonisolatedEffectiveLocale) -> String {
        var parts = [whenText(meeting, calendar: calendar, locale: locale)]
        if let names = attendeeNames(meeting) { parts.append(names) }
        return parts.joined(separator: " · ")
    }

    /// "Nov 4, 11:00–11:42": the date and the span of an event.
    static func eventWhenText(_ event: PickyMeetingCalendarEvent, calendar: Calendar = .current, locale: Locale = LocaleManager.nonisolatedEffectiveLocale) -> String {
        let day = event.start.formatted(Date.FormatStyle(locale: locale, calendar: calendar, timeZone: calendar.timeZone).month().day())
        return "\(day) \(timeRange(start: event.start, end: event.end, calendar: calendar, locale: locale))"
    }

    // MARK: Speaker count

    /// The numbers the 화자 수 menu offers after 자동; the Host takes no more.
    static let speakerCountChoices = Array(1...20)

    /// A text transcript carries its speakers' names and is never diarized, so it has no count to set. Neither has a meeting whose
    /// recording was deleted after it was transcribed: nothing can be transcribed again, so a count would never be used.
    static func showsSpeakerCount(_ meeting: PickyMeetingSummary, detail: PickyMeetingDetail?) -> Bool {
        // A virtual meeting's two voices are known as they are spoken: it is never diarized.
        if meeting.isTextOnly || meeting.isVirtual { return false }
        if let detail, detail.audio.isEmpty, meeting.visibleRunId != nil { return false }
        return true
    }

    /// "4명", or 자동 when the diarizer counts the voices itself.
    static func speakerCountText(_ count: Int?) -> String {
        guard let count, count > 0 else { return L10n.t("hub.meetings.info.speakers.auto") }
        return L10n.t("hub.meetings.info.speakers.count", count)
    }

    /// What follows saving a new speaker count. The count reaches only the next transcription, and nothing runs by itself.
    enum SpeakerCountFollowUp: Equatable {
        /// Work a new transcription gives up: the Host stops the run or the notes under way and starts over.
        enum Interrupted: Equatable { case transcription, notes }

        /// Not transcribed yet: the first transcription uses the count.
        case none
        /// Ask whether to transcribe again now, saying what that gives up when the meeting is busy.
        case askToTranscribeAgain(interrupts: Interrupted?)
    }

    /// Asks whenever a transcript exists or is being made, busy or not: the Host takes `retranscribeMeeting` in each of those states
    /// (it drops the run and the notes in flight). A change made seconds after naming speakers lands while the notes are rewritten,
    /// so "ready" alone would leave the most common moment without the question.
    static func speakerCountFollowUp(_ meeting: PickyMeetingSummary, detail: PickyMeetingDetail?) -> SpeakerCountFollowUp {
        guard showsSpeakerCount(meeting, detail: detail) else { return .none }
        switch meeting.status {
        case .planned, .recording, .paused: return .none
        case .transcribing: return .askToTranscribeAgain(interrupts: .transcription)
        case .summarizing: return .askToTranscribeAgain(interrupts: .notes)
        case .waitingApp, .ready, .failed: return meeting.visibleRunId != nil ? .askToTranscribeAgain(interrupts: nil) : .none
        }
    }

    static func speakerCountAskMessage(count: Int?, interrupts: SpeakerCountFollowUp.Interrupted?) -> String {
        let key = switch interrupts {
        case nil: "hub.meetings.info.speakers.ask.message"
        case .transcription: "hub.meetings.info.speakers.ask.message.transcribing"
        case .notes: "hub.meetings.info.speakers.ask.message.summarizing"
        }
        return L10n.t(key, speakerCountText(count))
    }

    /// The attendees' names, the user first as 나. nil when there are none.
    static func attendeeNames(_ meeting: PickyMeetingSummary) -> String? {
        let attendees = meeting.people
        guard !attendees.isEmpty else { return nil }
        let ordered = attendees.filter(\.isSelf) + attendees.filter { !$0.isSelf }
        return ordered.map { $0.isSelf ? L10n.t("hub.meetings.speaker.me") : $0.name }.joined(separator: ", ")
    }

    /// The names the speaker menu offers: the attendees other than the user, as their chips read them, without repeats.
    static func voiceNameChoices(_ attendees: [PickyMeetingAttendee]) -> [String] {
        var seen = Set<String>()
        return attendees.filter { !$0.isSelf }.map(AttendeeDraft.chipLabel).filter { !$0.isEmpty && seen.insert($0).inserted }
    }

    /// The one name a transcriber has on screen (design/proposals/meeting-ux-2026-11.md 0-2): "Apple", "Groq · Fast", "Groq · Accurate",
    /// or for a transcript the user imported as text, "Imported text". A Groq model the app does not know reads "Groq <model>", and
    /// any other id stands for itself. The model id belongs in help text, see `transcriberModelID`.
    static func transcriberName(_ transcriber: String) -> String {
        switch transcriber {
        case PickyMeetingTranscriber.apple: return "Apple"
        case PickyMeetingTranscriber.file: return L10n.t("hub.meetings.transcriber.file")
        case PickyMeetingTranscriber.virtual: return L10n.t("hub.meetings.virtual.transcriber")
        case PickyMeetingTranscriber.groqTurbo: return L10n.t("hub.meetings.transcriber.groqFast")
        case PickyMeetingTranscriber.groqAccurate: return L10n.t("hub.meetings.transcriber.groqAccurate")
        default:
            if PickyMeetingTranscriber.isGroq(transcriber) { return "Groq \(transcriber.dropFirst("groq:".count))" }
            return transcriber
        }
    }

    /// The model id behind a Groq transcriber's name, for a tooltip. Apple and imported text have none.
    static func transcriberModelID(_ transcriber: String) -> String? {
        PickyMeetingTranscriber.isGroq(transcriber) ? String(transcriber.dropFirst("groq:".count)) : nil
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

    /// A position written the way every position of a meeting that long is: "0:03:58" in an hour-long meeting, so a column of
    /// times lines up. Shorter meetings keep "03:58".
    static func clock(milliseconds: Int, inMeetingOf longestMilliseconds: Int) -> String {
        guard longestMilliseconds >= 3_600_000 else { return clock(milliseconds: milliseconds) }
        let total = max(0, milliseconds) / 1000
        return String(format: "%lld:%02lld:%02lld", total / 3600, (total % 3600) / 60, total % 60)
    }

    /// The widest position of a meeting that long, with every digit a zero: "00:00" under an hour, "0:00:00" past it, "00:00:00"
    /// past ten. Set in monospaced digits it is as wide as any position in the column, at any text size.
    static func clockWidthSample(inMeetingOf longestMilliseconds: Int) -> String {
        String(clock(milliseconds: longestMilliseconds, inMeetingOf: longestMilliseconds).map { $0.isNumber ? Character("0") : $0 })
    }

    /// The longest position the transcript shows: the meeting's length, or the last line when that is later.
    static func longestPosition(durationMs: Int?, segments: [PickyMeetingSegment]) -> Int {
        max(durationMs ?? 0, segments.map(\.endMs).max() ?? 0)
    }

    /// "04:12 / 42:08" above the scrubber; both sides in the meeting's own style.
    static func playerLabel(positionMs: Int, durationMs: Int) -> String {
        "\(clock(milliseconds: positionMs, inMeetingOf: durationMs)) / \(clock(milliseconds: durationMs, inMeetingOf: durationMs))"
    }

    /// Where the lines that contain `query` start, as fractions of the recording, for the marks on the scrubber.
    static func hitMarks(_ segments: [PickyMeetingSegment], query: String, durationMs: Int) -> [Double] {
        guard durationMs > 0 else { return [] }
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return [] }
        var marks: [Double] = []
        for segment in segments where segment.text.range(of: trimmed, options: [.caseInsensitive, .diacriticInsensitive]) != nil {
            let mark = min(1, max(0, Double(segment.startMs) / Double(durationMs)))
            if marks.last != mark { marks.append(mark) }
        }
        return marks
    }

    /// A diarized voice reads as the user named it (나, or the name), else "화자 2"; a line without one reads the track's 나/상대, or
    /// nothing.
    static func speakerLabel(_ speaker: PickyMeetingSpeaker?, voice: Int? = nil, voiceName: PickyMeetingVoiceName? = nil) -> String? {
        if let voice {
            if voiceName?.isMe == true { return L10n.t("hub.meetings.speaker.me") }
            if let name = voiceName?.name, !name.isEmpty { return name }
            return L10n.t("hub.meetings.speaker.voice", voice)
        }
        return switch speaker {
        case .me: L10n.t("hub.meetings.speaker.me")
        case .them: L10n.t("hub.meetings.speaker.them")
        case nil: nil
        }
    }

    // MARK: - Recording a planned meeting

    /// What a planned meeting's panel offers for recording: the switch that records it by itself before the record window, the start
    /// button inside it, and nothing once it is over (a start button then would attach whatever is recorded to a finished meeting).
    enum PlannedRecordControl: Equatable {
        case startNow
        case autoRecordSwitch
        case none
    }

    static func plannedRecordControl(_ meeting: PickyMeetingSummary, now: Date) -> PlannedRecordControl {
        switch PickyMeetingRecordWindow.phase(meeting, now: now) {
        case .notYet: .autoRecordSwitch
        case .open: .startNow
        case .over: .none
        }
    }

    /// The mic on a list row says one thing: this planned meeting records by itself. A meeting that does not has no mic.
    static func showsAutoRecordMark(_ meeting: PickyMeetingSummary) -> Bool {
        meeting.status == .planned && meeting.recordsAutomatically
    }

    // MARK: - Context and memo on the notes tab

    /// A meeting with notes shows its 맥락 and 메모 as one collapsed row under the results; one that is not finished (planned,
    /// recording, summarizing, failed, waiting) has them open, since writing them is what the tab is for then.
    static func documentsStartExpanded(_ meeting: PickyMeetingSummary) -> Bool {
        meeting.status != .ready
    }

    /// The first readable line of a Markdown document: headings and blank lines are skipped, list and task markers and bold marks
    /// are dropped. nil when nothing is left.
    static func documentPreviewLine(_ markdown: String?) -> String? {
        guard let markdown else { return nil }
        for raw in markdown.split(whereSeparator: \.isNewline) {
            var line = raw.trimmingCharacters(in: .whitespaces)
            if line.isEmpty || line.hasPrefix("#") { continue }
            for marker in ["- [ ] ", "- [x] ", "- [X] ", "- ", "* ", "+ "] where line.hasPrefix(marker) {
                line = String(line.dropFirst(marker.count))
                break
            }
            line = line.replacingOccurrences(of: "**", with: "").trimmingCharacters(in: .whitespaces)
            if !line.isEmpty { return line }
        }
        return nil
    }

    /// The collapsed row's one line: the first line of the context, then of the memo, joined by " · ". nil when both are empty.
    static func documentsPreview(context: String?, memo: String?) -> String? {
        let parts = [documentPreviewLine(context), documentPreviewLine(memo)].compactMap { $0 }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    // MARK: - Naming speakers

    /// A voice counts as named once the user said it is them or gave it a name; "화자 2" is the label of one that is not.
    static func isVoiceNamed(_ voice: PickyMeetingVoiceName?) -> Bool {
        guard let voice else { return false }
        return voice.isMe || !(voice.name ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    /// Whether some line of the transcript is said by a diarized voice nobody named yet.
    static func hasUnnamedVoice(_ segments: [PickyMeetingSegment], names: (Int) -> PickyMeetingVoiceName?) -> Bool {
        segments.contains { segment in segment.voice.map { !isVoiceNamed(names($0)) } ?? false }
    }

    /// Naming a voice of this run makes the Host write the notes again: the run is the one the notes come from and the meeting has
    /// its transcript to read (it is finished, failed, or writing them already).
    static func namingRewritesNotes(_ meeting: PickyMeetingSummary, runID: String) -> Bool {
        runID == meeting.visibleRunId && [.ready, .failed, .summarizing].contains(meeting.status)
    }

    // MARK: - What a meeting is doing

    /// A line that says what the meeting waits for or why it failed, for the detail's banner. nil when it is ready or planned.
    /// A recording meeting's banner carries how long it has been recording: `liveElapsed`, the capture's own clock (which stops while
    /// paused, as the dock and the card read it), or without it the time since the meeting started as of `now`.
    static func banner(_ meeting: PickyMeetingSummary, now: Date = Date(), liveElapsed: TimeInterval? = nil, calendar: Calendar = .current, locale: Locale = LocaleManager.nonisolatedEffectiveLocale) -> String? {
        if let resumeAt = groqBudgetResumeAt(meeting) {
            return L10n.t("hub.meetings.banner.waitingBudget", timeOfDay(resumeAt, calendar: calendar, locale: locale))
        }
        switch meeting.status {
        case .recording:
            let elapsed = liveElapsed ?? now.timeIntervalSince(meeting.startedAt ?? meeting.createdAt)
            return L10n.t("hub.meetings.banner.recording", PickyMeetingTimeFormat.elapsed(elapsed) as NSString)
        case .paused: return L10n.t("hub.meetings.banner.paused")
        case .transcribing: return L10n.t("hub.meetings.banner.transcribing")
        case .waitingApp: return L10n.t("hub.meetings.banner.waitingApp")
        case .summarizing: return L10n.t("hub.meetings.banner.summarizing")
        case .failed:
            let step: PickyMeetingFailureCopy.Step? = switch retry(for: meeting) {
            case .summarize: .summarize
            case .retranscribe: .transcribe
            case nil: nil
            }
            return PickyMeetingFailureCopy.meetingFailure(meeting.failure, step: step, isVirtual: meeting.isVirtual).text
        case .planned, .ready: return nil
        }
    }

    /// The banner of a meeting that is being recorded (or is paused) offers its meeting card in the dock: the live transcript and the
    /// way to end the recording are there, not on this page.
    static func canOpenMeetingCard(_ meeting: PickyMeetingSummary) -> Bool {
        meeting.status == .recording || meeting.status == .paused
    }

    /// Work in progress shows a spinner beside its banner; a wait for Groq's next share is not work.
    static func isWorking(_ meeting: PickyMeetingSummary) -> Bool {
        guard groqBudgetResumeAt(meeting) == nil else { return false }
        switch meeting.status {
        case .transcribing, .summarizing: return true
        default: return false
        }
    }

    /// When a Groq transcription resumes after its budget wait. The Host keeps such a meeting `transcribing` with the wait
    /// beside it (or `waitingApp` when the app is not there to continue), the same rule the dock row follows.
    private static func groqBudgetResumeAt(_ meeting: PickyMeetingSummary) -> Date? {
        switch meeting.status {
        case .transcribing, .waitingApp, .summarizing:
            guard meeting.wait?.reason == .groqBudget else { return nil }
            return meeting.wait?.resumeAt
        default: return nil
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
        // A virtual meeting has nothing to transcribe: without a transcript, "이어서 대화" is the way on.
        if meeting.isVirtual { return meeting.visibleRunId != nil ? .summarize : nil }
        return meeting.visibleRunId != nil ? .summarize : .retranscribe
    }

    // MARK: - Transcript

    /// How many lines the Host marked as probably not speech (a prompt said back, a loop, "감사합니다" in silence).
    static func unclearLineCount(_ segments: [PickyMeetingSegment]) -> Int {
        segments.filter { $0.suspect == true }.count
    }

    /// The lines the transcript tab lists: without the unclear ones until the user asks for them. Everything that is indexed by
    /// line (action tags, find marks, the scroll target) works on this list, so a hidden line never shifts them.
    static func listedSegments(_ segments: [PickyMeetingSegment], showsUnclear: Bool) -> [PickyMeetingSegment] {
        showsUnclear ? segments : segments.filter { $0.suspect != true }
    }

    /// The footer toggle's label: how many unclear lines there are to show, or the way to hide them again.
    static func unclearToggleTitle(count: Int, isShowing: Bool) -> String {
        if isShowing { return L10n.t("hub.meetings.transcript.unclear.hide") }
        return count == 1 ? L10n.t("hub.meetings.transcript.unclear.showOne") : L10n.t("hub.meetings.transcript.unclear.show", count)
    }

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
            case .meetingMemoChanged: return L10n.t("hub.meetings.error.memoChanged")
            case .meetingImportInvalid: return L10n.t("hub.meetings.error.importInvalid")
            case .meetingWriteFailed: return L10n.t("hub.meetings.error.writeFailed")
            case .meetingsUnavailable: return L10n.t("hub.meetings.error.unavailable")
            case .meetingPersonaNotFound: return L10n.t("hub.meetings.virtual.error.personaNotFound")
            case .meetingInvalid, .meetingRemoteRefused, .meetingCallerRejected, .none: return L10n.t("hub.meetings.error.generic")
            }
        }
    }

    // MARK: - Importing

    /// Text transcripts the Host reads as they are (no audio): exports of Clova Note, Zoom, Teams, and subtitle files.
    static let textTranscriptExtensions: Set<String> = ["txt", "md", "srt", "vtt"]

    /// The file types the open panel lets through besides audio and video.
    static var textTranscriptContentTypes: [UTType] { textTranscriptExtensions.sorted().compactMap { UTType(filenameExtension: $0) } }

    static func isTextTranscript(_ url: URL) -> Bool {
        url.isFileURL && textTranscriptExtensions.contains(url.pathExtension.lowercased())
    }

    /// Whether a file looks like audio, video, or a text transcript, which is what the Host can open. The Host has the last word.
    static func isImportable(_ url: URL) -> Bool {
        if isTextTranscript(url) { return true }
        guard url.isFileURL, let type = UTType(filenameExtension: url.pathExtension) else { return false }
        return type.conforms(to: .audio) || type.conforms(to: .movie) || type.conforms(to: .audiovisualContent)
    }

    /// The planned meetings whose time overlaps the recording, best overlap first. The recording starts at `recordedAt` and runs
    /// `durationMs` (a minute at least, so a clip still finds the meeting it was made in).
    static func overlappingPlanned(_ meetings: [PickyMeetingSummary], recordedAt: Date, durationMs: Int, limit: Int = 3) -> [PickyMeetingSummary] {
        let recordingEnd = recordedAt.addingTimeInterval(max(60, Double(durationMs) / 1_000))
        let overlaps: [(meeting: PickyMeetingSummary, seconds: TimeInterval)] = meetings.compactMap { meeting in
            guard meeting.status == .planned, let event = meeting.event else { return nil }
            let end = event.end ?? event.start.addingTimeInterval(3_600)
            let overlap = min(end, recordingEnd).timeIntervalSince(max(event.start, recordedAt))
            return overlap > 0 ? (meeting, overlap) : nil
        }
        return overlaps.sorted { $0.seconds > $1.seconds }.prefix(limit).map(\.meeting)
    }

    /// What `importMeeting` is sent for one file and the user's choices. A text transcript is never transcribed, so it carries no
    /// transcriber.
    struct ImportArguments: Equatable {
        var event: PickyMeetingCalendarEvent?
        var transcriber: String?
        /// When the recording was made, as the sheet read it (the recording's own metadata before the file's dates). Without it the
        /// Host takes the file's dates, which are when a downloaded file reached this Mac.
        var at: Date?
    }

    static func importArguments(isText: Bool, plannedEvent: PickyMeetingCalendarEvent?, transcriber: String, recordedAt: Date? = nil) -> ImportArguments {
        ImportArguments(event: plannedEvent, transcriber: isText ? nil : transcriber, at: isText ? nil : recordedAt)
    }

    /// The transcriber a meeting is transcribed again with unless the user picks another: the one it was transcribed with, else the
    /// setting, as long as it is one the chooser lists.
    static func defaultRetranscriber(meeting: PickyMeetingSummary, setting: String?) -> String {
        if let own = meeting.transcriber, transcriberChoices.contains(own) { return own }
        return defaultImportTranscriber(setting: setting)
    }

    /// The transcriber the import starts on: the setting, as long as it is one the sheet lists.
    static func defaultImportTranscriber(setting: String?) -> String {
        guard let setting, transcriberChoices.contains(setting) else { return PickyMeetingTranscriber.apple }
        return setting
    }

    /// "44분 · 42MB · 11월 3일 17:02에 녹음" for audio; the size alone for a text file.
    static func importMeta(durationMs: Int?, bytes: Int, recordedAt: Date?, calendar: Calendar = .current, locale: Locale = LocaleManager.nonisolatedEffectiveLocale) -> String {
        var parts: [String] = []
        if let durationMs { parts.append(durationText(milliseconds: durationMs)) }
        parts.append(sizeText(bytes))
        if durationMs != nil, let recordedAt {
            let day = recordedAt.formatted(Date.FormatStyle(locale: locale, calendar: calendar, timeZone: calendar.timeZone).month().day())
            parts.append(L10n.t("hub.meetings.import.sheet.recordedAt", "\(day) \(timeOfDay(recordedAt, calendar: calendar, locale: locale))" as NSString))
        }
        return parts.joined(separator: " · ")
    }

    // MARK: - Memo

    /// How the memo changed while the user edited it: not at all, by lines the meeting card added at the end (saving keeps them),
    /// or otherwise (saving would be refused).
    enum DocumentEditState: Equatable {
        case unchanged
        case appended(Int)
        case changed
    }

    static func documentEditState(base: String, current: String) -> DocumentEditState {
        let base = normalizedDocument(base)
        let current = normalizedDocument(current)
        guard current != base else { return .unchanged }
        // Only whole lines after the old end count as added, as the Host decides: a longer last line is an edit.
        guard current.hasPrefix(base), base.isEmpty || current.dropFirst(base.count).hasPrefix("\n") else { return .changed }
        let added = current.dropFirst(base.count).split(separator: "\n").filter { !$0.trimmingCharacters(in: .whitespaces).isEmpty }
        return added.isEmpty ? .unchanged : .appended(added.count)
    }

    private static func normalizedDocument(_ text: String) -> String {
        text.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// The recording time a memo written now belongs at (`04:12`), while the meeting records; nil otherwise.
    static func memoTimeNow(_ summary: PickyMeetingSummary, now: Date) -> String? {
        PickyMeetingPresentationBuilder.memoPosition(of: summary, live: nil, now: now).map { clock(milliseconds: $0) }
    }

    // MARK: - Time, attendees, and event

    /// What the time editor holds: when the meeting started. The end is the start plus the recording's length, so only the start moves.
    struct TimeDraft: Equatable {
        var start: Date
        /// How long the recording runs; nil when it is not known.
        let length: TimeInterval?

        init(meeting: PickyMeetingSummary, start: Date? = nil) {
            self.start = start ?? PickyHubMeetingsPresentation.referenceDate(meeting)
            if let duration = meeting.durationMs, duration > 0 {
                length = TimeInterval(duration) / 1_000
            } else if let started = meeting.startedAt, let ended = meeting.endedAt, ended > started {
                length = ended.timeIntervalSince(started)
            } else {
                length = nil
            }
        }

        var end: Date? { length.map { start.addingTimeInterval($0) } }

        /// Moves the meeting to another day at the same time of day.
        mutating func moveToDay(of day: Date, calendar: Calendar = .current) {
            start = TimeText.sameTime(as: start, on: day, calendar: calendar)
        }

        /// The start menu's step: a recording rarely starts on the half hour, so the menu goes by five minutes.
        static let startStep: TimeInterval = 5 * 60

        /// The start times the menu offers on the draft's day, every five minutes, with the current one where it falls.
        func startChoices(calendar: Calendar = .current) -> [Date] {
            let day = calendar.startOfDay(for: start)
            let slots = stride(from: 0, to: 24 * 3_600, by: Self.startStep).map { day.addingTimeInterval($0) }
            return Set(slots + [start]).sorted()
        }

        /// Takes the hour and minute of `time`, on the day the draft has; seconds go, as a typed time has none.
        mutating func setTimeOfDay(from time: Date, calendar: Calendar = .current) {
            let parts = calendar.dateComponents([.hour, .minute], from: time)
            let day = calendar.startOfDay(for: start)
            start = calendar.date(byAdding: parts, to: day) ?? start
        }
    }

    /// What the attendee editor holds: the chips, and what is typed and not a chip yet. Saving includes what is typed.
    struct AttendeeDraft: Equatable {
        var attendees: [PickyMeetingAttendee]
        var pendingAttendees = ""

        init(attendees: [PickyMeetingAttendee]) {
            self.attendees = attendees
        }

        /// The list to save, with what is typed.
        var saved: [PickyMeetingAttendee] {
            var copy = self
            copy.commitPendingAttendees()
            return copy.attendees
        }

        /// Turns what is typed into chips. Someone already on the list is not added twice.
        mutating func commitPendingAttendees() {
            for attendee in Self.parseAttendees(pendingAttendees) where !attendees.contains(where: { Self.isSamePerson($0, attendee) }) {
                attendees.append(attendee)
            }
            pendingAttendees = ""
        }

        /// What a chip says: the name, or the address when the name is the address or missing.
        static func chipLabel(_ attendee: PickyMeetingAttendee) -> String {
            if attendee.isSelf { return L10n.t("hub.meetings.speaker.me") }
            let email = attendee.email ?? ""
            let name = attendee.name.trimmingCharacters(in: .whitespaces)
            return name.isEmpty || name.caseInsensitiveCompare(email) == .orderedSame ? (email.isEmpty ? name : email) : name
        }

        private static func isSamePerson(_ a: PickyMeetingAttendee, _ b: PickyMeetingAttendee) -> Bool {
            if let x = a.email, let y = b.email, !x.isEmpty, !y.isEmpty { return x.caseInsensitiveCompare(y) == .orderedSame }
            return a.email == nil && b.email == nil && a.name == b.name
        }

        /// Names split at commas or line breaks; `<address>` after a name is that attendee's email, and a bare address is both.
        static func parseAttendees(_ text: String) -> [PickyMeetingAttendee] {
            text.split(whereSeparator: { $0 == "," || $0 == "\n" }).compactMap { part in
                let item = part.trimmingCharacters(in: .whitespacesAndNewlines)
                guard !item.isEmpty else { return nil }
                if let open = item.lastIndex(of: "<"), item.hasSuffix(">") {
                    let email = String(item[item.index(after: open)..<item.index(before: item.endIndex)]).trimmingCharacters(in: .whitespaces)
                    let name = String(item[..<open]).trimmingCharacters(in: .whitespaces)
                    return PickyMeetingAttendee(name: name.isEmpty ? email : name, email: email.isEmpty ? nil : email)
                }
                if item.contains("@"), !item.contains(" ") { return PickyMeetingAttendee(name: item, email: item) }
                return PickyMeetingAttendee(name: item)
            }
        }
    }

    /// The words the time editor and the event picker use for days, times, and lengths.
    enum TimeText {
        /// "11월 5일 (목)", with the year when it is not this year.
        static func dayText(_ date: Date, now: Date = Date(), calendar: Calendar = .current, locale: Locale = LocaleManager.nonisolatedEffectiveLocale) -> String {
            let formatter = DateFormatter()
            formatter.locale = locale
            formatter.calendar = calendar
            formatter.timeZone = calendar.timeZone
            let sameYear = calendar.component(.year, from: date) == calendar.component(.year, from: now)
            formatter.setLocalizedDateFormatFromTemplate(sameYear ? "MMMdEEE" : "yMMMdEEE")
            return formatter.string(from: date)
        }

        /// "오후 4:00".
        static func timeText(_ date: Date, calendar: Calendar = .current, locale: Locale = LocaleManager.nonisolatedEffectiveLocale) -> String {
            date.formatted(Date.FormatStyle(date: .omitted, time: .shortened, locale: locale, calendar: calendar, timeZone: calendar.timeZone))
        }

        /// "1시간 30분".
        static func durationText(_ duration: TimeInterval, calendar: Calendar = .current, locale: Locale = LocaleManager.nonisolatedEffectiveLocale) -> String {
            var localized = calendar
            localized.locale = locale
            let formatter = DateComponentsFormatter()
            formatter.calendar = localized
            formatter.unitsStyle = .short
            formatter.allowedUnits = duration >= 86_400 ? [.day, .hour, .minute] : [.hour, .minute]
            formatter.maximumUnitCount = 2
            return formatter.string(from: duration) ?? ""
        }

        /// The end time: the time, with the day in front when it is not the start's day.
        static func endText(start: Date, end: Date, now: Date = Date(), calendar: Calendar = .current, locale: Locale = LocaleManager.nonisolatedEffectiveLocale) -> String {
            let time = timeText(end, calendar: calendar, locale: locale)
            return calendar.isDate(end, inSameDayAs: start) ? time : "\(dayText(end, now: now, calendar: calendar, locale: locale)) \(time)"
        }

        static func sameTime(as date: Date, on day: Date, calendar: Calendar = .current) -> Date {
            let time = calendar.dateComponents([.hour, .minute, .second], from: date)
            let base = calendar.startOfDay(for: day)
            return calendar.date(byAdding: time, to: base) ?? base
        }
    }

    /// The start of the linked Google event, when the meeting was recorded at another time: the info tab offers to move the meeting to
    /// it. Nil while recording, for a planned meeting (it is its event), or when they start within the same minute.
    static func eventStartToOffer(_ meeting: PickyMeetingSummary) -> Date? {
        guard canEditTime(meeting), let event = meeting.event, event.origin == .google, let started = meeting.startedAt else { return nil }
        return abs(event.start.timeIntervalSince(started)) >= 60 ? event.start : nil
    }

    /// Whether the meeting's start can be changed: a recorded or imported meeting that is not being recorded.
    static func canEditTime(_ meeting: PickyMeetingSummary) -> Bool {
        switch meeting.status {
        case .planned, .recording, .paused: false
        default: true
        }
    }

    /// One Google event in the picker: whether it overlaps the recording, and the meeting that already has it.
    struct EventChoice: Identifiable, Equatable {
        let event: PickyCalendarEvent
        let overlapsRecording: Bool
        /// A recorded or imported meeting linked to it; the Host refuses to link it to a second one.
        let takenBy: String?
        var id: String { event.ref }
        var isPickable: Bool { takenBy == nil }
    }

    /// The events of one day the picker lists, in time order, without all-day and cancelled ones. An event that overlaps the
    /// recording is marked, and one linked to another recorded or imported meeting cannot be picked (the meeting's own can).
    static func eventChoices(_ events: [PickyCalendarEvent], for meeting: PickyMeetingSummary, meetings: [PickyMeetingSummary]) -> [EventChoice] {
        var taken: [String: String] = [:]
        for other in meetings where other.id != meeting.id && other.status != .planned {
            if let ref = other.event?.ref { taken[ref] = other.title }
        }
        let start = referenceDate(meeting)
        let end = meeting.endedAt ?? meeting.durationMs.map { start.addingTimeInterval(TimeInterval($0) / 1_000) } ?? start.addingTimeInterval(60)
        return events
            .filter { !$0.allDay && $0.status != .cancelled }
            .sorted { $0.start < $1.start }
            .map { event in
                let eventEnd = event.end ?? event.start.addingTimeInterval(3_600)
                let overlaps = min(eventEnd, end) > max(event.start, start)
                return EventChoice(event: event, overlapsRecording: overlaps, takenBy: taken[event.ref])
            }
    }

    /// What the picker selects when it opens: the meeting's own event, else the pickable event that overlaps the recording most.
    static func initialEventChoice(_ choices: [EventChoice], for meeting: PickyMeetingSummary) -> String? {
        if let ref = meeting.event?.ref, choices.contains(where: { $0.id == ref }) { return ref }
        let start = referenceDate(meeting)
        let end = meeting.endedAt ?? start.addingTimeInterval(60)
        return choices.filter { $0.isPickable && $0.overlapsRecording }.max { overlap($0, start, end) < overlap($1, start, end) }?.id
    }

    private static func overlap(_ choice: EventChoice, _ start: Date, _ end: Date) -> TimeInterval {
        min(choice.event.end ?? choice.event.start.addingTimeInterval(3_600), end).timeIntervalSince(max(choice.event.start, start))
    }

    /// Where an event came from, for the line under its title. Nil for the user's own.
    static func eventOriginLabel(_ origin: PickyMeetingCalendarEventOrigin) -> String? {
        switch origin {
        case .manual: nil
        case .screen: L10n.t("hub.meetings.event.origin.screen")
        case .google: L10n.t("hub.meetings.event.origin.google")
        }
    }

    /// Whether the event on the info tab can be linked, changed, or unlinked. A planned meeting is its event: the Host refuses.
    static func canEditEvent(_ meeting: PickyMeetingSummary) -> Bool {
        meeting.status != .planned && !meeting.isVirtual
    }

    /// Whether the transcript tab can play and transcribe again: a meeting imported as text has no audio.
    static func hasAudio(_ meeting: PickyMeetingSummary, detail: PickyMeetingDetail?) -> Bool {
        !meeting.isTextOnly && !(detail?.audio.isEmpty ?? true)
    }

    /// "다시 정리" in the detail's menu: the notes can be written again once the meeting is finished and has a transcript to read.
    static func canSummarizeAgain(_ meeting: PickyMeetingSummary) -> Bool {
        meeting.status == .ready && meeting.visibleRunId != nil
    }

    /// "다시 받아쓰기" in the detail's menu: a finished (or failed) meeting whose recording is still there. Text imports and meetings
    /// that are recording, waiting, or being worked on have nothing to transcribe again.
    static func canTranscribeAgain(_ meeting: PickyMeetingSummary, detail: PickyMeetingDetail?) -> Bool {
        // A virtual meeting's transcript was written as it was spoken; the Host refuses to transcribe it again.
        !meeting.isVirtual && (meeting.status == .ready || meeting.status == .failed) && hasAudio(meeting, detail: detail)
    }

    /// The "보고 있는 받아쓰기" line and its picker only matter when there is a run to pick besides the one shown.
    static func showsRunChoice(_ runs: [PickyMeetingTranscriptRun]) -> Bool {
        runs.filter { $0.state == .done }.count > 1
    }

    // MARK: - Transcribers

    /// The transcribers a person can pick, in the order the settings picker lists them.
    static let transcriberChoices = [PickyMeetingTranscriber.apple, PickyMeetingTranscriber.groqTurbo, PickyMeetingTranscriber.groqAccurate]
}
