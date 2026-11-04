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
    "add-meeting-action.command.json",
    "fail-meeting-transcript.command.json",
    "hand-off-meeting-actions.command.json",
    "import-meeting.command.json",
    "link-meeting-event.command.json",
    "list-meetings.command.json",
    "report-meeting-capture.command.json",
    "retranscribe-meeting.command.json",
    "search-meetings.command.json",
    "set-meeting-action-done.command.json",
    "set-meeting-settings.command.json",
    "start-meeting-recording.command.json",
    "submit-meeting-transcript.command.json",
]
private let eventFixtures = [
    "meeting-capture-requested.event.json",
    "meeting-command-result-lists.event.json",
    "meeting-command-result.event.json",
    "meeting-recovery-requested.event.json",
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
        #expect(names == (commandFixtures + eventFixtures).sorted())
    }

    // MARK: - Commands

    @Test func commandsTheAppBuildsMatchTheirFixtures() throws {
        let event = PickyMeetingCalendarEvent(
            title: "11월 가격 정책 회의",
            start: try date("2026-11-04T02:00:00.000Z"),
            end: try date("2026-11-04T02:45:00.000Z"),
            attendees: [PickyMeetingAttendee(name: "마야", email: "maya@example.com"), PickyMeetingAttendee(name: "하르샤")],
            origin: .manual
        )
        let segments = [
            PickyMeetingSegment(startMs: 238_000, endMs: 251_000, speaker: .them, text: "가격표는 언제쯤 받아 볼 수 있을까요?"),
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
            "retranscribe-meeting.command.json": .retranscribeMeeting("meeting-ready-1", transcriber: PickyMeetingTranscriber.groqTurbo, id: "meeting-cmd-retranscribe-001"),
            "add-meeting-action.command.json": .addMeetingAction("meeting-ready-1", title: "견적서 다시 보내기", kind: .draft, evidenceMs: 252_000, id: "meeting-cmd-add-action-001"),
            "set-meeting-action-done.command.json": .setMeetingActionDone("meeting-ready-1", number: 3, done: true, id: "meeting-cmd-done-001"),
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
            "fail-meeting-transcript.command.json": .failMeetingTranscript(
                "meeting-ready-1", generation: 2, runId: "run-groq-2", error: "groq budget used up", retryAt: try date("2026-11-05T05:00:00.000Z"), id: "meeting-cmd-fail-001"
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
        #expect(snapshot.settings == PickyMeetingSettings(transcriber: PickyMeetingTranscriber.groqTurbo))
        #expect(snapshot.meetings.map(\.id) == ["meeting-recording-1", "meeting-ready-1", "meeting-imported-1", "meeting-planned-1", "meeting-failed-1"])
        #expect(snapshot.meetings.map(\.status) == [.recording, .ready, .waitingApp, .planned, .failed])

        let ready = snapshot.meetings[1]
        #expect(ready.source == .recorded)
        #expect(ready.durationMs == 2_528_000)
        #expect(ready.actionCounts == PickyMeetingActionCounts(total: 4, open: 1, handing: 0, running: 1, done: 2))
        #expect(ready.visibleRunId == "run-groq-1" && ready.notesItemId == "inbox-notes-1")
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

        let failed = snapshot.meetings[4]
        #expect(failed.failure == "summary timed out" && failed.interrupted)
    }

    @Test func aCommandResultCarriesTheFullMeeting() throws {
        guard case .commandResult(let result) = try decodeEvent("meeting-command-result.event.json") else { Issue.record("not a result"); return }
        #expect(result.commandId == "meeting-cmd-get-001")
        #expect(result.meetings == nil && result.hits == nil && result.duplicate == nil)
        let meeting = try #require(result.meeting)
        #expect(meeting.id == "meeting-ready-1" && meeting.summary.status == .ready)
        #expect(meeting.audio.map(\.role) == [.system, .mic])
        #expect(meeting.audio.first?.durationMs == 2_528_000 && meeting.audio.last?.durationMs == nil)
        #expect(meeting.folder.hasSuffix("/meetings/meeting-ready-1"))
        #expect(meeting.notes?.decisions.count == 2 && meeting.notes?.runId == "run-groq-1")
        #expect(meeting.notes?.summary.hasPrefix("연간 요금제") == true)
        #expect(meeting.actions.map(\.status) == [.done, .running, .open, .done])
        #expect(meeting.actions.map(\.kind) == [.draft, .pickle, .pickle, .mine])
        #expect(meeting.actions[1].pickleSessionId == "session-refund-1")
        #expect(meeting.actions[2].reason == "피클을 만들지 못했어요" && meeting.actions[2].quote == nil)
        #expect(meeting.actions[0].evidenceMs == 252_000 && meeting.actions[0].quote?.hasPrefix("가격표는") == true)
        #expect(meeting.runs.map(\.transcriber) == [PickyMeetingTranscriber.apple, PickyMeetingTranscriber.groqTurbo])
        #expect(meeting.runs.last?.sentSeconds == 2528.5 && meeting.runs.first?.sentSeconds == nil)
        #expect(meeting.runs.allSatisfy { $0.state == .done })
    }

    @Test func aCommandResultCanCarryEveryKindOfAnswer() throws {
        guard case .commandResult(let result) = try decodeEvent("meeting-command-result-lists.event.json") else { Issue.record("not a result"); return }
        #expect(result.meetings?.map(\.id) == ["meeting-recording-1", "meeting-planned-1"])
        #expect(result.segments?.count == 3)
        #expect(result.segments?[0].speaker == .them && result.segments?[2].speaker == nil && result.segments?[2].suspect == true)
        let hit = try #require(result.hits?.first)
        #expect(hit.meetingId == "meeting-ready-1" && hit.runId == "run-groq-1" && hit.segment.startMs == 238_000)
        #expect(result.actions?.count == 4)
        #expect(result.settings == PickyMeetingSettings(transcriber: PickyMeetingTranscriber.apple))
        #expect(result.pickles == [PickyMeetingHandedOffPickle(numbers: [2, 3], sessionId: "session-group-1")])
        #expect(result.duplicate == true)
        #expect(result.meeting?.id == "meeting-ready-1")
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

        guard case .recoveryRequested(let recovery) = try decodeEvent("meeting-recovery-requested.event.json") else { Issue.record("not a recovery request"); return }
        #expect(recovery.meetings == [PickyMeetingRecoveryItem(meetingId: "meeting-recording-1", generation: 3, folder: capture.folder)])
    }

    @Test func aTranscriptionCancelledEventNamesTheRunOrEveryRunOfTheMeeting() throws {
        func decode(_ extra: String) throws -> PickyMeetingEvent {
            let json = """
            {"id":"e1","protocolVersion":"2026-08-25","timestamp":"2026-11-05T01:30:00.000Z","type":"meetingTranscriptionCancelled","meetingId":"m1"\(extra)}
            """
            let envelope = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: Data(json.utf8))
            guard case .meeting(let event) = envelope.event else { throw Failure.notAMeetingEvent("cancelled") }
            return event
        }
        #expect(try decode(#","runId":"run-1""#) == .transcriptionCancelled(PickyMeetingTranscriptionCancelRequest(meetingId: "m1", runId: "run-1")))
        #expect(try decode("") == .transcriptionCancelled(PickyMeetingTranscriptionCancelRequest(meetingId: "m1")))
    }

    @Test func anUnknownErrorCodeStaysARefusalTheAppDoesNotName() {
        let known = PickyMeetingCommandError.refused(code: "meetingRecordingBusy", message: "busy")
        #expect(known.meetingCode == .meetingRecordingBusy && known.isRecordingBusy)
        let unknown = PickyMeetingCommandError.refused(code: "somethingNew", message: "?")
        #expect(unknown.meetingCode == nil && !unknown.isRecordingBusy)
        #expect(PickyMeetingCommandError.disconnected.meetingCode == nil)
    }
}
