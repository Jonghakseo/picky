//
//  PickyMeetingProtocolTests.swift
//  PickyTests
//
//  The meeting messages are defined in agentd/src/domain/meeting.ts and agentd/src/host/meeting-protocol.ts and pinned by one
//  fixture per message in contracts/meetings/ (each fixture was checked against the zod schemas). This is the Swift half: the
//  bytes the app sends match the fixtures, and the events the Host sends decode with every field.
//

import Foundation
import Testing
@testable import Picky

private let commandFixtures = [
    "add-meeting-material.command.json",
    "add-meeting-material-text.command.json",
    "remove-meeting-material.command.json",
    "reread-meeting-material.command.json",
    "set-meeting-material-text.command.json",
    "write-meeting-briefing.command.json",
    "sync-meeting-calendar.command.json",
    "list-calendar-events.command.json",
    "set-meeting-settings-step2.command.json",
    "set-meeting-auto-record.command.json",
    "set-meeting-series-excluded.command.json",
    "report-meeting-live-text.command.json",
    "set-meeting-memo.command.json",
    "import-meeting-text.command.json",
    "finish-meeting-transcript-with-apple.command.json",
    "add-meeting-memo.command.json",
    "set-meeting-context.command.json",
    "set-meeting-voice-name.command.json",
    "summarize-meeting-scheduled.command.json",
    "mark-meeting-notes-read.command.json",
    "add-meeting-action.command.json",
    "fail-meeting-transcript.command.json",
    "hand-off-meeting-actions.command.json",
    "import-meeting.command.json",
    "link-meeting-event.command.json",
    "edit-meeting.command.json",
    "list-meetings.command.json",
    "report-meeting-capture.command.json",
    "retranscribe-meeting.command.json",
    "search-meetings.command.json",
    "set-meeting-action-done.command.json",
    "remove-meeting-action.command.json",
    "set-meeting-settings.command.json",
    "start-meeting-recording.command.json",
    "submit-meeting-transcript.command.json",
]
private let eventFixtures = [
    "meeting-command-result-calendar.event.json",
    "meeting-command-result-calendar-events.event.json",
    "meeting-transcription-requested-apple-remainder.event.json",
    "meeting-command-result-text-only.event.json",
    "meeting-capture-requested.event.json",
    "meeting-command-result-lists.event.json",
    "meeting-command-result.event.json",
    "meeting-recovery-requested.event.json",
    "meeting-transcription-cancelled-all.event.json",
    "meeting-transcription-cancelled.event.json",
    "meeting-transcription-requested.event.json",
    "meetings-snapshot.event.json",
]

struct PickyMeetingProtocolTests {
    private func fixtureData(_ name: String) throws -> Data {
        let url = try #require(try fixtureURLs(in: "contracts/meetings").first { $0.lastPathComponent == name }, "Missing fixture \(name)")
        return try Data(contentsOf: url)
    }

    private func object(_ data: Data) throws -> NSDictionary {
        try #require(try JSONSerialization.jsonObject(with: data) as? NSDictionary)
    }

