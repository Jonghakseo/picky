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
        candidates: [PickyMeetingLiveCandidate]? = nil
    ) -> PickyMeetingSummary {
        PickyMeetingSummary(
            id: id, title: "Meeting \(id)", source: status == .planned ? .planned : .recorded, status: status,
            event: PickyMeetingCalendarEvent(title: "Meeting \(id)", start: now.addingTimeInterval(startsIn)),
            autoRecord: autoRecord, briefingItemId: briefing, liveCandidates: candidates,
            createdAt: Date(timeIntervalSince1970: 0), updatedAt: Date(timeIntervalSince1970: 100)
        )
    }

    private func choice(_ meetings: [PickyMeetingSummary], dismissed: Set<String> = [], lead: TimeInterval = 600) -> PickyMeetingPresentationBuilder.DockChoice? {
        PickyMeetingPresentationBuilder.dockChoice(
            meetings: meetings, observed: [], dismissed: [], handoverDeclined: [], upcomingDismissed: dismissed, upcomingLead: lead, now: now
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
            id: "done", title: "Done", source: .recorded, status: .ready, createdAt: Date(timeIntervalSince1970: 0), updatedAt: Date(timeIntervalSince1970: 500)
        )
        let result = PickyMeetingPresentationBuilder.dockChoice(
            meetings: [ready, planned("soon", startsIn: 200)], observed: ["done"], dismissed: [], handoverDeclined: [], now: now
        )
        #expect(result?.meeting.id == "soon")
    }

    @Test func theRowCountsWholeMinutesUpAndKnowsAboutTheBriefing() {
        func phase(_ meeting: PickyMeetingSummary) -> PickyHUDDockMeetingPhase? {
            PickyMeetingPresentationBuilder.dockPhase(for: .init(meeting: meeting, kind: .upcoming), live: nil, now: now)
        }
        let start = now.addingTimeInterval(10 * 60 - 20)
        #expect(phase(planned("a", startsIn: 10 * 60 - 20, briefing: "item-1")) == .upcoming(minutes: 10, startsAt: start, hasBriefing: true))
        #expect(phase(planned("a", startsIn: 10 * 60 - 20)) == .upcoming(minutes: 10, startsAt: start, hasBriefing: false))
        if case .upcoming(let minutes, _, _)? = phase(planned("a", startsIn: -120)) { #expect(minutes == 0) } else { Issue.record("past start") }
    }

    private func content(_ phase: PickyHUDDockMeetingPhase) -> PickyHUDDockMeetingContent {
        PickyHUDDockMeetingPolicy.content(for: PickyHUDDockMeetingPresentation(meetingID: "m", title: "11월 가격 정책 회의", phase: phase))
    }

    @Test func withABriefingTheRowOffersTheBriefingAndRecordingAndKeepsClosingInTheMenu() {
        let row = content(.upcoming(minutes: 10, startsAt: now, hasBriefing: true))
        #expect(row.glyph == .upcoming)
        #expect(row.buttons.map(\.role) == [.briefing, .start])
        #expect(row.buttons.map(\.title.key) == ["meeting.dock.briefing", "meeting.dock.startRecording"])
        #expect(row.extraActions.map(\.role) == [.dismiss], "closing the row has no room on it, but it is still there")
        if case .text(let copy) = row.detail { #expect(copy.key == "meeting.dock.upcoming.briefing" && copy.arguments == [.count(10)]) } else { Issue.record("detail") }
    }

    @Test func withoutABriefingTheRowOffersClosingAndRecording() {
        let row = content(.upcoming(minutes: 3, startsAt: now, hasBriefing: false))
        #expect(row.buttons.map(\.role) == [.dismiss, .start])
        #expect(row.extraActions.isEmpty)
        if case .text(let copy) = row.detail { #expect(copy.key == "meeting.dock.upcoming") } else { Issue.record("detail") }
        if case .text(let due) = content(.upcoming(minutes: 0, startsAt: now, hasBriefing: false)).detail { #expect(due.key == "meeting.dock.upcoming.now") } else { Issue.record("due") }
    }

    @Test func theUpcomingButtonsCallTheirOwnClosures() {
        var calls: [String] = []
        let presentation = PickyHUDDockMeetingPresentation(
            meetingID: "m", title: "t", phase: .upcoming(minutes: 5, startsAt: now, hasBriefing: true),
            onDismiss: { calls.append("dismiss") }, onStart: { calls.append("start") }, onBriefing: { calls.append("briefing") }
        )
        for role: PickyHUDDockMeetingButtonRole in [.briefing, .start, .dismiss] { presentation.perform(role) }
        #expect(calls == ["briefing", "start", "dismiss"])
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

    @Test func theCardShowsThePromisesTheHostFoundAndCountsThemAll() {
        let lines = (0..<8).map { line($0, "발언 \($0)", atMs: $0 * 10_000) }
        let meeting = planned("live", startsIn: -60, status: .recording, candidates: [candidate(10_000, "오래된 약속"), candidate(70_000, "방금 한 약속")])
        let live = PickyMeetingLiveSnapshot(lines: lines, health: .listening, elapsed: 80)
        let card = PickyMeetingPresentationBuilder.card(
            for: meeting, detail: nil, live: live, groqFinishedMilliseconds: nil, showsConsentNotice: false, pickleTitle: { _ in nil }, now: now
        )
        guard case .live(let presentation)? = card?.phase else { Issue.record("expected the live card"); return }
        let shown = PickyMeetingCardPolicy.visibleLines(presentation.lines)
        #expect(shown.first { $0.text == "발언 7" }?.actionCandidates == ["방금 한 약속"])
        #expect(presentation.strayCandidates == ["오래된 약속"])
        #expect(PickyMeetingCardPolicy.candidateCount(presentation) == 2)
    }

    // MARK: - The recording notice

    @Test func aClosedRecordingNoticeStaysClosedAfterARestart() throws {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("PickyConsent-\(UUID().uuidString)/consent.json")
        defer { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }
        let first = PickyMeetingConsentNoticeStore(fileURL: file)
        #expect(!first.isDismissed("m1"))
        first.dismiss("m1")
        #expect(first.isDismissed("m1"))

        let afterRestart = PickyMeetingConsentNoticeStore(fileURL: file)
        #expect(afterRestart.isDismissed("m1"))
        #expect(!afterRestart.isDismissed("m2"), "another meeting shows its own notice")
    }

    @Test func theNoticeFileKeepsOnlyTheNewestMeetings() {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("PickyConsent-\(UUID().uuidString)/consent.json")
        defer { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }
        let store = PickyMeetingConsentNoticeStore(fileURL: file)
        for index in 0...PickyMeetingConsentNoticeStore.maximumRemembered { store.dismiss("m\(index)") }
        #expect(!store.isDismissed("m0") && store.isDismissed("m\(PickyMeetingConsentNoticeStore.maximumRemembered)"))
    }
}
