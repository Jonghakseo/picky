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
        #expect(result[.earlier] == ["old"])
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
        #expect(PickyHubMeetingsPresentation.sections([meeting("a", startedAt: at(-9, 10))], now: now, calendar: calendar).map(\.kind) == [.earlier])
    }

    // MARK: - Failure and actions

    @Test func aFailedMeetingWithATranscriptIsSummarizedAgainAndOneWithoutIsTranscribedAgain() {
        #expect(PickyHubMeetingsPresentation.retry(for: meeting("a", status: .failed, visibleRunId: "run-1")) == .summarize)
        #expect(PickyHubMeetingsPresentation.retry(for: meeting("b", status: .failed)) == .retranscribe)
        #expect(PickyHubMeetingsPresentation.retry(for: meeting("c", status: .ready, visibleRunId: "run-1")) == nil)
    }

    private func action(
        _ number: Int,
        kind: PickyMeetingActionKind = .pickle,
        status: PickyMeetingActionStatus = .open,
        evidenceMs: Int? = nil,
        session: String? = nil,
        reason: String? = nil
    ) -> PickyMeetingAction {
        PickyMeetingAction(meetingId: "m", number: number, title: "action \(number)", kind: kind, status: status, evidenceMs: evidenceMs, pickleSessionId: session, reason: reason, updatedAt: Date(timeIntervalSince1970: 0))
    }

    @Test func eachActionStateOffersTheRightNextStep() {
        let chip = PickyHubMeetingsPresentation.chip(for:)
        #expect(chip(action(1, kind: .pickle)) == .handOff(again: false))
        #expect(chip(action(2, kind: .draft)) == .handOff(again: false))
        // Back to open with a reason (the Pickle could not be made, or was deleted): hand it off again.
        #expect(chip(action(3, reason: "Pickle deleted")) == .handOff(again: true))
        #expect(chip(action(4, kind: .mine)) == .mine)
        #expect(chip(action(5, status: .handing)) == .handing)
        #expect(chip(action(6, status: .running, session: "s-6")) == .running(sessionID: "s-6"))
        #expect(chip(action(7, status: .done, session: "s-7")) == .done(sessionID: "s-7"))
        #expect(chip(action(8, kind: .mine, status: .done)) == .done(sessionID: nil))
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

    @Test func onlyAudioAndVideoFilesAreOfferedToTheHost() {
        for name in ["a.m4a", "a.mp3", "a.wav", "a.aac", "a.caf", "a.flac", "a.mp4", "a.mov"] {
            #expect(PickyHubMeetingsPresentation.isImportable(URL(fileURLWithPath: "/tmp/\(name)")), "\(name) should be importable")
        }
        for name in ["a.txt", "a.pdf", "a", "a.png"] {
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
}
