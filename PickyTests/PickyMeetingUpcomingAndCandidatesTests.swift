//
//  PickyMeetingUpcomingAndCandidatesTests.swift
//  PickyTests
//
//  Step 2 of meeting mode as the user sees it in the dock and on the card: a planned meeting shows its "곧 시작" row at the right
//  time and for the right while; the worker sends the Host the final live lines about every two minutes; the promises the Host
//  finds sit under the line they belong to; and the recording notice stays closed for a meeting after a restart.
//

import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyMeetingUpcomingAndCandidatesTests {
    private let now = Date(timeIntervalSince1970: 10_000)

    private func planned(
        _ id: String, startsIn: TimeInterval, status: PickyMeetingStatus = .planned, briefing: String? = nil, autoRecord: Bool? = nil,
        candidates: [PickyMeetingLiveCandidate]? = nil, writing: Bool = false, failed: Bool = false
    ) -> PickyMeetingSummary {
        PickyMeetingSummary(
            id: id, title: "Meeting \(id)", source: status == .planned ? .planned : .recorded, status: status,
            event: PickyMeetingCalendarEvent(title: "Meeting \(id)", start: now.addingTimeInterval(startsIn)),
            autoRecord: autoRecord, briefingItemId: briefing,
            briefingWriting: writing ? PickyMeetingBriefingWriting(since: now) : nil,
            briefingFailure: failed ? PickyMeetingBriefingFailure(at: now, reason: "timed out") : nil,
            liveCandidates: candidates,
            createdAt: Date(timeIntervalSince1970: 0), updatedAt: Date(timeIntervalSince1970: 100)
        )
    }

    private func choice(_ meetings: [PickyMeetingSummary], dismissed: Set<String> = [], lead: TimeInterval = 600) -> PickyMeetingPresentationBuilder.DockChoice? {
        PickyMeetingPresentationBuilder.dockChoice(
            meetings: meetings, observed: [], openedFailures: [], handoverDeclined: [], upcomingDismissed: dismissed, upcomingLead: lead, now: now
        )
    }

    // MARK: - The "곧 시작" row

    @Test func aPlannedMeetingShowsFromTenMinutesBeforeItsStartUntilTenMinutesAfter() {
        #expect(choice([planned("a", startsIn: 11 * 60)]) == nil)
        #expect(choice([planned("a", startsIn: 9 * 60)])?.kind == .upcoming)
        #expect(choice([planned("a", startsIn: -9 * 60)])?.kind == .upcoming)
        #expect(choice([planned("a", startsIn: -11 * 60)]) == nil, "a meeting nobody recorded stops asking ten minutes after it started")
    }

    @Test func theLeadTimeFollowsTheBriefingSetting() {
        let meeting = planned("a", startsIn: 25 * 60)
        #expect(choice([meeting], lead: 10 * 60) == nil)
        #expect(choice([meeting], lead: 30 * 60)?.kind == .upcoming)
    }

    @Test func recordingTheMeetingTakesTheUpcomingRowAway() {
        #expect(choice([planned("a", startsIn: 60, status: .recording)])?.kind == .meeting)
        #expect(choice([planned("a", startsIn: 60, status: .recording)])?.meeting.status == .recording)
    }

    @Test func closingTheRowHidesItForThatMeetingOnly() {
        let meetings = [planned("a", startsIn: 120), planned("b", startsIn: 300)]
        #expect(choice(meetings)?.meeting.id == "a")
        #expect(choice(meetings, dismissed: ["a"])?.meeting.id == "b")
    }

    @Test func theSoonestMeetingShowsFirst() {
        #expect(choice([planned("later", startsIn: 500), planned("sooner", startsIn: 100)])?.meeting.id == "sooner")
    }

    @Test func anUpcomingMeetingWinsOverNotesOfAnEarlierOne() {
        let ready = PickyMeetingSummary(
            id: "done", title: "Done", source: .recorded, status: .ready, notesUnread: true, createdAt: Date(timeIntervalSince1970: 0), updatedAt: Date(timeIntervalSince1970: 500)
        )
        let result = PickyMeetingPresentationBuilder.dockChoice(
            meetings: [ready, planned("soon", startsIn: 200)], observed: ["done"], openedFailures: [], handoverDeclined: [], now: now
        )
        #expect(result?.meeting.id == "soon")
    }

    @Test func theRowCountsWholeMinutesUpAndKnowsAboutTheBriefing() {
        func phase(_ meeting: PickyMeetingSummary) -> PickyHUDDockMeetingPhase? {
            PickyMeetingPresentationBuilder.dockPhase(for: .init(meeting: meeting, kind: .upcoming), live: nil, now: now)
        }
        let start = now.addingTimeInterval(10 * 60 - 20)
        #expect(phase(planned("a", startsIn: 10 * 60 - 20, briefing: "item-1")) == .upcoming(minutes: 10, startsAt: start, briefing: .ready, canRecordNow: true))
        #expect(phase(planned("a", startsIn: 10 * 60 - 20)) == .upcoming(minutes: 10, startsAt: start, briefing: .off, canRecordNow: true))
        if case .upcoming(let minutes, _, _, _)? = phase(planned("a", startsIn: -120)) { #expect(minutes == 0) } else { Issue.record("past start") }
    }

    /// The row may show earlier than the record window (a briefing lead of 30 minutes): it says so, so the row can hold "기록 시작" back.
    @Test func theRowKnowsWhetherTheRecordWindowHasOpened() {
        func canRecordNow(startsIn: TimeInterval) -> Bool? {
            let phase = PickyMeetingPresentationBuilder.dockPhase(for: .init(meeting: planned("a", startsIn: startsIn), kind: .upcoming), live: nil, now: now)
            if case .upcoming(_, _, _, let canRecordNow)? = phase { return canRecordNow }
            return nil
        }
        #expect(canRecordNow(startsIn: 25 * 60) == false)
        #expect(canRecordNow(startsIn: 9 * 60) == true)
        #expect(canRecordNow(startsIn: -5 * 60) == true)
    }

    private func content(_ phase: PickyHUDDockMeetingPhase) -> PickyHUDDockMeetingContent {
        PickyHUDDockMeetingPolicy.content(for: PickyHUDDockMeetingPresentation(meetingID: "m", title: "11월 가격 정책 회의", phase: phase))
    }

    @Test func withABriefingTheRowOffersTheBriefingClosingAndRecording() {
        let row = content(.upcoming(minutes: 10, startsAt: now, briefing: .ready, canRecordNow: true))
        #expect(row.glyph == .upcoming)
        // The row always carries "기록 안 함" so it can be closed from the dock (17d5d679c).
        #expect(row.buttons.map(\.role) == [.briefing, .decline, .start])
        #expect(row.buttons.map(\.title.key) == ["meeting.dock.briefing", "meeting.dock.decline", "meeting.dock.startRecording"])
        #expect(row.allActions.map(\.role) == [.briefing, .decline, .start, .open])
        if case .text(let copy) = row.detail { #expect(copy.key == "meeting.dock.upcoming.briefing" && copy.arguments == [.count(10)]) } else { Issue.record("detail") }
    }

    @Test func withoutABriefingTheRowOffersClosingAndRecording() {
        let row = content(.upcoming(minutes: 3, startsAt: now, briefing: .off, canRecordNow: true))
        #expect(row.buttons.map(\.role) == [.decline, .start])
        #expect(row.extraActions.map(\.role) == [.open])
        if case .text(let copy) = row.detail { #expect(copy.key == "meeting.dock.upcoming") } else { Issue.record("detail") }
        if case .text(let due) = content(.upcoming(minutes: 0, startsAt: now, briefing: .off, canRecordNow: true)).detail { #expect(due.key == "meeting.dock.upcoming.now") } else { Issue.record("due") }
    }

    /// Since 2026-11-20 a briefing is written by itself only with automatic briefings on: otherwise the row offers it, follows it while
    /// it is written, and offers it again after a failure. Without the settings the offer is held back, and a briefing that exists still shows.
    @Test func theRowOffersTheBriefingUnlessItIsWrittenByItself() {
        func briefing(_ meeting: PickyMeetingSummary, _ settings: PickyMeetingSettings?) -> PickyMeetingBriefingStatus? {
            let phase = PickyMeetingPresentationBuilder.dockPhase(for: .init(meeting: meeting, kind: .upcoming), live: nil, settings: settings, now: now)
            if case .upcoming(_, _, let briefing, _)? = phase { return briefing }
            return nil
        }
        let asking = PickyMeetingSettings(transcriber: "apple", briefingAuto: false)
        let automatic = PickyMeetingSettings(transcriber: "apple", briefingAuto: true)
        let off = PickyMeetingSettings(transcriber: "apple", briefings: false)
        #expect(briefing(planned("a", startsIn: 300), asking) == .offered)
        #expect(briefing(planned("a", startsIn: 300), automatic) == .off)
        #expect(briefing(planned("a", startsIn: 300), off) == .off)
        #expect(briefing(planned("a", startsIn: 300), nil) == .off)
        #expect(briefing(planned("a", startsIn: 300, writing: true), asking) == .preparing)
        #expect(briefing(planned("a", startsIn: 300, failed: true), asking) == .failed)
        #expect(briefing(planned("a", startsIn: 300, briefing: "item-1"), nil) == .ready)
        #expect(briefing(planned("a", startsIn: 300, briefing: "item-1", failed: true), asking) == .ready, "a failed rewrite keeps the post")
    }

    @Test func anOfferedBriefingTakesTheBriefingsPlaceAndAsksFirst() {
        let inside = content(.upcoming(minutes: 10, startsAt: now, briefing: .offered, canRecordNow: true))
        #expect(inside.buttons.map(\.role) == [.prepareBriefing, .decline, .start])
        #expect(inside.buttons.map(\.isProminent) == [false, false, true])
        if case .text(let copy) = inside.detail { #expect(copy.key == "meeting.dock.upcoming.offer" && copy.arguments == [.count(10)]) } else { Issue.record("detail") }
        // Before the record window the offer is the row's answer: prominent, and last.
        let early = content(.upcoming(minutes: 25, startsAt: now, briefing: .offered, canRecordNow: false))
        #expect(early.buttons.map(\.role) == [.decline, .prepareBriefing])
        #expect(early.buttons.last?.isProminent == true)
        let preparing = content(.upcoming(minutes: 9, startsAt: now, briefing: .preparing, canRecordNow: true))
        #expect(preparing.buttons.map(\.role) == [.decline, .start])
        if case .text(let copy) = preparing.detail { #expect(copy.key == "meeting.dock.upcoming.preparing") } else { Issue.record("preparing") }
        let failed = content(.upcoming(minutes: 0, startsAt: now, briefing: .failed, canRecordNow: true))
        #expect(failed.tone == .caution)
        #expect(failed.buttons.first?.title.key == "meeting.dock.briefing.retry")
        if case .text(let copy) = failed.detail { #expect(copy.key == "meeting.dock.upcoming.now.failed") } else { Issue.record("failed") }
    }

    @Test func theUpcomingButtonsCallTheirOwnClosures() {
        var calls: [String] = []
        let presentation = PickyHUDDockMeetingPresentation(
            meetingID: "m", title: "t", phase: .upcoming(minutes: 5, startsAt: now, briefing: .ready, canRecordNow: true),
            onDecline: { calls.append("decline") }, onStart: { calls.append("start") }, onBriefing: { calls.append("briefing") },
            onPrepareBriefing: { calls.append("prepare") }
        )
        for role: PickyHUDDockMeetingButtonRole in [.briefing, .start, .decline, .prepareBriefing] { presentation.perform(role) }
        #expect(calls == ["briefing", "start", "decline", "prepare"])
    }

    // MARK: - Live lines to the Host

    private func line(_ id: Int, _ text: String = "text", final: Bool = true, atMs: Int? = nil, speaker: PickyMeetingTrackSpeaker? = .them) -> PickyMeetingLiveLine {
        PickyMeetingLiveLine(id: id, speaker: speaker, text: text, isFinal: final, atMs: atMs ?? id * 1_000)
    }

    @Test func finalLinesGoOutAboutEveryTwoMinutesAndEachOnlyOnce() {
        var batcher = PickyMeetingLiveTextBatcher(startedAt: now)
        let lines = [line(0, "안녕하세요"), line(1, "가격표는 제가 보낼게요", speaker: .me)]
        #expect(batcher.nextBatch(lines: lines, now: now.addingTimeInterval(60)) == nil, "not yet two minutes")
        let batch = batcher.nextBatch(lines: lines, now: now.addingTimeInterval(121))
        #expect(batch == [
            PickyMeetingLiveTextLine(atMs: 0, speaker: .them, text: "안녕하세요"),
            PickyMeetingLiveTextLine(atMs: 1_000, speaker: .me, text: "가격표는 제가 보낼게요"),
        ])
        #expect(batcher.nextBatch(lines: lines, now: now.addingTimeInterval(300)) == nil, "nothing new")
        let more = lines + [line(2, "다음 주 화요일까지요")]
        #expect(batcher.nextBatch(lines: more, now: now.addingTimeInterval(200)) == nil, "two minutes since the last report, not the start")
        #expect(batcher.nextBatch(lines: more, now: now.addingTimeInterval(250))?.map(\.text) == ["다음 주 화요일까지요"])
    }

    @Test func aLineStillBeingRevisedWaitsForItsFinalWords() {
        var batcher = PickyMeetingLiveTextBatcher(startedAt: now)
        let lines = [line(0, "끝난 말"), line(1, "아직 말하는 중", final: false)]
        #expect(batcher.nextBatch(lines: lines, now: now.addingTimeInterval(130))?.map(\.text) == ["끝난 말"])
        let settled = [line(0, "끝난 말"), line(1, "아직 말하는 중이었어요", final: true)]
        #expect(batcher.nextBatch(lines: settled, now: now.addingTimeInterval(260))?.map(\.text) == ["아직 말하는 중이었어요"])
    }

    @Test func aVeryTalkativeStretchIsReportedBeforeTheOldLinesFallOffTheTranscript() {
        var batcher = PickyMeetingLiveTextBatcher(startedAt: now)
        let lines = (0..<PickyMeetingLiveTextBatcher.earlyLineCount).map { line($0) }
        #expect(batcher.nextBatch(lines: Array(lines.dropLast()), now: now.addingTimeInterval(20)) == nil)
        #expect(batcher.nextBatch(lines: lines, now: now.addingTimeInterval(30))?.count == PickyMeetingLiveTextBatcher.earlyLineCount)
    }

    @Test func aLongLineIsCutToWhatTheHostTakes() {
        var batcher = PickyMeetingLiveTextBatcher(startedAt: now)
        let batch = batcher.nextBatch(lines: [line(0, String(repeating: "가", count: 5_000))], now: now.addingTimeInterval(130))
        #expect(batch?.first?.text.count == PickyMeetingLiveTextBatcher.maximumTextLength)
    }

    // MARK: - Candidates on the card

    private func candidate(_ atMs: Int, _ title: String) -> PickyMeetingLiveCandidate { PickyMeetingLiveCandidate(atMs: atMs, title: title) }

    @Test func aPromiseSitsUnderTheLineClosestToItsTime() {
        let lines = (0..<4).map { line($0, atMs: $0 * 10_000) }
        let placement = PickyMeetingCandidatePlacement.place(
            [candidate(21_000, "마야 님에게 가격표 메일"), candidate(30_000, "견적서 다시 보내기")], lines: lines, visibleLineLimit: 5
        )
        #expect(placement.byLineID == [2: ["마야 님에게 가격표 메일"], 3: ["견적서 다시 보내기"]])
        #expect(placement.stray.isEmpty && placement.total == 2)
    }

    @Test func aPromiseWhoseLineScrolledOffTheCardIsListedApart() {
        let lines = (0..<10).map { line($0, atMs: $0 * 10_000) }
        let placement = PickyMeetingCandidatePlacement.place(
            [candidate(10_000, "오래된 약속"), candidate(95_000, "방금 한 약속")], lines: lines, visibleLineLimit: 5
        )
        #expect(placement.stray == ["오래된 약속"])
        #expect(placement.byLineID == [9: ["방금 한 약속"]])
    }

    @Test func withoutLiveLinesEveryPromiseIsListedApart() {
        let placement = PickyMeetingCandidatePlacement.place([candidate(1_000, "a"), candidate(2_000, "b")], lines: [], visibleLineLimit: 5)
        #expect(placement.stray == ["a", "b"] && placement.byLineID.isEmpty)
    }

    @Test func theCardShowsThePromisesTheHostFound() {
        let lines = (0..<8).map { line($0, "발언 \($0)", atMs: $0 * 10_000) }
        let meeting = planned("live", startsIn: -60, status: .recording, candidates: [candidate(10_000, "오래된 약속"), candidate(70_000, "방금 한 약속")])
        let live = PickyMeetingLiveSnapshot(lines: lines, health: .listening, elapsed: 80)
        let card = PickyMeetingPresentationBuilder.card(
            for: meeting, detail: nil, live: live, groqFinishedMilliseconds: nil, pickleTitle: { _ in nil }, now: now
        )
        guard case .live(let presentation)? = card?.phase else { Issue.record("expected the live card"); return }
        let shown = PickyMeetingCardPolicy.visibleLines(presentation.lines)
        #expect(shown.first { $0.text == "발언 7" }?.actionCandidates == ["방금 한 약속"])
        #expect(presentation.strayCandidates == ["오래된 약속"])
    }

    // MARK: - The card before and during the recording

    private func upcoming(_ meeting: PickyMeetingSummary, briefingBody: String? = nil, settings: PickyMeetingSettings? = nil) -> PickyMeetingCardUpcoming? {
        let card = PickyMeetingPresentationBuilder.card(
            for: meeting, detail: nil, live: nil, groqFinishedMilliseconds: nil, pickleTitle: { _ in nil }, briefingBody: briefingBody,
            settings: settings, now: now
        )
        guard case .upcoming(let upcoming)? = card?.phase else { return nil }
        return upcoming
    }

    @Test func aPlannedMeetingHasACardThatCountsWholeMinutesUp() {
        #expect(upcoming(planned("a", startsIn: 600))?.minutes == 10)
        #expect(upcoming(planned("a", startsIn: 601))?.minutes == 11)
        #expect(upcoming(planned("a", startsIn: 30))?.minutes == 1)
        // Once it is time there is no countdown left.
        #expect(upcoming(planned("a", startsIn: -120))?.minutes == 0)
    }

    @Test func theCardSaysWhenItStartsAndHowSoonAndNamesTheAttendees() throws {
        let start = now.addingTimeInterval(600)
        let event = PickyMeetingCalendarEvent(title: "디자인 리뷰", start: start, attendees: [PickyMeetingAttendee(name: "마야"), PickyMeetingAttendee(name: "하르샤")])
        let meeting = PickyMeetingSummary(id: "a", title: "디자인 리뷰", source: .planned, status: .planned, event: event, createdAt: Date(timeIntervalSince1970: 0))
        let card = try #require(PickyMeetingPresentationBuilder.card(
            for: meeting, detail: nil, live: nil, groqFinishedMilliseconds: nil, pickleTitle: { _ in nil }, now: now))
        #expect(PickyMeetingCardPolicy.metaParts(card) == [
            .copy(PickyMeetingCopy("meeting.card.upcoming.meta", .string(PickyMeetingTimeFormat.clock(start)), .count(10))),
            .verbatim("마야, 하르샤"),
        ])
        var due = card
        due.phase = .upcoming(PickyMeetingCardUpcoming(startsAt: start, minutes: 0, briefing: .off, canRecordNow: true, autoRecord: false))
        #expect(PickyMeetingCardPolicy.metaParts(due).first == .copy(PickyMeetingCopy("meeting.card.meta.started", .string(PickyMeetingTimeFormat.clock(start)))))
    }

    @Test func theStartButtonShowsInsideTheRecordWindowAndTheAutoRecordSwitchBefore() throws {
        let inside = try #require(upcoming(planned("a", startsIn: 9 * 60)))
        #expect(inside.canRecordNow && PickyMeetingCardPolicy.recordControl(inside) == .start)
        let early = try #require(upcoming(planned("a", startsIn: 11 * 60, autoRecord: true)))
        #expect(!early.canRecordNow && PickyMeetingCardPolicy.recordControl(early) == .autoRecordSwitch)
        #expect(early.autoRecord)
        #expect(try #require(upcoming(planned("a", startsIn: 11 * 60))).autoRecord == false)
    }

    @Test func theBriefingSectionNeedsAPostAndItsPreviewNeedsTheLoadedBody() throws {
        #expect(upcoming(planned("a", startsIn: 300))?.briefing == .off)
        #expect(upcoming(planned("a", startsIn: 300), settings: PickyMeetingSettings(transcriber: "apple"))?.briefing == .offered)
        let ready = try #require(upcoming(planned("a", startsIn: 300, briefing: "item-1")))
        #expect(ready.briefing == .ready && ready.briefingPreview == nil)
        let body = "지난 회의에서 정한 것:\n- 할인 15%\n\n- 재무팀 확인\n\n오늘 정할 것: 할인율\n참석: 마야"
        #expect(try #require(upcoming(planned("a", startsIn: 300, briefing: "item-1"), briefingBody: body)).briefingPreview
            == "지난 회의에서 정한 것:\n- 할인 15%\n- 재무팀 확인\n오늘 정할 것: 할인율")
        // An empty body shows only the link.
        #expect(try #require(upcoming(planned("a", startsIn: 300, briefing: "item-1"), briefingBody: " \n\n")).briefingPreview == nil)
    }

    @Test func aPlannedMeetingWithoutAnEventTimeHasNoCard() {
        let meeting = PickyMeetingSummary(id: "a", title: "a", source: .planned, status: .planned, createdAt: Date(timeIntervalSince1970: 0))
        #expect(PickyMeetingPresentationBuilder.card(
            for: meeting, detail: nil, live: nil, groqFinishedMilliseconds: nil, pickleTitle: { _ in nil }, now: now) == nil)
    }

    @Test func aDetectedCallsCardIsKeyedApartFromEveryMeeting() {
        let call = PickyDetectedCall(id: "zoom-1", appName: "Zoom", bundleID: "us.zoom.xos")
        let card = PickyMeetingPresentationBuilder.callCard(for: call)
        #expect(card.phase == .detectedCall && card.title == L10n.t("meeting.dock.detected.title", "Zoom"))
        #expect(PickyMeetingCardPolicy.metaParts(card) == [.copy(PickyMeetingCopy("meeting.card.call.meta"))])
        #expect(PickyMeetingPresentationBuilder.callID(ofCardID: card.meetingID) == "zoom-1")
        #expect(PickyMeetingPresentationBuilder.callID(ofCardID: "meeting-1") == nil)
    }

    @Test func theLiveCardAsksAboutTheNextMeetingOnlyWhileTheHostOffersTheSwitch() throws {
        let recording = planned("rec", startsIn: -600, status: .recording)
        let next = planned("next", startsIn: 30)
        func handover(_ meetings: [PickyMeetingSummary], declined: Set<String> = []) -> PickyMeetingSummary? {
            PickyMeetingPresentationBuilder.handoverCandidate(meetings: meetings, excluding: declined, now: now)
        }
        // The dock's condition: a planned meeting within a minute of its start (or started less than 15 minutes ago).
        #expect(handover([recording, next])?.id == "next")
        #expect(handover([recording, planned("later", startsIn: 61)]) == nil)
        #expect(handover([recording, next], declined: ["next"]) == nil)

        func card(_ next: PickyMeetingSummary?) throws -> PickyMeetingCardPresentation {
            try #require(PickyMeetingPresentationBuilder.card(
                for: recording, detail: nil, live: nil, groqFinishedMilliseconds: nil, pickleTitle: { _ in nil }, handoverNext: next, now: now))
        }
        #expect(try card(next).handover == PickyMeetingCardHandover(nextMeetingID: "next", nextTitle: "Meeting next"))
        #expect(try card(nil).handover == nil)
    }
}
