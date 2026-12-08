//
//  PickyMeetingHubPresentationTests.swift
//  PickyTests
//
//  What the Hub's meetings page decides before it draws: which section a meeting sits in, what a failed meeting's button does,
//  what an action's chip does, where an action is tagged in the transcript, which transcript run is shown, and which files can
//  be imported. Wording is not asserted: strings come from the catalog.
//

import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyMeetingHubPresentationTests {
    private var calendar: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Asia/Seoul")!
        return calendar
    }

    /// Wednesday 2026-11-04 14:00 in Seoul.
    private var now: Date { calendar.date(from: DateComponents(year: 2026, month: 11, day: 4, hour: 14))! }

    private func at(_ dayOffset: Int, _ hour: Int, _ minute: Int = 0) -> Date {
        let day = calendar.date(byAdding: .day, value: dayOffset, to: calendar.startOfDay(for: now))!
        return calendar.date(byAdding: .minute, value: hour * 60 + minute, to: day)!
    }

    private func meeting(
        _ id: String,
        status: PickyMeetingStatus = .ready,
        source: PickyMeetingSource = .recorded,
        startedAt: Date? = nil,
        event: PickyMeetingCalendarEvent? = nil,
        createdAt: Date? = nil,
        visibleRunId: String? = nil
    ) -> PickyMeetingSummary {
        PickyMeetingSummary(
            id: id, title: id, source: source, status: status, startedAt: startedAt, event: event,
            visibleRunId: visibleRunId, createdAt: createdAt ?? startedAt ?? at(0, 0)
        )
    }

    private func sections(_ meetings: [PickyMeetingSummary]) -> [PickyHubMeetingsPresentation.SectionKind: [String]] {
        Dictionary(uniqueKeysWithValues: PickyHubMeetingsPresentation.sections(meetings, now: now, calendar: calendar).map { ($0.kind, $0.meetings.map(\.id)) })
    }

    // MARK: - Recording a planned meeting

    @Test func aPlannedMeetingOffersStartInsideItsRecordWindowAndTheSwitchBeforeIt() {
        func planned(start: Date, autoRecord: Bool? = nil) -> PickyMeetingSummary {
            PickyMeetingSummary(
                id: "p", title: "p", source: .planned, status: .planned,
                event: PickyMeetingCalendarEvent(title: "p", start: start, end: start.addingTimeInterval(3_600)),
                autoRecord: autoRecord, createdAt: at(0, 0)
            )
        }
        // Ten minutes before the start is inside the window, a minute earlier is not.
        #expect(PickyHubMeetingsPresentation.plannedRecordControl(planned(start: at(0, 14, 10)), now: now) == .startNow)
        #expect(PickyHubMeetingsPresentation.plannedRecordControl(planned(start: at(0, 14, 11)), now: now) == .autoRecordSwitch)
        #expect(PickyHubMeetingsPresentation.plannedRecordControl(planned(start: at(1, 10)), now: now) == .autoRecordSwitch)
        // It has begun and is not over.
        #expect(PickyHubMeetingsPresentation.plannedRecordControl(planned(start: at(0, 13, 30)), now: now) == .startNow)
        // It is over: a start button would attach what is recorded now to a finished meeting, and a switch could not fire any more.
        #expect(PickyHubMeetingsPresentation.plannedRecordControl(planned(start: at(0, 11)), now: now) == .none)
        #expect(PickyHubMeetingsPresentation.plannedRecordControl(planned(start: at(-1, 14)), now: now) == .none)
    }

    @Test func theListMarksOnlyAPlannedMeetingThatRecordsByItself() {
        func planned(autoRecord: Bool?) -> PickyMeetingSummary {
            PickyMeetingSummary(id: "p", title: "p", source: .planned, status: .planned, autoRecord: autoRecord, createdAt: at(0, 0))
        }
        #expect(PickyHubMeetingsPresentation.showsAutoRecordMark(planned(autoRecord: true)))
        #expect(!PickyHubMeetingsPresentation.showsAutoRecordMark(planned(autoRecord: false)))
        #expect(!PickyHubMeetingsPresentation.showsAutoRecordMark(planned(autoRecord: nil)))
    }

    // MARK: - Context and memo on the notes tab

    @Test func contextAndMemoStartFoldedOnlyOnAFinishedMeeting() {
        for status in [PickyMeetingStatus.planned, .recording, .paused, .transcribing, .summarizing, .failed, .waitingApp] {
            #expect(PickyHubMeetingsPresentation.documentsStartExpanded(meeting("m", status: status)), "\(status) keeps them open")
        }
        #expect(!PickyHubMeetingsPresentation.documentsStartExpanded(meeting("m", status: .ready)))
    }

    @Test func theFoldedRowPreviewsTheFirstReadableLineOfContextThenMemo() {
        let context = "## People\n\n- Maya: PM\n- **Altos**: client"
        let memo = "\n- [ ] 04:12 check the **VAT** line\n- later"
        #expect(PickyHubMeetingsPresentation.documentsPreview(context: context, memo: memo) == "Maya: PM \u{00B7} 04:12 check the VAT line")
        #expect(PickyHubMeetingsPresentation.documentsPreview(context: nil, memo: memo) == "04:12 check the VAT line")
        #expect(PickyHubMeetingsPresentation.documentsPreview(context: "## Only a heading\n\n", memo: "   \n") == nil)
        #expect(PickyHubMeetingsPresentation.documentsPreview(context: nil, memo: nil) == nil)
    }

    // MARK: - Naming speakers

    @Test func aVoiceIsNamedOnceItIsTheUserOrHasANonBlankName() {
        #expect(!PickyHubMeetingsPresentation.isVoiceNamed(nil))
        #expect(!PickyHubMeetingsPresentation.isVoiceNamed(PickyMeetingVoiceName(voice: 1, name: "  ")))
        #expect(PickyHubMeetingsPresentation.isVoiceNamed(PickyMeetingVoiceName(voice: 1, name: "Maya")))
        #expect(PickyHubMeetingsPresentation.isVoiceNamed(PickyMeetingVoiceName(voice: 1, me: true)))
    }

    @Test func theNamingHintHoldsUntilEveryDiarizedVoiceHasAName() {
        let lines = [
            PickyMeetingSegment(startMs: 0, endMs: 1_000, speaker: .me, text: "track line without a voice"),
            PickyMeetingSegment(startMs: 1_000, endMs: 2_000, voice: 1, text: "a"),
            PickyMeetingSegment(startMs: 2_000, endMs: 3_000, voice: 2, text: "b"),
        ]
        var names: [Int: PickyMeetingVoiceName] = [1: PickyMeetingVoiceName(voice: 1, me: true)]
        #expect(PickyHubMeetingsPresentation.hasUnnamedVoice(lines) { names[$0] })
        names[2] = PickyMeetingVoiceName(voice: 2, name: "Maya")
        #expect(!PickyHubMeetingsPresentation.hasUnnamedVoice(lines) { names[$0] })
        #expect(!PickyHubMeetingsPresentation.hasUnnamedVoice([lines[0]]) { _ in nil })
    }

    @Test func namingRewritesTheNotesOnlyForTheRunTheyComeFromOnAMeetingWithATranscript() {
        #expect(PickyHubMeetingsPresentation.namingRewritesNotes(meeting("m", status: .ready, visibleRunId: "r1"), runID: "r1"))
        #expect(PickyHubMeetingsPresentation.namingRewritesNotes(meeting("m", status: .summarizing, visibleRunId: "r1"), runID: "r1"))
        #expect(PickyHubMeetingsPresentation.namingRewritesNotes(meeting("m", status: .failed, visibleRunId: "r1"), runID: "r1"))
        #expect(!PickyHubMeetingsPresentation.namingRewritesNotes(meeting("m", status: .ready, visibleRunId: "r1"), runID: "r2"))
        #expect(!PickyHubMeetingsPresentation.namingRewritesNotes(meeting("m", status: .transcribing, visibleRunId: "r1"), runID: "r1"))
    }

    // MARK: - Recording banner

    @Test func aRecordingMeetingsBannerCountsItsTimeUpAndOnlyARecordedOrPausedOneOffersItsCard() {
        let started = at(0, 13, 36)
        let recording = meeting("r", status: .recording, startedAt: started)
        let banner = PickyHubMeetingsPresentation.banner(recording, now: started.addingTimeInterval(23 * 60 + 41), calendar: calendar)
        #expect(banner?.contains("23:41") == true)
        #expect(PickyHubMeetingsPresentation.banner(recording, now: started.addingTimeInterval(3_761), calendar: calendar)?.contains("1:02:41") == true)

        // A paused meeting's banner has no clock to count: it says it is paused.
        let paused = PickyHubMeetingsPresentation.banner(meeting("p", status: .paused, startedAt: started), now: started.addingTimeInterval(600), calendar: calendar)
        #expect(paused == L10n.t("hub.meetings.banner.paused"))

        for status in [PickyMeetingStatus.recording, .paused] {
            #expect(PickyHubMeetingsPresentation.canOpenMeetingCard(meeting("m", status: status)))
        }
        for status in [PickyMeetingStatus.planned, .transcribing, .summarizing, .ready, .failed, .waitingApp] {
            #expect(!PickyHubMeetingsPresentation.canOpenMeetingCard(meeting("m", status: status)))
        }
    }

    @Test func theRecordingBannerReadsTheCapturesClockWhenThereIsOneAndTheStartTimeWhenNot() {
        let started = at(0, 13, 36)
        let recording = meeting("r", status: .recording, startedAt: started)
        let now = started.addingTimeInterval(30 * 60)
        // Half an hour after the start, but the capture was paused for a while: the banner agrees with the dock and the card.
        #expect(PickyHubMeetingsPresentation.banner(recording, now: now, liveElapsed: 23 * 60 + 41, calendar: calendar)?.contains("23:41") == true)
        #expect(PickyHubMeetingsPresentation.banner(recording, now: now, liveElapsed: nil, calendar: calendar)?.contains("30:00") == true)
        // Paused or finished, the banner has no clock to follow.
        let paused = meeting("p", status: .paused, startedAt: started)
        #expect(PickyHubMeetingsPresentation.banner(paused, now: now, liveElapsed: 60, calendar: calendar) == L10n.t("hub.meetings.banner.paused"))
    }

    // MARK: - Sections

    @Test func meetingsSitInTheDayTheyStartedAndRecordedAndImportedShareTheLists() {
        let result = sections([
            meeting("today-early", startedAt: at(0, 9)),
            meeting("today-late", startedAt: at(0, 11)),
            meeting("imported-yesterday", source: .imported, startedAt: at(-1, 17, 2)),
            meeting("recorded-yesterday", startedAt: at(-1, 14)),
            meeting("old", startedAt: at(-5, 10)),
        ])
        #expect(result[.today] == ["today-late", "today-early"])
        #expect(result[.yesterday] == ["imported-yesterday", "recorded-yesterday"])
        #expect(result[.lastWeek] == ["old"])
        #expect(result[.upcoming] == nil)
    }

    @Test func plannedMeetingsAreUpcomingSoonestFirstUntilTheyHaveEnded() {
        func planned(_ id: String, start: Date, end: Date?) -> PickyMeetingSummary {
            meeting(id, status: .planned, source: .planned, event: PickyMeetingCalendarEvent(title: id, start: start, end: end))
        }
        let result = sections([
            planned("later", start: at(2, 15), end: at(2, 16)),
            planned("soon", start: at(0, 15, 30), end: at(0, 16)),
            planned("missed", start: at(0, 9), end: at(0, 10)),
            planned("no-end-still-within-the-hour", start: at(0, 13, 30), end: nil),
        ])
        #expect(result[.upcoming] == ["no-end-still-within-the-hour", "soon", "later"])
        // A planned meeting whose time passed without a recording drops into its own day.
        #expect(result[.today] == ["missed"])
    }

    @Test func aRecordingMeetingIsInTodayAndAnImportWithoutARecordingTimeUsesTheDayItWasAdded() {
        let result = sections([
            meeting("recording", status: .recording, startedAt: at(0, 13, 55)),
            meeting("imported-no-time", source: .imported, createdAt: at(-1, 9)),
        ])
        #expect(result[.today] == ["recording"])
        #expect(result[.yesterday] == ["imported-no-time"])
    }

    @Test func emptySectionsAreLeftOut() {
        #expect(PickyHubMeetingsPresentation.sections([], now: now, calendar: calendar).isEmpty)
        #expect(PickyHubMeetingsPresentation.sections([meeting("a", startedAt: at(-9, 10))], now: now, calendar: calendar).map(\.kind) == [.lastWeek])
    }

    /// `now` is Wednesday 2026-11-04 and the week starts on Sunday the 1st.
    @Test func olderMeetingsAreSplitByWeekAndThenByMonthNewestFirst() {
        let result = PickyHubMeetingsPresentation.sections([
            meeting("september", startedAt: at(-40, 10)),
            meeting("october-early", startedAt: at(-20, 10)),
            meeting("last-week-saturday", startedAt: at(-4, 10)),
            meeting("this-week-sunday", startedAt: at(-3, 10)),
            meeting("this-week-monday", startedAt: at(-2, 10)),
            meeting("last-week-sunday", startedAt: at(-10, 10)),
            meeting("october-late", startedAt: at(-11, 10)),
            meeting("last-year", startedAt: at(-330, 10)),
        ], now: now, calendar: calendar)
        #expect(result.map(\.kind) == [
            .thisWeek, .lastWeek, .month(year: 2026, month: 10), .month(year: 2026, month: 9), .month(year: 2025, month: 12),
        ])
        #expect(result.map { $0.meetings.map(\.id) } == [
            ["this-week-monday", "this-week-sunday"], ["last-week-saturday", "last-week-sunday"],
            ["october-late", "october-early"], ["september"], ["last-year"],
        ])
    }

    @Test func aRowOlderThanYesterdayShowsItsDateInsteadOfATimeOfDay() {
        let locale = Locale(identifier: "en_US")
        func rowTime(_ date: Date) -> String {
            PickyHubMeetingsPresentation.rowTime(meeting("m", startedAt: date), now: now, calendar: calendar, locale: locale)
        }
        #expect(rowTime(at(0, 9, 30)) == PickyHubMeetingsPresentation.timeOfDay(at(0, 9, 30), calendar: calendar, locale: locale))
        #expect(rowTime(at(-1, 9, 30)) == PickyHubMeetingsPresentation.timeOfDay(at(-1, 9, 30), calendar: calendar, locale: locale))
        // Two meetings at the same time of day on different days no longer read the same.
        #expect(rowTime(at(-2, 9, 30)) == "Nov 2")
        #expect(rowTime(at(-20, 9, 30)) == "Oct 15")
    }

    // MARK: - Detail header, transcriber names, and the "..." menu

    @Test func everyTranscriberHasOneNameAndNoModelIdOnScreen() {
        let names = PickyHubMeetingsPresentation.transcriberChoices.map(PickyHubMeetingsPresentation.transcriberName)
        #expect(names.first == "Apple")
        #expect(Set(names).count == names.count)
        #expect(names.allSatisfy { !$0.contains("whisper") })
        #expect(PickyHubMeetingsPresentation.transcriberName(PickyMeetingTranscriber.file) == L10n.t("hub.meetings.transcriber.file"))
        // A Groq model the app does not know keeps its model name; any other id stands for itself.
        #expect(PickyHubMeetingsPresentation.transcriberName("groq:whisper-large-v4") == "Groq whisper-large-v4")
        #expect(PickyHubMeetingsPresentation.transcriberName("someone-else") == "someone-else")
        // The model id is what the tooltip adds.
        #expect(PickyHubMeetingsPresentation.transcriberModelID(PickyMeetingTranscriber.groqTurbo) == "whisper-large-v3-turbo")
        #expect(PickyHubMeetingsPresentation.transcriberModelID(PickyMeetingTranscriber.apple) == nil)
        #expect(PickyHubMeetingsPresentation.transcriberModelID(PickyMeetingTranscriber.file) == nil)
    }

    @Test func theHeaderLineHasTheTimeAndThePeopleButNotTheTranscriberOrTheSize() {
        let recorded = PickyMeetingSummary(
            id: "m", title: "m", source: .recorded, status: .ready, startedAt: at(0, 9), endedAt: at(0, 10),
            attendees: [PickyMeetingAttendee(name: "Me", isSelf: true), PickyMeetingAttendee(name: "Maya")],
            transcriber: PickyMeetingTranscriber.groqTurbo, bytes: 36_000_000, createdAt: at(0, 9))
        let line = PickyHubMeetingsPresentation.headerMeta(recorded, calendar: calendar)
        #expect(line.hasPrefix(PickyHubMeetingsPresentation.whenText(recorded, calendar: calendar)))
        #expect(line.hasSuffix("\(L10n.t("hub.meetings.speaker.me")), Maya"))
        #expect(!line.contains("Groq") && !line.contains("MB"))
        let alone = PickyMeetingSummary(id: "a", title: "a", source: .recorded, status: .ready, startedAt: at(0, 9), createdAt: at(0, 9))
        #expect(PickyHubMeetingsPresentation.headerMeta(alone, calendar: calendar) == PickyHubMeetingsPresentation.whenText(alone, calendar: calendar))
    }

    @Test func theMoreMenuOffersWhatTheOldButtonsOfferedAndNothingForWhatCannotRun() {
        let audio = [PickyMeetingAudioFile(role: .original, path: "/tmp/a.m4a", bytes: 1)]
        func detail(_ summary: PickyMeetingSummary, audio: [PickyMeetingAudioFile]) -> PickyMeetingDetail {
            PickyMeetingDetail(summary: summary, audio: audio)
        }
        let ready = meeting("r", status: .ready, visibleRunId: "run-1")
        #expect(PickyHubMeetingsPresentation.canSummarizeAgain(ready))
        #expect(PickyHubMeetingsPresentation.canTranscribeAgain(ready, detail: detail(ready, audio: audio)))
        // The recording was deleted: nothing to transcribe, the notes can still be written again.
        #expect(!PickyHubMeetingsPresentation.canTranscribeAgain(ready, detail: detail(ready, audio: [])))
        #expect(!PickyHubMeetingsPresentation.canTranscribeAgain(ready, detail: nil))
        // A transcript imported as text has no audio to transcribe.
        let text = PickyMeetingSummary(id: "t", title: "t", source: .imported, status: .ready, visibleRunId: "run-1", transcriber: PickyMeetingTranscriber.file, textOnly: true, createdAt: at(0, 0))
        #expect(PickyHubMeetingsPresentation.canSummarizeAgain(text))
        #expect(!PickyHubMeetingsPresentation.canTranscribeAgain(text, detail: detail(text, audio: audio)))
        // Not finished: the banner and the meeting card own what happens next.
        for status in [PickyMeetingStatus.planned, .recording, .paused, .transcribing, .summarizing] {
            let busy = meeting("b", status: status, visibleRunId: "run-1")
            #expect(!PickyHubMeetingsPresentation.canSummarizeAgain(busy))
            #expect(!PickyHubMeetingsPresentation.canTranscribeAgain(busy, detail: detail(busy, audio: audio)))
        }
    }

    @Test func changingTheSpeakerCountAsksToTranscribeAgainWheneverThereIsATranscriptToReplace() {
        typealias Presentation = PickyHubMeetingsPresentation
        let audio = [PickyMeetingAudioFile(role: .original, path: "/tmp/a.m4a", bytes: 1)]
        func detail(_ summary: PickyMeetingSummary, audio: [PickyMeetingAudioFile]) -> PickyMeetingDetail {
            PickyMeetingDetail(summary: summary, audio: audio)
        }
        // Transcribed, with its recording: the count is saved and the user is asked.
        let ready = meeting("r", status: .ready, visibleRunId: "run-1")
        #expect(Presentation.speakerCountFollowUp(ready, detail: detail(ready, audio: audio)) == .askToTranscribeAgain(interrupts: nil))
        // The notes are being written (right after naming speakers, for one): still asked, and told the notes in flight are dropped.
        let summarizing = meeting("s", status: .summarizing, visibleRunId: "run-1")
        #expect(Presentation.speakerCountFollowUp(summarizing, detail: detail(summarizing, audio: audio)) == .askToTranscribeAgain(interrupts: .notes))
        // Being transcribed with the earlier count: asked, and told that run is stopped.
        let transcribing = meeting("t", status: .transcribing)
        #expect(Presentation.speakerCountFollowUp(transcribing, detail: detail(transcribing, audio: audio)) == .askToTranscribeAgain(interrupts: .transcription))
        // Not transcribed yet: the first transcription uses the count, so there is nothing to ask.
        for status in [PickyMeetingStatus.planned, .recording, .paused, .failed] {
            let early = meeting("e", status: status)
            #expect(Presentation.speakerCountFollowUp(early, detail: detail(early, audio: status == .failed ? audio : [])) == .none)
        }
        // The recording was deleted after the transcript: a count could never be used, so the row is not offered and nothing is asked.
        #expect(!Presentation.showsSpeakerCount(ready, detail: detail(ready, audio: [])))
        #expect(Presentation.speakerCountFollowUp(ready, detail: detail(ready, audio: [])) == .none)
        #expect(Presentation.showsSpeakerCount(ready, detail: detail(ready, audio: audio)))
        #expect(Presentation.showsSpeakerCount(meeting("p", status: .planned), detail: nil))
        // Each state has its own sentence about what transcribing again gives up.
        let messages = [nil, .transcription, .notes].map { Presentation.speakerCountAskMessage(count: 4, interrupts: $0) }
        #expect(Set(messages).count == 3 && messages.allSatisfy { $0.contains(Presentation.speakerCountText(4)) })
    }

    @Test func transcribingAgainStartsOnTheMeetingsOwnTranscriberWhenTheChooserListsIt() {
        typealias Presentation = PickyHubMeetingsPresentation
        func transcribed(with transcriber: String?) -> PickyMeetingSummary {
            PickyMeetingSummary(id: "m", title: "m", source: .recorded, status: .ready, visibleRunId: "run-1", transcriber: transcriber, createdAt: at(0, 0))
        }
        #expect(Presentation.defaultRetranscriber(meeting: transcribed(with: PickyMeetingTranscriber.groqAccurate), setting: PickyMeetingTranscriber.apple) == PickyMeetingTranscriber.groqAccurate)
        // A model the chooser does not list, or none: the setting, and Apple when that is not listed either.
        #expect(Presentation.defaultRetranscriber(meeting: transcribed(with: "groq:some-other-model"), setting: PickyMeetingTranscriber.groqTurbo) == PickyMeetingTranscriber.groqTurbo)
        #expect(Presentation.defaultRetranscriber(meeting: transcribed(with: nil), setting: nil) == PickyMeetingTranscriber.apple)
    }

    @Test func theRunChoiceShowsOnlyWhenThereIsAnotherFinishedRunToPick() {
        func run(_ id: String, _ state: PickyMeetingRunState) -> PickyMeetingTranscriptRun {
            PickyMeetingTranscriptRun(id: id, meetingId: "m", transcriber: PickyMeetingTranscriber.apple, state: state, createdAt: at(0, 9))
        }
        #expect(!PickyHubMeetingsPresentation.showsRunChoice([]))
        #expect(!PickyHubMeetingsPresentation.showsRunChoice([run("a", .done)]))
        #expect(!PickyHubMeetingsPresentation.showsRunChoice([run("a", .done), run("b", .running), run("c", .failed)]))
        #expect(PickyHubMeetingsPresentation.showsRunChoice([run("a", .done), run("b", .done)]))
    }

    // MARK: - Failure and actions

    @Test func aFailedMeetingWithATranscriptIsSummarizedAgainAndOneWithoutIsTranscribedAgain() {
        #expect(PickyHubMeetingsPresentation.retry(for: meeting("a", status: .failed, visibleRunId: "run-1")) == .summarize)
        #expect(PickyHubMeetingsPresentation.retry(for: meeting("b", status: .failed)) == .retranscribe)
        #expect(PickyHubMeetingsPresentation.retry(for: meeting("c", status: .ready, visibleRunId: "run-1")) == nil)
    }

    @Test func aGroqTranscriptionWaitingForItsNextShareSaysWhenItResumesWithoutASpinner() {
        let resumeAt = at(0, 15, 30)
        // The Host keeps the meeting `transcribing` while it waits for Groq's budget.
        let waiting = PickyMeetingSummary(
            id: "w", title: "w", source: .recorded, status: .transcribing, wait: PickyMeetingWait(reason: .groqBudget, resumeAt: resumeAt), createdAt: now)
        let expected = L10n.t("hub.meetings.banner.waitingBudget", PickyHubMeetingsPresentation.timeOfDay(resumeAt, calendar: calendar))
        #expect(PickyHubMeetingsPresentation.banner(waiting, calendar: calendar) == expected)
        #expect(!PickyHubMeetingsPresentation.isWorking(waiting))
        #expect(PickyHubMeetingsPresentation.statusLabel(waiting) == L10n.t("hub.meetings.status.waitingBudget"))
        let transcribing = meeting("t", status: .transcribing)
        #expect(PickyHubMeetingsPresentation.banner(transcribing, calendar: calendar) == L10n.t("hub.meetings.banner.transcribing"))
        #expect(PickyHubMeetingsPresentation.isWorking(transcribing))
    }

    @Test func aFailedMeetingSaysWhatTheUserCanDoAndNeverShowsAnInternalError() {
        func banner(_ failure: String?, visibleRunId: String? = nil) -> String? {
            PickyHubMeetingsPresentation.banner(
                PickyMeetingSummary(id: "f", title: "f", source: .recorded, status: .failed, failure: failure, visibleRunId: visibleRunId, createdAt: now))
        }
        // Reasons the Host writes (agentd/src/host/meeting-service.ts) and the app reports.
        #expect(banner("No audio was captured.") == L10n.t("hub.meetings.failure.noAudio"))
        #expect(banner("The meeting has no transcript to summarize.") == L10n.t("hub.meetings.failure.noTranscript"))
        #expect(banner(PickyMeetingCoordinator.plainText(PickyMeetingTranscriptionError.groqKeyMissing)) == L10n.t("hub.meetings.failure.groqKey"))
        #expect(banner(PickyMeetingCoordinator.plainText(PickyMeetingCaptureError.microphoneDenied)) == L10n.t("hub.meetings.failure.microphone"))
        // Anything else names the step the retry button runs: with a transcript the notes failed, without one the transcription did.
        let internalError = "The primary is not reachable, so the meeting cannot be summarized now."
        #expect(banner(internalError) == L10n.t("hub.meetings.banner.failed.transcribe"))
        #expect(banner(nil) == L10n.t("hub.meetings.banner.failed.transcribe"))
        #expect(banner(internalError, visibleRunId: "run-1") == L10n.t("hub.meetings.banner.failed.summarize"))
        #expect(banner(nil, visibleRunId: "run-1") == L10n.t("hub.meetings.banner.failed.summarize"))
        // A reason the user can act on wins over the step.
        #expect(banner("No audio was captured.", visibleRunId: "run-1") == L10n.t("hub.meetings.failure.noAudio"))
    }

    private func action(
        _ number: Int,
        owner: PickyMeetingActionOwner = .unknown,
        ownerName: String? = nil,
        status: PickyMeetingActionStatus = .open,
        evidenceMs: Int? = nil,
        session: String? = nil,
        reason: String? = nil
    ) -> PickyMeetingAction {
        PickyMeetingAction(meetingId: "m", number: number, title: "action \(number)", owner: owner, ownerName: ownerName, status: status, evidenceMs: evidenceMs, pickleSessionId: session, reason: reason, updatedAt: Date(timeIntervalSince1970: 0))
    }

    @Test func theHubRowsReadTheSameStatesTheCardDoes() {
        func row(_ action: PickyMeetingAction) -> PickyMeetingActionRow {
            PickyMeetingPresentationBuilder.actionRow(action, pickleTitle: { _ in nil })
        }
        // Back to open with a reason the app does not know: needs attention and can be handed off again.
        #expect(PickyMeetingActionRowPolicy.trailing(row(action(3, reason: "The Pickle's daemon did not start."))) == .retry)
        // The Pickle was deleted: a plain open row, no retry.
        let deleted = row(action(4, reason: "The Pickle was deleted."))
        #expect(PickyMeetingActionRowPolicy.trailing(deleted) == .none)
        #expect(PickyMeetingActionRowPolicy.leading(deleted) == .toggle(isDone: false))
        #expect(PickyMeetingActionRowPolicy.trailing(row(action(5, owner: .me))) == .tag(title: PickyMeetingCopy("meeting.action.owner.me"), symbol: "person"))
        #expect(PickyMeetingActionRowPolicy.trailing(row(action(5, owner: .other, ownerName: "민지")))
            == .tag(title: PickyMeetingCopy("meeting.action.owner.named", .string("민지")), symbol: "person"))
        #expect(PickyMeetingActionRowPolicy.leading(row(action(6, status: .handing))) == .progress(isFaint: true))
        #expect(PickyMeetingActionRowPolicy.leading(row(action(7, status: .running, session: "s-7"))) == .progress(isFaint: false))
        // A Pickle's name is not known here: the link stays and the window decides whether it opens.
        #expect(PickyMeetingActionRowPolicy.trailing(row(action(8, status: .done, session: "s-8")))
            == .pickleLink(title: PickyMeetingCopy("meeting.action.chip.done"), pickleTitle: nil, isFinished: true))
        #expect(PickyMeetingActionRowPolicy.trailing(row(action(9, owner: .me, status: .done)))
            == .tag(title: PickyMeetingCopy("meeting.action.chip.doneMine"), symbol: nil))
    }

    // MARK: - Transcript

    private let lines = [
        PickyMeetingSegment(startMs: 1_000, endMs: 5_000, text: "가격표는 언제 받을까요?"),
        PickyMeetingSegment(startMs: 5_000, endMs: 9_000, text: "오늘 오후까지 보낼게요."),
        PickyMeetingSegment(startMs: 20_000, endMs: 24_000, text: "다음 안건입니다."),
    ]

    @Test func anActionIsTaggedOnTheLineThatHoldsItsEvidenceOrTheLastOneBefore() {
        let tags = PickyHubMeetingsPresentation.actionTags(
            segments: lines,
            actions: [
                action(1, evidenceMs: 6_000),   // inside the second line
                action(2, evidenceMs: 12_000),  // in the gap after it, so it hangs on that line
                action(3, evidenceMs: 500),     // before the first line: nothing to hang on
                action(4),                      // no evidence
            ]
        )
        #expect(tags.keys.sorted() == [1])
        #expect(tags[1]?.map(\.number) == [1, 2])
    }

    @Test func aGapAfterTheLastLineKeepsTheTagOnTheLastLine() {
        let tags = PickyHubMeetingsPresentation.actionTags(segments: lines, actions: [action(2, evidenceMs: 30_000)])
        #expect(tags[2]?.map(\.number) == [2])
    }

    @Test func unclearLinesStayOutOfTheListUntilAskedForAndTheListKeepsEverythingElseInOrder() {
        let all = [
            PickyMeetingSegment(startMs: 0, endMs: 4_000, text: "안녕하세요"),
            PickyMeetingSegment(startMs: 5_000, endMs: 6_000, text: "세 번째 면담", suspect: true),
            PickyMeetingSegment(startMs: 7_000, endMs: 9_000, text: "가격표를 보낼게요", suspect: false),
            PickyMeetingSegment(startMs: 90_000, endMs: 91_000, text: "감사합니다", suspect: true),
        ]

        #expect(PickyHubMeetingsPresentation.unclearLineCount(all) == 2)
        #expect(PickyHubMeetingsPresentation.listedSegments(all, showsUnclear: false).map(\.text) == ["안녕하세요", "가격표를 보낼게요"])
        #expect(PickyHubMeetingsPresentation.listedSegments(all, showsUnclear: true) == all)
        // An action promised on a hidden line hangs on the last line that is listed before it.
        let tags = PickyHubMeetingsPresentation.actionTags(
            segments: PickyHubMeetingsPresentation.listedSegments(all, showsUnclear: false),
            actions: [action(1, evidenceMs: 5_500)]
        )
        #expect(tags[0]?.map(\.number) == [1])
    }

    @Test func findMarksEveryMatchWhateverTheCase() {
        let text = "Price list, price tier, PRICE"
        let ranges = PickyHubMeetingsPresentation.matchRanges(in: text, query: "price")
        #expect(ranges.map { String(text[$0]) } == ["Price", "price", "PRICE"])
        #expect(PickyHubMeetingsPresentation.matchRanges(in: text, query: "  ").isEmpty)
        #expect(PickyHubMeetingsPresentation.matchCount(lines, query: "오늘") == 1)
        #expect(PickyHubMeetingsPresentation.matchCount(lines, query: "없는 말") == 0)
    }

    @Test func theShownTranscriptIsThePickedOneThenTheVisibleOneThenTheNewestFinished() {
        func run(_ id: String, _ state: PickyMeetingRunState, _ created: TimeInterval) -> PickyMeetingTranscriptRun {
            PickyMeetingTranscriptRun(id: id, meetingId: "m", transcriber: PickyMeetingTranscriber.apple, state: state, createdAt: Date(timeIntervalSince1970: created))
        }
        let runs = [run("old", .done, 10), run("new", .done, 20), run("running", .running, 30)]
        #expect(PickyHubMeetingsPresentation.shownRun(in: runs, picked: "old", visibleRunID: "new")?.id == "old")
        #expect(PickyHubMeetingsPresentation.shownRun(in: runs, picked: nil, visibleRunID: "old")?.id == "old")
        #expect(PickyHubMeetingsPresentation.shownRun(in: runs, picked: "gone", visibleRunID: nil)?.id == "new")
        #expect(PickyHubMeetingsPresentation.shownRun(in: [], picked: nil, visibleRunID: nil) == nil)
    }

    @Test func aPositionInTheRecordingReadsAsMinutesAndSecondsOrWithHours() {
        #expect(PickyHubMeetingsPresentation.clock(milliseconds: 238_000) == "03:58")
        #expect(PickyHubMeetingsPresentation.clock(milliseconds: 0) == "00:00")
        #expect(PickyHubMeetingsPresentation.clock(milliseconds: 3_723_000) == "1:02:03")
    }

    @Test func searchResultsStayGroupedByMeetingInTheHostsOrder() {
        func hit(_ meeting: String, _ start: Int) -> PickyMeetingSearchHit {
            PickyMeetingSearchHit(meetingId: meeting, meetingTitle: "title \(meeting)", runId: "r", segment: PickyMeetingSegment(startMs: start, endMs: start + 1, text: "x"))
        }
        let groups = PickyHubMeetingSearchResults.groups([hit("b", 1), hit("a", 2), hit("b", 3)])
        #expect(groups.map(\.meetingID) == ["b", "a"])
        #expect(groups.first?.hits.map(\.segment.startMs) == [1, 3])
        #expect(groups.first?.title == "title b")
    }

    // MARK: - Importing and settings

    @Test func onlyAudioVideoAndTextTranscriptsAreOfferedToTheHost() {
        for name in ["a.m4a", "a.mp3", "a.wav", "a.aac", "a.caf", "a.flac", "a.mp4", "a.mov"] {
            #expect(PickyHubMeetingsPresentation.isImportable(URL(fileURLWithPath: "/tmp/\(name)")), "\(name) should be importable")
        }
        for name in ["a.pdf", "a", "a.png", "a.docx"] {
            #expect(!PickyHubMeetingsPresentation.isImportable(URL(fileURLWithPath: "/tmp/\(name)")), "\(name) should not be importable")
        }
        #expect(!PickyHubMeetingsPresentation.isImportable(URL(string: "https://example.com/a.m4a")!))
    }

    @Test func theTranscriberPickerListsTheThreeChoicesAndAnyOtherOneTheHostHolds() {
        #expect(PickyHubMeetingTranscriberSettingsCard.options(current: PickyMeetingTranscriber.apple).map(\.value)
            == [PickyMeetingTranscriber.apple, PickyMeetingTranscriber.groqTurbo, PickyMeetingTranscriber.groqAccurate])
        let custom = PickyHubMeetingTranscriberSettingsCard.options(current: "groq:whisper-large-v4")
        #expect(custom.map(\.value).last == "groq:whisper-large-v4" && custom.count == 4)
    }

    @Test func theMeetingsPageSitsRightUnderTheMailboxAndOpensFromADeepLinkPath() {
        let pages = PickyHubPage.allCases
        #expect(pages.firstIndex(of: .meetings) == pages.firstIndex(of: .inbox).map { $0 + 1 })
        #expect(PickyHubPage.fromDeepLinkPath("meetings") == .meetings)
        #expect(PickyHubPage.fromDeepLinkPath("meeting") == .meetings)
    }

    // MARK: - Transcript time column

    @Test func everyTimeOfAnHourLongMeetingIsWrittenWithHoursSoTheColumnLinesUp() {
        let longest = 3_725_000 // 1:02:05
        #expect(PickyHubMeetingsPresentation.clock(milliseconds: 238_000, inMeetingOf: longest) == "0:03:58")
        #expect(PickyHubMeetingsPresentation.clock(milliseconds: longest, inMeetingOf: longest) == "1:02:05")
        // A shorter meeting keeps minutes and seconds.
        #expect(PickyHubMeetingsPresentation.clock(milliseconds: 238_000, inMeetingOf: 3_599_000) == "03:58")
    }

    @Test func theTimeColumnIsAsWideAsTheLongestTimeOfTheMeeting() {
        #expect(PickyHubMeetingsPresentation.clockWidthSample(inMeetingOf: 59 * 60_000) == "00:00")
        #expect(PickyHubMeetingsPresentation.clockWidthSample(inMeetingOf: 3_600_000) == "0:00:00")
        #expect(PickyHubMeetingsPresentation.clockWidthSample(inMeetingOf: 3_725_000) == "0:00:00")
        #expect(PickyHubMeetingsPresentation.clockWidthSample(inMeetingOf: 10 * 3_600_000) == "00:00:00")
    }

    @Test func theLongestPositionIsTheMeetingsLengthOrTheLastLineWhenThatIsLater() {
        let segments = [PickyMeetingSegment(startMs: 0, endMs: 4_000_000, text: "a")]
        #expect(PickyHubMeetingsPresentation.longestPosition(durationMs: 3_000_000, segments: segments) == 4_000_000)
        #expect(PickyHubMeetingsPresentation.longestPosition(durationMs: 5_000_000, segments: segments) == 5_000_000)
        #expect(PickyHubMeetingsPresentation.longestPosition(durationMs: nil, segments: []) == 0)
    }

    @Test func thePlayerLabelUsesTheMeetingsOwnStyleOnBothSides() {
        #expect(PickyHubMeetingsPresentation.playerLabel(positionMs: 252_000, durationMs: 2_528_000) == "04:12 / 42:08")
        #expect(PickyHubMeetingsPresentation.playerLabel(positionMs: 252_000, durationMs: 4_000_000) == "0:04:12 / 1:06:40")
    }

    @Test func theScrubberMarksWhereTheFindWordsAreSaidOncePerPlace() {
        let segments = [
            PickyMeetingSegment(startMs: 0, endMs: 1_000, text: "안녕하세요"),
            PickyMeetingSegment(startMs: 100_000, endMs: 101_000, text: "가격은 얼마인가요"),
            PickyMeetingSegment(startMs: 100_000, endMs: 102_000, text: "가격은 정해졌어요"),
            PickyMeetingSegment(startMs: 500_000, endMs: 501_000, text: "가격 얘기는 여기까지"),
        ]
        #expect(PickyHubMeetingsPresentation.hitMarks(segments, query: "가격", durationMs: 1_000_000) == [0.1, 0.5])
        #expect(PickyHubMeetingsPresentation.hitMarks(segments, query: "  ", durationMs: 1_000_000).isEmpty)
        #expect(PickyHubMeetingsPresentation.hitMarks(segments, query: "가격", durationMs: 0).isEmpty)
    }

    // MARK: - Text imports and the import sheet

    @Test func textTranscriptsAreOfferedToTheHostWhateverTheCaseOfTheirExtension() {
        for name in ["a.txt", "a.md", "a.srt", "a.vtt", "A.SRT", "회의록.TXT"] {
            #expect(PickyHubMeetingsPresentation.isImportable(URL(fileURLWithPath: "/tmp/\(name)")), "\(name) should be importable")
            #expect(PickyHubMeetingsPresentation.isTextTranscript(URL(fileURLWithPath: "/tmp/\(name)")))
        }
        #expect(!PickyHubMeetingsPresentation.isTextTranscript(URL(fileURLWithPath: "/tmp/a.m4a")))
        #expect(!PickyHubMeetingsPresentation.isImportable(URL(fileURLWithPath: "/tmp/a.docx")))
    }

    @Test func aTextFileIsImportedWithoutATranscriberAndAnAudioFileWithTheChosenOne() {
        let event = PickyMeetingCalendarEvent(title: "현장 미팅", start: at(-1, 17), end: at(-1, 18))
        let text = PickyHubMeetingsPresentation.importArguments(isText: true, plannedEvent: event, transcriber: PickyMeetingTranscriber.groqTurbo)
        #expect(text == .init(event: event, transcriber: nil))
        // The recording's own time goes with an audio file, so the Host does not take the download's date.
        let audio = PickyHubMeetingsPresentation.importArguments(isText: false, plannedEvent: nil, transcriber: PickyMeetingTranscriber.groqTurbo, recordedAt: at(0, 16))
        #expect(audio == .init(event: nil, transcriber: PickyMeetingTranscriber.groqTurbo, at: at(0, 16)))
    }

    @Test func theImportStartsOnTheSettingsTranscriberWhenTheSheetListsIt() {
        #expect(PickyHubMeetingsPresentation.defaultImportTranscriber(setting: PickyMeetingTranscriber.groqAccurate) == PickyMeetingTranscriber.groqAccurate)
        #expect(PickyHubMeetingsPresentation.defaultImportTranscriber(setting: nil) == PickyMeetingTranscriber.apple)
        #expect(PickyHubMeetingsPresentation.defaultImportTranscriber(setting: "groq:whisper-large-v4") == PickyMeetingTranscriber.apple)
    }

    @Test func aRecordingIsOfferedThePlannedMeetingsItOverlapsBestFirst() {
        func planned(_ id: String, _ start: Date, _ end: Date?) -> PickyMeetingSummary {
            meeting(id, status: .planned, event: PickyMeetingCalendarEvent(title: id, start: start, end: end))
        }
        let meetings = [
            planned("before", at(-1, 15), at(-1, 16)),
            planned("barely", at(-1, 17, 40), at(-1, 18)),
            planned("main", at(-1, 17), at(-1, 18)),
            planned("no-end", at(-1, 17, 30), nil),
            meeting("recorded", event: PickyMeetingCalendarEvent(title: "recorded", start: at(-1, 17), end: at(-1, 18))),
        ]
        // A 44-minute recording that began at 17:02.
        let result = PickyHubMeetingsPresentation.overlappingPlanned(meetings, recordedAt: at(-1, 17, 2), durationMs: 44 * 60_000)
        #expect(result.map(\.id) == ["main", "no-end", "barely"])
        // A clip is given a minute, so the meeting it was made in is still found.
        #expect(PickyHubMeetingsPresentation.overlappingPlanned(meetings, recordedAt: at(-1, 17, 10), durationMs: 5_000).map(\.id) == ["main"])
        #expect(PickyHubMeetingsPresentation.overlappingPlanned(meetings, recordedAt: at(-1, 12), durationMs: 60_000).isEmpty)
    }

    // MARK: - Event editor and memos

    @Test func theTimeEditorMovesOnlyTheStartAndKeepsTheRecordingsLength() {
        let imported = PickyMeetingSummary(
            id: "m", title: "CHRO", source: .imported, status: .ready, startedAt: at(0, 20, 30), endedAt: at(0, 21, 47), durationMs: 77 * 60_000, createdAt: at(0, 20, 30))
        var draft = PickyHubMeetingsPresentation.TimeDraft(meeting: imported)
        #expect(draft.start == at(0, 20, 30) && draft.end == at(0, 21, 47))
        // The menu steps by five minutes on the meeting's day and keeps an odd current minute choosable.
        draft.start = at(0, 20, 32)
        let choices = draft.startChoices(calendar: calendar)
        #expect(choices.contains(at(0, 20, 32)) && choices.contains(at(0, 20, 35)) && choices.allSatisfy { calendar.isDate($0, inSameDayAs: at(0, 0)) })
        draft.setTimeOfDay(from: at(5, 16), calendar: calendar)
        #expect(draft.start == at(0, 16) && draft.end == at(0, 17, 17))
        draft.moveToDay(of: at(-1, 3), calendar: calendar)
        #expect(draft.start == at(-1, 16) && draft.end == at(-1, 17, 17))
        // Opened from the linked event: the start is the event's.
        #expect(PickyHubMeetingsPresentation.TimeDraft(meeting: imported, start: at(0, 16)).start == at(0, 16))
    }

    @Test func theInfoTabOffersTheLinkedEventsStartOnlyWhenTheRecordingStartedAtAnotherTime() {
        typealias Presentation = PickyHubMeetingsPresentation
        let event = PickyMeetingCalendarEvent(title: "CHRO 1:1", start: at(0, 16), end: at(0, 17), origin: .google, ref: "google:chro")
        #expect(Presentation.eventStartToOffer(meeting("off", startedAt: at(0, 20, 30), event: event)) == at(0, 16))
        #expect(Presentation.eventStartToOffer(meeting("same", startedAt: at(0, 16), event: event)) == nil)
        #expect(Presentation.eventStartToOffer(meeting("none", startedAt: at(0, 20, 30))) == nil)
        // A recording's start is its capture's, and a planned meeting is its event.
        #expect(Presentation.eventStartToOffer(meeting("rec", status: .recording, startedAt: at(0, 20, 30), event: event)) == nil)
        #expect(!Presentation.canEditTime(meeting("planned", status: .planned, event: event)))
        #expect(Presentation.canEditTime(meeting("failed", status: .failed, startedAt: at(0, 9))))
    }

    @Test func thePickerListsTheDaysEventsAndPicksTheOneTheRecordingOverlaps() {
        typealias Presentation = PickyHubMeetingsPresentation
        let recording = PickyMeetingSummary(
            id: "m", title: "CHRO", source: .imported, status: .ready, startedAt: at(0, 16, 2), endedAt: at(0, 17, 19), durationMs: 77 * 60_000, createdAt: at(0, 20))
        let other = PickyMeetingSummary(
            id: "o", title: "엔지니어 싱크", source: .recorded, status: .ready, startedAt: at(0, 10, 30),
            event: PickyMeetingCalendarEvent(title: "엔지니어 싱크", start: at(0, 10, 30), origin: .google, ref: "google:sync"), createdAt: at(0, 10, 30))
        let planned = PickyMeetingSummary(
            id: "p", title: "CHRO 1:1", source: .planned, status: .planned,
            event: PickyMeetingCalendarEvent(title: "CHRO 1:1", start: at(0, 16), origin: .google, ref: "google:chro"), createdAt: at(-1, 9))
        let events = [
            PickyCalendarEvent(ref: "google:chro", title: "CHRO 1:1", start: at(0, 16), end: at(0, 17)),
            PickyCalendarEvent(ref: "google:sync", title: "엔지니어 싱크", start: at(0, 10, 30), end: at(0, 11, 30)),
            PickyCalendarEvent(ref: "google:lunch", title: "점심", start: at(0, 12), end: at(0, 13)),
            PickyCalendarEvent(ref: "google:holiday", title: "휴가", start: at(0, 0), allDay: true),
            PickyCalendarEvent(ref: "google:gone", title: "취소된 회의", start: at(0, 16), status: .cancelled),
        ]
        let choices = Presentation.eventChoices(events, for: recording, meetings: [recording, other, planned])
        #expect(choices.map(\.id) == ["google:sync", "google:lunch", "google:chro"])
        // Another recorded meeting has the sync; the planned meeting of the 1:1 gives way when it is linked.
        #expect(choices.map(\.isPickable) == [false, true, true])
        #expect(choices.map(\.overlapsRecording) == [false, false, true])
        #expect(Presentation.initialEventChoice(choices, for: recording) == "google:chro")

        // A file whose dates were wrong overlaps nothing: nothing is picked for the user.
        let misdated = PickyMeetingSummary(id: "m", title: "CHRO", source: .imported, status: .ready, startedAt: at(0, 20, 30), durationMs: 77 * 60_000, createdAt: at(0, 20, 30))
        #expect(Presentation.initialEventChoice(Presentation.eventChoices(events, for: misdated, meetings: []), for: misdated) == nil)
    }

    @Test func typedAttendeesBecomeChipsOnceAndAreSavedEvenBeforeReturn() {
        var draft = PickyHubMeetingsPresentation.AttendeeDraft(attendees: [PickyMeetingAttendee(name: "maya@example.com", email: "maya@example.com")])
        draft.pendingAttendees = "MAYA@example.com, 하르샤 <harsha@example.com>"
        draft.commitPendingAttendees()
        #expect(draft.pendingAttendees.isEmpty)
        #expect(draft.attendees == [
            PickyMeetingAttendee(name: "maya@example.com", email: "maya@example.com"),
            PickyMeetingAttendee(name: "하르샤", email: "harsha@example.com"),
        ])
        draft.pendingAttendees = "바비"
        #expect(draft.saved.map(\.name) == ["maya@example.com", "하르샤", "바비"])
    }

    @Test func aChipShowsTheAddressOnlyOnceWhenTheNameIsTheAddress() {
        typealias Draft = PickyHubMeetingsPresentation.AttendeeDraft
        #expect(Draft.chipLabel(PickyMeetingAttendee(name: "sam.lee@orbitlab.example", email: "sam.lee@orbitlab.example")) == "sam.lee@orbitlab.example")
        #expect(Draft.chipLabel(PickyMeetingAttendee(name: "서종학", email: "jonghak@example.com")) == "서종학")
        #expect(Draft.chipLabel(PickyMeetingAttendee(name: "", email: "ghost@example.com")) == "ghost@example.com")
        #expect(Draft.chipLabel(PickyMeetingAttendee(name: "마야")) == "마야")
    }

    @Test func aNamedVoiceReadsAsItsNameAndTheUserReadsAsMeEverywhere() {
        typealias Presentation = PickyHubMeetingsPresentation
        let me = L10n.t("hub.meetings.speaker.me")
        #expect(Presentation.speakerLabel(.me, voice: 2, voiceName: PickyMeetingVoiceName(voice: 2, name: "김현기")) == "김현기")
        #expect(Presentation.speakerLabel(.me, voice: 1, voiceName: PickyMeetingVoiceName(voice: 1, me: true)) == me)
        #expect(Presentation.speakerLabel(.me, voice: 3) == L10n.t("hub.meetings.speaker.voice", 3))

        let attendees = [
            PickyMeetingAttendee(name: "sam.lee@orbitlab.example", email: "sam.lee@orbitlab.example"),
            PickyMeetingAttendee(name: "jonghak@example.com", email: "jonghak@example.com", isSelf: true),
            PickyMeetingAttendee(name: "임가진"),
        ]
        // The menu offers the others (the user has their own row), and the facts list the user first, as 나.
        #expect(Presentation.voiceNameChoices(attendees) == ["sam.lee@orbitlab.example", "임가진"])
        #expect(Presentation.AttendeeDraft.chipLabel(attendees[1]) == me)
        let event = PickyMeetingCalendarEvent(title: "싱크", start: now, attendees: attendees, origin: .google, ref: "google:x")
        #expect(Presentation.attendeeNames(meeting("m", event: event)) == "\(me), sam.lee@orbitlab.example, 임가진")
    }

    @Test func attendeesAreWrittenWithCommasAndAnAddressInAngleBrackets() {
        let parsed = PickyHubMeetingsPresentation.AttendeeDraft.parseAttendees("마야 <maya@example.com>,  하르샤 ,\n bob@example.com, <ghost@example.com>, ,")
        #expect(parsed == [
            PickyMeetingAttendee(name: "마야", email: "maya@example.com"),
            PickyMeetingAttendee(name: "하르샤"),
            PickyMeetingAttendee(name: "bob@example.com", email: "bob@example.com"),
            PickyMeetingAttendee(name: "ghost@example.com", email: "ghost@example.com"),
        ])
    }

    @Test func onlyAMeetingThatIsNotPlannedHasAnEventToLinkOrChange() {
        #expect(PickyHubMeetingsPresentation.canEditEvent(meeting("a", status: .ready)))
        #expect(PickyHubMeetingsPresentation.canEditEvent(meeting("a", status: .failed)))
        #expect(!PickyHubMeetingsPresentation.canEditEvent(meeting("a", status: .planned)))
    }

    @Test func aMeetingImportedAsTextOrWithoutItsAudioHasNothingToPlay() {
        let recorded = meeting("a")
        let withAudio = PickyMeetingDetail(summary: recorded, audio: [PickyMeetingAudioFile(role: .system, path: "/m/a/audio/system.m4a", bytes: 1)])
        #expect(PickyHubMeetingsPresentation.hasAudio(recorded, detail: withAudio))
        #expect(!PickyHubMeetingsPresentation.hasAudio(recorded, detail: PickyMeetingDetail(summary: recorded)))
        #expect(!PickyHubMeetingsPresentation.hasAudio(recorded, detail: nil))
        let text = PickyMeetingSummary(id: "t", title: "t", source: .imported, status: .ready, textOnly: true, createdAt: Date(timeIntervalSince1970: 0))
        #expect(!PickyHubMeetingsPresentation.hasAudio(text, detail: PickyMeetingDetail(summary: text, audio: withAudio.audio)))
    }

    @Test func aMemoEditedWhileTheCardAddsLinesKeepsThemAndAnyOtherChangeIsAConflict() {
        let base = "- 00:04 엔지니어 싱크"
        #expect(PickyHubMeetingsPresentation.documentEditState(base: base, current: base + "\n") == .unchanged)
        #expect(PickyHubMeetingsPresentation.documentEditState(base: base, current: base + "\n- 17:03 법카 확인\n- 18:00 연차") == .appended(2))
        #expect(PickyHubMeetingsPresentation.documentEditState(base: "", current: "- 17:03 법카 확인") == .appended(1))
        // A longer last line is an edit of that line, not an added one; so is any change above.
        #expect(PickyHubMeetingsPresentation.documentEditState(base: base, current: base + "!") == .changed)
        #expect(PickyHubMeetingsPresentation.documentEditState(base: base, current: "- 엔지니어 싱크") == .changed)
    }

    @Test func theMemoClockShowsTheRecordingTimeOnlyWhileTheMeetingRecords() {
        let started = now.addingTimeInterval(-252)
        let recording = PickyMeetingSummary(id: "r", title: "r", source: .recorded, status: .recording, startedAt: started, createdAt: started)
        #expect(PickyHubMeetingsPresentation.memoTimeNow(recording, now: now) == "04:12")
        let ready = PickyMeetingSummary(id: "d", title: "d", source: .recorded, status: .ready, startedAt: started, createdAt: started)
        #expect(PickyHubMeetingsPresentation.memoTimeNow(ready, now: now) == nil)
    }

    @Test func aQuestionAboutAMeetingSendsOnlyTheUsersWordsAndNamesTheMeetingBesideThem() throws {
        let submission = PickyMeetingAsk.submission(question: "  할인율 얘기 누가 꺼냈지?  ", meetingTitle: "11월 가격 정책 회의", meetingID: "meeting-ready-1", now: now)
        #expect(submission.transcript == "할인율 얘기 누가 꺼냈지?")
        #expect(submission.context.transcript == submission.transcript && submission.context.displayTranscript == nil)
        #expect(submission.context.meeting == PickyMeetingReference(id: "meeting-ready-1", title: "11월 가격 정책 회의"))
        #expect(submission.context.source == "text" && submission.context.screenshots.isEmpty && submission.context.selectedText == nil)
        // The daemon reads the meeting from the packet's `meeting` field (agentd/src/protocol.ts).
        let json = try JSONSerialization.jsonObject(with: JSONEncoder().encode(submission.context)) as? [String: Any]
        let meeting = try #require(json?["meeting"] as? [String: Any])
        #expect(meeting["id"] as? String == "meeting-ready-1" && meeting["title"] as? String == "11월 가격 정책 회의")
    }
}