    private func decodeEvent(_ name: String) throws -> PickyMeetingEvent {
        let envelope = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: fixtureData(name))
        guard case .meeting(let event) = envelope.event else { throw Failure.notAMeetingEvent(name) }
        return event
    }

    private enum Failure: Error { case notAMeetingEvent(String) }

    private func date(_ iso: String) throws -> Date {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return try #require(formatter.date(from: iso))
    }

    /// Every fixture in the folder is covered here, so a message added on the TypeScript side cannot slip past the app.
    @Test func everyFixtureIsExercised() throws {
        let names = try fixtureURLs(in: "contracts/meetings").map(\.lastPathComponent)
        #expect(names == (commandFixtures + eventFixtures + virtualMeetingCommandFixtures + virtualMeetingEventFixtures).sorted())
    }

    // MARK: - Commands

    @Test func commandsTheAppBuildsMatchTheirFixtures() throws {
        let event = PickyMeetingCalendarEvent(
            title: "11월 가격 정책 회의",
            start: try date("2026-11-04T02:00:00.000Z"),
            end: try date("2026-11-04T02:45:00.000Z"),
            attendees: [PickyMeetingAttendee(name: "마야", email: "maya@example.com"), PickyMeetingAttendee(name: "하르샤")],
            origin: .google, ref: "google:pricing-1104", location: "3층 회의실"
        )
        let segments = [
            PickyMeetingSegment(startMs: 238_000, endMs: 251_000, speaker: .them, voice: 2, text: "가격표는 언제쯤 받아 볼 수 있을까요?"),
            PickyMeetingSegment(startMs: 252_000, endMs: 260_000, speaker: .me, text: "가격표는 제가 오늘 오후까지 메일로 보내드릴게요.", suspect: false),
            PickyMeetingSegment(startMs: 261_000, endMs: 268_000, text: "자막 한 줄", suspect: true),
        ]
        let folder = "/Users/me/Library/Application Support/Picky/Host/meetings/meeting-recording-1"
        let built: [String: PickyCommandEnvelope] = [
            "list-meetings.command.json": .listMeetings(since: try date("2026-11-04T00:00:00.000Z"), upcoming: false, limit: 20, id: "meeting-cmd-list-001"),
            "search-meetings.command.json": .searchMeetings("가격표", meetingId: "meeting-ready-1", id: "meeting-cmd-search-001"),
            "start-meeting-recording.command.json": .startMeetingRecording(title: "주간 1:1", switchRecording: true, id: "meeting-cmd-start-001"),
            "import-meeting.command.json": .importMeeting(
                path: "/Users/me/Downloads/현장 미팅.m4a", title: "현장 미팅", at: try date("2026-11-03T08:02:00.000Z"),
                transcriber: PickyMeetingTranscriber.groqAccurate, id: "meeting-cmd-import-001"
            ),
            "link-meeting-event.command.json": .linkMeetingEvent("meeting-ready-1", event: event, id: "meeting-cmd-link-001"),
            "edit-meeting.command.json": .editMeeting(
                "meeting-ready-1", attendees: [PickyMeetingAttendee(name: "마야", email: "maya@example.com"), PickyMeetingAttendee(name: "민지")],
                location: "3층 회의실", startedAt: try date("2026-11-04T07:00:00.000Z"), speakerCount: 3, id: "meeting-cmd-edit-001"
            ),
            "retranscribe-meeting.command.json": .retranscribeMeeting("meeting-ready-1", transcriber: PickyMeetingTranscriber.groqTurbo, id: "meeting-cmd-retranscribe-001"),
            "add-meeting-action.command.json": .addMeetingAction("meeting-ready-1", title: "견적서 다시 보내기", evidenceMs: 252_000, id: "meeting-cmd-add-action-001"),
            "set-meeting-action-done.command.json": .setMeetingActionDone("meeting-ready-1", number: 3, done: true, id: "meeting-cmd-done-001"),
            "remove-meeting-action.command.json": .removeMeetingAction("meeting-ready-1", number: 3, id: "meeting-cmd-remove-action-001"),
            "hand-off-meeting-actions.command.json": .handOffMeetingActions("meeting-ready-1", numbers: [2, 3], mode: .group, cwd: "/Users/me/work/billing", id: "meeting-cmd-handoff-001"),
            "set-meeting-settings.command.json": .setMeetingSettings(transcriber: PickyMeetingTranscriber.groqTurbo, id: "meeting-cmd-settings-001"),
            "report-meeting-capture.command.json": .reportMeetingCapture(
                "meeting-recording-1", generation: 3, state: .finished,
                files: [PickyMeetingAudioFile(role: .system, path: "\(folder)/audio/system.m4a", bytes: 1_048_576, durationMs: 60_000)],
                interrupted: true, startedAt: try date("2026-11-05T01:00:00.000Z"), endedAt: try date("2026-11-05T01:01:00.000Z"),
                id: "meeting-cmd-report-001"
            ),
            "submit-meeting-transcript.command.json": .submitMeetingTranscript(
                "meeting-ready-1", generation: 2, runId: "run-groq-1", durationMs: 2_528_000, sentSeconds: 2528.5, segments: segments, id: "meeting-cmd-submit-001"
            ),
            "import-meeting-text.command.json": .importMeeting(
                path: "/Users/me/Downloads/주간 회의.vtt", title: "주간 회의", at: try date("2026-11-03T05:00:00.000Z"), id: "meeting-cmd-import-text-001"
            ),
            "mark-meeting-notes-read.command.json": .markMeetingNotesRead("meeting-ready-1", id: "meeting-cmd-notes-read-001"),
            "set-meeting-context.command.json": .setMeetingContext(
                "meeting-ready-1", text: "마야(PM), 하르샤(디자이너), Altos(고객사)\n결제 연동 B안을 정하는 자리", id: "meeting-cmd-context-001"
            ),
            "set-meeting-voice-name.command.json": .setMeetingVoiceName(
                "meeting-ready-1", runId: "run-groq-1", voice: 2, name: "마야", me: false, id: "meeting-cmd-voice-name-001"
            ),
            "summarize-meeting-scheduled.command.json": .summarizeMeeting("meeting-ready-1", scheduledOnly: true, id: "meeting-cmd-summarize-scheduled-001"),
            "add-meeting-memo.command.json": .addMeetingMemo("meeting-ready-1", text: "마야 님이 예산 결정권자예요", atMs: 750_000, id: "meeting-cmd-memo-001"),
            "set-meeting-memo.command.json": .setMeetingMemo(
                "meeting-ready-1", text: "# 가격 논의\n- 02:05 마야 님이 예산 결정권자예요\n- [x] 다음 주까지 가격표 확정",
                base: "# 가격 논의\n- 02:05 마야 님이 예산 결정권자예요", id: "meeting-cmd-memo-set-001"
            ),
            "finish-meeting-transcript-with-apple.command.json": .finishMeetingTranscriptWithApple("meeting-ready-1", id: "meeting-cmd-finish-apple-001"),
            "sync-meeting-calendar.command.json": .syncMeetingCalendar(id: "meeting-cmd-sync-001"),
            "list-calendar-events.command.json": .listCalendarEvents(
                from: try date("2026-11-01T15:00:00.000Z"), to: try date("2026-11-08T15:00:00.000Z"), id: "meeting-cmd-calendar-events-001"
            ),
            "write-meeting-briefing.command.json": .writeMeetingBriefing("meeting-planned-1", deliverAt: try date("2026-11-06T06:15:00.000Z"), id: "meeting-cmd-brief-001"),
            "set-meeting-auto-record.command.json": .setMeetingAutoRecord("meeting-planned-1", on: true, id: "meeting-cmd-autorecord-001"),
            "set-meeting-series-excluded.command.json": .setMeetingSeriesExcluded("google:weekly-release", excluded: true, title: "정기배포", id: "meeting-cmd-series-excluded-001"),
            "set-meeting-settings-step2.command.json": .setMeetingSettings(
                PickyMeetingSettingsChange(
                    calendarSync: false, briefings: true, briefingAuto: true, briefingLeadMinutes: 20, briefingInstructions: "주간 회의는 #growth 채널의 최근 일주일을 훑어 줘",
                    detectCalls: false, liveCandidates: true
                ),
                id: "meeting-cmd-settings-002"
            ),
            "report-meeting-live-text.command.json": .reportMeetingLiveText(
                "meeting-recording-1", generation: 1,
                lines: [
                    PickyMeetingLiveTextLine(atMs: 312_000, speaker: .them, text: "다음 주까지 가격표를 보내 드릴게요"),
                    PickyMeetingLiveTextLine(atMs: 318_000, speaker: .me, text: "네, 계약서는 제가 정리할게요"),
                    PickyMeetingLiveTextLine(atMs: 330_000, text: "(발언자를 알 수 없는 줄)"),
                ],
                id: "meeting-cmd-live-001"
            ),
            "fail-meeting-transcript.command.json": .failMeetingTranscript(
                "meeting-ready-1", generation: 2, runId: "run-groq-2", error: "groq budget used up", retryAt: try date("2026-11-05T05:00:00.000Z"), id: "meeting-cmd-fail-001"
            ),
            "add-meeting-material.command.json": .addMeetingMaterial("meeting-planned-1", content: "https://www.notion.so/team/pricing-faq", id: "meeting-cmd-material-add-001"),
            "add-meeting-material-text.command.json": .addMeetingMaterial(
                "meeting-planned-1", content: "갱신일 2027-01-15, 3년 약정", title: "Altos 계약 조건 메일", id: "meeting-cmd-material-add-002"
            ),
            "remove-meeting-material.command.json": .removeMeetingMaterial("meeting-planned-1", materialId: "mat_found1", id: "meeting-cmd-material-remove-001"),
            "reread-meeting-material.command.json": .rereadMeetingMaterial("meeting-planned-1", materialId: "mat_gdoc1", id: "meeting-cmd-material-reread-001"),
            "set-meeting-material-text.command.json": .setMeetingMaterialText(
                "meeting-planned-1", materialId: "mat_gdoc1", text: "1. 인상 대상: 연간 요금제 전체\n2. 적용일: 2027-01-01", id: "meeting-cmd-material-text-001"
            ),
        ]
        #expect(Set(built.keys) == Set(commandFixtures))
        for (name, command) in built {
            let encoded = try JSONEncoder.pickyAgentProtocolEncoder().encode(command)
            #expect(try object(encoded) == object(fixtureData(name)), "\(name) differs from what the app sends")
        }
    }

    /// `query` is one wire field for a repository question and for meeting search words; the repository one keeps its object form.
    @Test func theQueryFieldStillCarriesRepositoryQuestionsAsObjects() throws {
        let repository = PickyCommandEnvelope.queryRepository(cwd: "/tmp/project", query: .summary, id: "cmd-1")
        let json = try object(JSONEncoder.pickyAgentProtocolEncoder().encode(repository))
        #expect((json["query"] as? NSDictionary)?["kind"] as? String == "summary")
        let search = try object(JSONEncoder.pickyAgentProtocolEncoder().encode(PickyCommandEnvelope.searchMeetings("가격", id: "meeting-cmd-1")))
        #expect(search["query"] as? String == "가격")
    }

    // MARK: - Events

    @Test func aSnapshotCarriesTheFixtureValues() throws {
        guard case .snapshot(let snapshot) = try decodeEvent("meetings-snapshot.event.json") else { Issue.record("not a snapshot"); return }
        #expect(snapshot.revision == 12)
        #expect(snapshot.settings == PickyMeetingSettings(
            transcriber: PickyMeetingTranscriber.groqTurbo, briefingAuto: true, briefingLeadMinutes: 15, briefingInstructions: "주간 회의는 #growth 채널의 최근 일주일을 훑어 줘", detectCalls: false
        ))
        #expect(snapshot.meetings.map(\.id) == ["meeting-recording-1", "meeting-ready-1", "meeting-imported-1", "meeting-planned-1", "meeting-failed-1"])
        #expect(snapshot.meetings.map(\.status) == [.recording, .ready, .waitingApp, .planned, .failed])

        let ready = snapshot.meetings[1]
        #expect(ready.source == .recorded)
        #expect(ready.durationMs == 2_528_000)
        #expect(ready.actionCounts == PickyMeetingActionCounts(total: 4, open: 1, handing: 0, running: 1, done: 2))
        #expect(ready.visibleRunId == "run-groq-1" && ready.notesUnread == true && ready.hasUnreadNotes && ready.hasNotes == true)
        #expect(ready.bytes == 34_603_008)
        let event = try #require(ready.event)
        #expect(event.title == "11월 가격 정책 회의" && event.origin == .manual && event.ref == nil)
        #expect(event.attendees == [PickyMeetingAttendee(name: "마야", email: "maya@example.com"), PickyMeetingAttendee(name: "하르샤")])
        #expect(event.end != nil)

        let imported = snapshot.meetings[2]
        #expect(imported.source == .imported && imported.wait == PickyMeetingWait(reason: .needsApp))
        #expect(imported.transcriber == PickyMeetingTranscriber.apple)

        let planned = snapshot.meetings[3]
        #expect(planned.startedAt == nil && planned.event?.origin == .screen && planned.event?.attendees == [])
        #expect(planned.briefingFailure == PickyMeetingBriefingFailure(at: try date("2026-11-06T06:16:00.000Z"), reason: "The briefing could not be written: the primary did not answer"))

        let failed = snapshot.meetings[4]
        #expect(failed.failure == "summary timed out" && failed.interrupted)
    }

    @Test func aCommandResultCarriesTheFullMeeting() throws {
        guard case .commandResult(let result) = try decodeEvent("meeting-command-result.event.json") else { Issue.record("not a result"); return }
        #expect(result.commandId == "meeting-cmd-get-001")
        #expect(result.meetings == nil && result.hits == nil && result.duplicate == nil)
        let meeting = try #require(result.meeting)
        #expect(meeting.id == "meeting-ready-1" && meeting.summary.status == .ready)
        #expect(meeting.summary.speakerCount == 3 && meeting.summary.speakerCountFromAttendees == true)
        #expect(meeting.summary.location == "3층 회의실" && meeting.summary.event?.location == "3층 회의실")
        #expect(meeting.audio.map(\.role) == [.system, .mic])
        #expect(meeting.audio.first?.durationMs == 2_528_000 && meeting.audio.last?.durationMs == nil)
        #expect(meeting.folder.hasSuffix("/meetings/meeting-ready-1"))
        #expect(meeting.notes?.decisions.count == 2 && meeting.notes?.runId == "run-groq-1")
        #expect(meeting.notes?.summary.hasPrefix("연간 요금제") == true)
        #expect(meeting.actions.map(\.status) == [.done, .running, .open, .done])
        #expect(meeting.actions.map(\.owner) == [.me, .unknown, .unknown, .other])
        #expect(meeting.actions.map(\.ownerName) == [nil, nil, nil, "마야"])
        #expect(meeting.actions[1].pickleSessionId == "session-refund-1")
        #expect(meeting.actions[2].reason == "피클을 만들지 못했어요" && meeting.actions[2].quote == nil)
        #expect(meeting.actions[0].evidenceMs == 252_000 && meeting.actions[0].quote?.hasPrefix("가격표는") == true)
        #expect(meeting.runs.map(\.transcriber) == [PickyMeetingTranscriber.apple, PickyMeetingTranscriber.groqTurbo])
        #expect(meeting.runs.last?.sentSeconds == 2528.5 && meeting.runs.first?.sentSeconds == nil)
        #expect(meeting.runs.allSatisfy { $0.state == .done })
        #expect(meeting.runs.first?.voiceNames == [] && meeting.runs.last?.voiceName(1)?.isMe == true && meeting.runs.last?.voiceName(2)?.name == "마야")
        #expect(meeting.summary.event?.attendees.first == PickyMeetingAttendee(name: "서종학", email: "jonghak@example.com", isSelf: true))
        #expect(meeting.summary.event?.attendees.dropFirst().allSatisfy { !$0.isSelf } == true)
        // The meeting's own list, which differs from the event's once the user edited it.
        #expect(meeting.summary.people.map(\.name) == ["서종학", "마야", "민지"])
        #expect(meeting.context == "마야(PM), 하르샤(디자이너), Altos(고객사)\n결제 연동 B안을 정하는 자리")
        // The materials: a link Picky read, one being read, one it could not read, a text of the user's, and one the briefing found.
        #expect(meeting.materials.map(\.id) == ["mat_notion1", "mat_slack1", "mat_gdoc1", "mat_text1", "mat_found1"])
        #expect(meeting.materials.map(\.origin) == [.memo, .context, .added, .added, .briefing])
        #expect(meeting.materials.map(\.state) == [.read, .reading, .failed, .read, .read])
        #expect(meeting.materials[0].textBy == .picky && meeting.materials[0].text?.hasPrefix("- 연간 요금제 12% 인상") == true)
        #expect(meeting.materials[0].readAt == (try date("2026-11-04T01:42:00.000Z")))
        #expect(meeting.materials[1].text == nil && meeting.materials[1].readAt == nil)
        #expect(meeting.materials[2].failure == .noTool)
        #expect(meeting.materials[3].url == nil && meeting.materials[3].textBy == .user)
    }

    /// A Host from before the materials sends none, and a reason this build does not know still reads as a failure.
    @Test func aDetailWithoutMaterialsHasNoneAndAnUnknownFailureIsStillAFailure() throws {
        guard case .commandResult(let result) = try decodeEvent("meeting-command-result-text-only.event.json") else { Issue.record("not a result"); return }
        #expect(result.meeting?.materials == [])
        let material = try JSONDecoder.pickyAgentProtocolDecoder().decode(
            PickyMeetingMaterial.self,
            from: Data(#"{"id":"m","origin":"added","url":"https://example.com/a","title":"example.com/a","state":"failed","failure":"quotaExceeded"}"#.utf8)
        )
        #expect(material.failure == .failed)
    }

    @Test func aCommandResultCanCarryEveryKindOfAnswer() throws {
        guard case .commandResult(let result) = try decodeEvent("meeting-command-result-lists.event.json") else { Issue.record("not a result"); return }
        #expect(result.meetings?.map(\.id) == ["meeting-recording-1", "meeting-planned-1"])
        #expect(result.segments?.count == 3)
        #expect(result.segments?[0].speaker == .them && result.segments?[0].voice == 2 && result.segments?[2].speaker == nil && result.segments?[2].suspect == true)
        let hit = try #require(result.hits?.first)
        #expect(hit.meetingId == "meeting-ready-1" && hit.runId == "run-groq-1" && hit.segment.startMs == 238_000)
        #expect(result.actions?.count == 4)
        #expect(result.settings == PickyMeetingSettings(transcriber: PickyMeetingTranscriber.apple, briefingAuto: true), "a fixture without briefingAuto is an older Host's")
        #expect(result.pickles == [PickyMeetingHandedOffPickle(numbers: [2, 3], sessionId: "session-group-1")])
        #expect(result.duplicate == true)
        #expect(result.meeting?.id == "meeting-ready-1")
    }

    @Test func aCalendarListingCarriesEveryEventMeetingOrNot() throws {
        guard case .commandResult(let result) = try decodeEvent("meeting-command-result-calendar-events.event.json") else { Issue.record("not a result"); return }
        let listing = try #require(result.calendarEvents)
        #expect(listing.state == .listed)
        #expect(listing.events.map(\.ref) == ["google:pricing-1105", "google:dentist", "google:holiday", "google:weekly-release_20261109T050000Z"])
        // An occurrence of a recurring event names its series, and says when the user took the series out of meeting mode.
        #expect(listing.events[3].seriesRef == "google:weekly-release" && listing.events[3].seriesExcluded == true)
        #expect(listing.events[0].seriesRef == nil && listing.events[0].seriesExcluded == nil)
        #expect(listing.events[3].meetingEvent(untitled: "제목 없음").seriesRef == "google:weekly-release")
        let meeting = listing.events[0]
        #expect(meeting.guests.map(\.name) == ["마야"] && meeting.attendees.first?.isSelf == true)
        #expect(meeting.conferenceUrl == "https://meet.google.com/abc-defg-hij" && meeting.location == "3층 회의실" && meeting.organizer == "마야")
        #expect(listing.events[1].status == .tentative && listing.events[1].attendees.isEmpty && listing.events[1].end != nil)
        #expect(listing.events[2].allDay && listing.events[2].title.isEmpty && listing.events[2].end == nil)
        // Made into a planned meeting it keeps the link, and the user stays on the attendees, marked, the way the Host's sync keeps them.
        let planned = meeting.meetingEvent(untitled: "제목 없음")
        #expect(planned.origin == .google && planned.ref == "google:pricing-1105")
        #expect(planned.attendees == [PickyMeetingAttendee(name: "나", email: "me@example.com", isSelf: true), PickyMeetingAttendee(name: "마야", email: "maya@example.com")])
        #expect(listing.events[2].meetingEvent(untitled: "제목 없음").title == "제목 없음")
    }

    @Test func theWorkerRequestsCarryWhatTheWorkerNeeds() throws {
        guard case .captureRequested(let capture) = try decodeEvent("meeting-capture-requested.event.json") else { Issue.record("not a capture request"); return }
        #expect(capture.meetingId == "meeting-recording-1" && capture.generation == 3 && capture.action == .start)
        #expect(capture.folder.hasSuffix("/meetings/meeting-recording-1") && capture.title == "주간 1:1")

        guard case .transcriptionRequested(let transcription) = try decodeEvent("meeting-transcription-requested.event.json") else { Issue.record("not a transcription request"); return }
        #expect(transcription.runId == "run-groq-1" && transcription.generation == 2)
        #expect(transcription.transcriber == PickyMeetingTranscriber.groqTurbo)
        #expect(transcription.audio.map(\.role) == [.system, .mic])
        #expect(transcription.vocabulary == ["11월 가격 정책 회의", "마야", "하르샤"])
        #expect(transcription.speakerCount == 3)

        guard case .recoveryRequested(let recovery) = try decodeEvent("meeting-recovery-requested.event.json") else { Issue.record("not a recovery request"); return }
        #expect(recovery.meetings == [PickyMeetingRecoveryItem(meetingId: "meeting-recording-1", generation: 3, folder: capture.folder)])
    }

    @Test func aTranscriptionCancelledEventNamesTheRunOrEveryRunOfTheMeeting() throws {
        #expect(try decodeEvent("meeting-transcription-cancelled.event.json")
            == .transcriptionCancelled(PickyMeetingTranscriptionCancelRequest(meetingId: "meeting-recording-1", runId: "run-9f2c1a7b3d40")))
        guard case .transcriptionCancelled(let all) = try decodeEvent("meeting-transcription-cancelled-all.event.json") else {
            Issue.record("not a cancel request"); return
        }
        #expect(all.runId == nil)
    }

    @Test func anUnknownErrorCodeStaysARefusalTheAppDoesNotName() {
        let known = PickyMeetingCommandError.refused(code: "meetingRecordingBusy", message: "busy")
        #expect(known.meetingCode == .meetingRecordingBusy && known.isRecordingBusy)
        let unknown = PickyMeetingCommandError.refused(code: "somethingNew", message: "?")
        #expect(unknown.meetingCode == nil && !unknown.isRecordingBusy)
        #expect(PickyMeetingCommandError.disconnected.meetingCode == nil)
    }

    // MARK: - Memos, text imports, and the Apple remainder
    //
    // The Host's schema (agentd/src/host/meeting-protocol.ts) gained these after the fixtures above. Until fixtures for them land in
    // contracts/meetings (expected: add-meeting-memo.command.json, set-meeting-memo.command.json,
    // finish-meeting-transcript-with-apple.command.json), the wire shapes are pinned here against the zod schemas.

    private func wire(_ command: PickyCommandEnvelope) throws -> NSDictionary {
        try object(JSONEncoder.pickyAgentProtocolEncoder().encode(command))
    }

    @Test func theMemoAndAppleRemainderCommandsCarryTheFieldsTheSchemaNames() throws {
        let add = try wire(.addMeetingMemo("meeting-ready-1", text: "가격표는 내일까지", atMs: 252_000, id: "meeting-cmd-memo-001"))
        #expect(add["type"] as? String == "addMeetingMemo" && add["meetingId"] as? String == "meeting-ready-1")
        #expect(add["text"] as? String == "가격표는 내일까지" && add["atMs"] as? Int == 252_000)

        // After the meeting a memo has no position: the field is left out, not sent as null.
        let later = try wire(.addMeetingMemo("meeting-ready-1", text: "나중에 쓴 메모", id: "meeting-cmd-memo-002"))
        #expect(later["atMs"] == nil)

        // Saving without a starting point (nothing to merge with) leaves `base` out, not null.
        let set = try wire(.setMeetingMemo("meeting-ready-1", text: "", base: nil, id: "meeting-cmd-memo-003"))
        #expect(set["type"] as? String == "setMeetingMemo" && set["text"] as? String == "" && set["base"] == nil)

        let finish = try wire(.finishMeetingTranscriptWithApple("meeting-ready-1", id: "meeting-cmd-finish-001"))
        #expect(finish["type"] as? String == "finishMeetingTranscriptWithApple" && finish["meetingId"] as? String == "meeting-ready-1")
        #expect(finish["transcriber"] == nil && finish["runId"] == nil)
    }

    /// The command-result fixture with the fields a text import and memos add, edited as JSON so the rest stays the fixture's.
    private func resultEvent(editingMeeting edit: (NSMutableDictionary) -> Void) throws -> PickyMeetingEvent {
        let root = try #require(try JSONSerialization.jsonObject(with: fixtureData("meeting-command-result.event.json"), options: [.mutableContainers]) as? NSMutableDictionary)
        edit(try #require(root["meeting"] as? NSMutableDictionary))
        let data = try JSONSerialization.data(withJSONObject: root)
        let envelope = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: data)
        guard case .meeting(let event) = envelope.event else { throw Failure.notAMeetingEvent("edited result") }
        return event
    }

    @Test func aMeetingImportedAsTextCarriesTheFileTranscriberAndTheTextOnlyFlag() throws {
        let event = try resultEvent { meeting in
            meeting["transcriber"] = "file"
            meeting["textOnly"] = true
            meeting["audio"] = [] as NSArray
            let runs = (meeting["runs"] as? NSArray ?? []).map { ($0 as! NSDictionary).mutableCopy() as! NSMutableDictionary }
            runs.forEach { $0["transcriber"] = "file" }
            meeting["runs"] = runs as NSArray
        }
        guard case .commandResult(let result) = event, let detail = result.meeting else { Issue.record("not a result"); return }
        #expect(detail.summary.transcriber == PickyMeetingTranscriber.file)
        #expect(detail.summary.textOnly == true && detail.summary.isTextOnly)
        #expect(detail.runs.allSatisfy { $0.transcriber == PickyMeetingTranscriber.file })
        #expect(detail.audio.isEmpty)
    }

    @Test func aMeetingWithoutTheTextOnlyFlagHasAudioToPlay() throws {
        guard case .commandResult(let result) = try decodeEvent("meeting-command-result.event.json"), let detail = result.meeting else { Issue.record("not a result"); return }
        #expect(detail.summary.textOnly == nil && !detail.summary.isTextOnly)
    }

    @Test func theMemoDecodesAsOneDocumentAndAMissingOneIsNil() throws {
        guard case .commandResult(let result) = try decodeEvent("meeting-command-result.event.json"), let detail = result.meeting else { Issue.record("not a result"); return }
        #expect(detail.memo == "- 02:05 마야 님이 예산 결정권자예요\n- [x] 가격표 확정")

        let none = try resultEvent { meeting in meeting.removeObject(forKey: "memo") }
        guard case .commandResult(let plain) = none else { Issue.record("not a result"); return }
        #expect(plain.meeting?.memo == nil)
    }

    @Test func aRefusedMemoSaveIsReadAsChangedElsewhere() {
        let error = PickyMeetingCommandError.refused(code: "meetingMemoChanged", message: "changed")
        #expect(error.meetingCode == .meetingMemoChanged)
    }

    @Test func aTranscriptionRequestCanAskForTheAppleRemainder() throws {
        guard case .transcriptionRequested(let plain) = try decodeEvent("meeting-transcription-requested.event.json") else { Issue.record("not a transcription request"); return }
        #expect(plain.remainder == nil)

        let root = try #require(try JSONSerialization.jsonObject(with: fixtureData("meeting-transcription-requested.event.json"), options: [.mutableContainers]) as? NSMutableDictionary)
        root["remainder"] = "apple"
        let envelope = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: JSONSerialization.data(withJSONObject: root))
        guard case .meeting(.transcriptionRequested(let rest)) = envelope.event else { Issue.record("not a transcription request"); return }
        #expect(rest.remainder == .apple && rest.runId == plain.runId && rest.transcriber == PickyMeetingTranscriber.groqTurbo)
    }
}
