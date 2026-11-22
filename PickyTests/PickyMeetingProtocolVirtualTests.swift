//
//  PickyMeetingProtocolVirtualTests.swift
//  PickyTests
//
//  The virtual meeting messages of agentd/src/domain/meeting.ts ("Virtual meetings") and agentd/src/host/meeting-protocol.ts, from
//  the app's side, pinned by the fixtures in contracts/meetings/: the bytes the app sends match them, and the events the Host sends
//  decode with every field. A few cases without a fixture check what an older or newer Host may send.
//

import Foundation
import Testing
@testable import Picky

/// The virtual meeting fixtures; `PickyMeetingProtocolTests.everyFixtureIsExercised` counts them with the others.
let virtualMeetingCommandFixtures = [
    "start-virtual-meeting.command.json",
    "start-virtual-meeting-saved-persona.command.json",
    "start-virtual-meeting-no-persona.command.json",
    "continue-virtual-meeting.command.json",
    "list-meeting-personas.command.json",
    "save-meeting-persona.command.json",
    "delete-meeting-persona.command.json",
    "seed-meeting-personas.command.json",
    "pause-meeting-recording-silence.command.json",
    "submit-meeting-utterance.command.json",
    "submit-meeting-utterance-typed.command.json",
    "report-meeting-spoken.command.json",
    "report-meeting-spoken-interrupted.command.json",
    "cancel-meeting-reply.command.json",
]
let virtualMeetingEventFixtures = [
    "meetings-snapshot-virtual.event.json",
    "meeting-command-result-virtual.event.json",
    "meeting-command-result-personas.event.json",
    "meeting-capture-requested-conversation.event.json",
    "meeting-capture-requested-conversation-pause.event.json",
    "meeting-reply-chunk-text.event.json",
    "meeting-reply-chunk-done.event.json",
    "meeting-reply-chunk-error.event.json",
]

struct PickyMeetingProtocolVirtualTests {
    private func fixtureData(_ name: String) throws -> Data {
        let url = try #require(try fixtureURLs(in: "contracts/meetings").first { $0.lastPathComponent == name }, "Missing fixture \(name)")
        return try Data(contentsOf: url)
    }

    private func object(_ data: Data) throws -> NSDictionary {
        try #require(try JSONSerialization.jsonObject(with: data) as? NSDictionary)
    }

    private func decodeEvent(_ data: Data) throws -> PickyMeetingEvent {
        let envelope = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: data)
        guard case .meeting(let event) = envelope.event else { throw Failure.notAMeetingEvent }
        return event
    }

    private func decodeEvent(fixture name: String) throws -> PickyMeetingEvent { try decodeEvent(fixtureData(name)) }

    private func decodeEvent(_ json: String) throws -> PickyMeetingEvent { try decodeEvent(Data(json.utf8)) }

    private enum Failure: Error { case notAMeetingEvent }

    private func date(_ iso: String) throws -> Date {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return try #require(formatter.date(from: iso))
    }

    // MARK: - Commands

    @Test func commandsTheAppBuildsMatchTheirFixtures() throws {
        var started = PickyCommandEnvelope.startVirtualMeeting(
            title: "시니어 백엔드 면접 연습",
            persona: PickyMeetingPersonaInput(
                name: "까다로운 면접관", description: "시니어 채용 면접관. 답의 근거를 끝까지 파고든다.", opens: .persona, feedback: "답의 구조와 근거를 봐 줘"),
            savePersona: true,
            context: "다음 주 화요일 2차 면접. 지원 회사 채용 공고: https://example.com/jobs/123",
            materials: ["https://example.com/my-resume", "지난 프로젝트: 결제 시스템 재설계, 장애율 40% 감소"],
            mode: .handsFree, id: "meeting-cmd-virtual-start-001")
        // The CLI's command names the main agent that asked; the app's own commands carry no caller.
        started.callerContext = PickyCliCallerContext(bindingId: "binding-main-1", sessionId: "main", piSessionId: "pi-main-1", generation: 3)
        let thinking = PickyMeetingPersonaInput(name: "생각 정리 상대", description: "주제를 듣고 질문으로 생각을 정리하게 돕는다.", opens: .me)
        let seeds = [
            PickyMeetingPersonaInput(
                name: "까다로운 면접관", description: "시니어 채용 면접관. 답의 근거를 끝까지 파고들고, 모호한 답에는 구체적인 예를 다시 묻는다.",
                opens: .persona, feedback: "답의 구조와 근거, 말의 길이를 봐 줘"),
            PickyMeetingPersonaInput(name: "생각 정리 상대", description: "주제를 듣고 질문으로 생각을 정리하게 돕는다. 결론을 대신 내리지 않는다.", opens: .me),
        ]
        let built: [String: PickyCommandEnvelope] = [
            "start-virtual-meeting.command.json": started,
            "start-virtual-meeting-saved-persona.command.json": .startVirtualMeeting(
                title: "3분기 회고 생각 정리", personaId: "p_thinking01", mode: .pushToTalk, id: "meeting-cmd-virtual-start-002"),
            "start-virtual-meeting-no-persona.command.json": .startVirtualMeeting(title: "이직 고민", mode: .pushToTalk, id: "meeting-cmd-virtual-start-003"),
            "continue-virtual-meeting.command.json": .continueVirtualMeeting("m_virtual01", mode: .pushToTalk, id: "meeting-cmd-virtual-continue-001"),
            "list-meeting-personas.command.json": .listMeetingPersonas(id: "meeting-cmd-personas-001"),
            "save-meeting-persona.command.json": .saveMeetingPersona(thinking, personaId: "p_thinking01", id: "meeting-cmd-persona-save-001"),
            "delete-meeting-persona.command.json": .deleteMeetingPersona("p_interview1", id: "meeting-cmd-persona-delete-001"),
            "seed-meeting-personas.command.json": .seedMeetingPersonas(seeds, id: "meeting-cmd-persona-seed-001"),
            "pause-meeting-recording-silence.command.json": .pauseMeetingRecording("m_virtual01", reason: .silence, id: "meeting-cmd-pause-silence-001"),
            "submit-meeting-utterance.command.json": .submitMeetingUtterance(
                "m_virtual01", generation: 1, turn: 3, text: "결제 시스템을 다시 설계할 때 가장 먼저 본 건 장애가 어디서 났는지였어요.",
                startMs: 95_000, endMs: 101_200, id: "meeting-cmd-utterance-001"),
            "submit-meeting-utterance-typed.command.json": .submitMeetingUtterance(
                "m_virtual01", generation: 1, turn: 4, text: "잠깐, 질문을 다시 말해 주시겠어요?", startMs: 130_500, endMs: 130_500, typed: true,
                id: "meeting-cmd-utterance-002"),
            "report-meeting-spoken.command.json": .reportMeetingSpoken(
                "m_virtual01", generation: 1, turn: 3, text: "그 장애 원인은 어떻게 찾으셨어요?", startMs: 103_000, endMs: 105_400, id: "meeting-cmd-spoken-001"),
            "report-meeting-spoken-interrupted.command.json": .reportMeetingSpoken(
                "m_virtual01", generation: 1, turn: 3, text: "그리고 그 수치는 누가", startMs: 105_600, endMs: 106_900, interrupted: true,
                id: "meeting-cmd-spoken-002"),
            "cancel-meeting-reply.command.json": .cancelMeetingReply("m_virtual01", generation: 1, turn: 3, id: "meeting-cmd-cancel-reply-001"),
        ]
        #expect(Set(built.keys) == Set(virtualMeetingCommandFixtures))
        for (name, command) in built {
            let encoded = try JSONEncoder.pickyAgentProtocolEncoder().encode(command)
            #expect(try object(encoded) == object(fixtureData(name)), "\(name) differs from what the app sends")
        }
    }

    /// The persona's id and the meeting's context text have keys of their own: the envelope's `id` stays the command's and its
    /// `context` stays a context packet.
    @Test func thePersonaIdAndTheContextTextDoNotShareTheEnvelopesKeys() throws {
        let save = try object(JSONEncoder.pickyAgentProtocolEncoder().encode(
            PickyCommandEnvelope.saveMeetingPersona(PickyMeetingPersonaInput(name: "면접관", description: "꼬리 질문"), personaId: "p1", id: "cmd-1")))
        #expect(save["id"] as? String == "cmd-1" && save["personaId"] as? String == "p1")
        let start = try object(JSONEncoder.pickyAgentProtocolEncoder().encode(
            PickyCommandEnvelope.startVirtualMeeting(title: "주제", context: "맥락", mode: .pushToTalk, id: "cmd-2")))
        #expect(start["contextText"] as? String == "맥락" && start["context"] == nil)
    }

    // MARK: - Events

    @Test func aSnapshotCarriesVirtualMeetingsAndThePersonas() throws {
        guard case .snapshot(let snapshot) = try decodeEvent(fixture: "meetings-snapshot-virtual.event.json") else { Issue.record("not a snapshot"); return }
        let paused = snapshot.meetings[0]
        #expect(paused.source == .virtual && paused.isVirtual && paused.status == .paused)
        #expect(paused.virtual == PickyMeetingVirtual(personaName: "까다로운 면접관", mode: .handsFree, pausedBySilence: true))
        #expect(paused.virtual?.isPausedBySilence == true)
        #expect(paused.transcriber == PickyMeetingTranscriber.virtual)
        let ready = snapshot.meetings[1]
        #expect(ready.virtualPersonaName == "Picky" && ready.virtual?.mode == .pushToTalk && ready.virtual?.isPausedBySilence == false)
        #expect(snapshot.personas.map(\.id) == ["p_interview1", "p_thinking01"])
        #expect(snapshot.personas[1].opens == .me && snapshot.personas[1].feedback.isEmpty)
        #expect(snapshot.personas[1].updatedAt == (try date("2026-11-22T07:10:00.000Z")))
    }

    @Test func aSnapshotFromAnOlderHostHasNoPersonasAndAMeetingWithoutVirtualFieldsIsNotVirtual() throws {
        let event = try decodeEvent("""
        {"id":"e-2","protocolVersion":"\(pickyAgentProtocolVersion)","timestamp":"2026-11-22T04:00:00.000Z","type":"meetingsSnapshot","revision":1,
         "meetings":[{"id":"meeting-r1","title":"주간 1:1","source":"recorded","status":"ready","interrupted":false,
           "actionCounts":{"total":0,"open":0,"handing":0,"running":0,"done":0},"bytes":0,
           "createdAt":"2026-11-22T03:00:00.000Z","updatedAt":"2026-11-22T03:10:00.000Z"}],
         "settings":{"transcriber":"apple"}}
        """)
        guard case .snapshot(let snapshot) = event else { Issue.record("not a snapshot"); return }
        #expect(snapshot.personas.isEmpty)
        #expect(snapshot.meetings[0].virtual == nil && !snapshot.meetings[0].isVirtual && snapshot.meetings[0].virtualPersonaName == nil)
    }

    @Test func aVirtualMeetingsDetailCarriesItsPersonaTheNotesFeedbackAndThePersonasVoice() throws {
        guard case .commandResult(let result) = try decodeEvent(fixture: "meeting-command-result-virtual.event.json"),
              let meeting = result.meeting else { Issue.record("no meeting"); return }
        #expect(meeting.summary.isVirtual && meeting.summary.virtualPersonaName == "Picky")
        #expect(meeting.persona == PickyMeetingVirtualPersona(description: "", opens: .me))
        #expect(meeting.notes?.shownFeedback == "- 잘한 점: 이유를 구체적인 사건으로 말했어요.\n- 바꿀 점: 결론을 미루는 말이 반복됐어요.")
        #expect(meeting.runs.first?.voiceName(PickyMeetingPersonaLimits.personaVoice)?.name == "Picky")
        #expect(meeting.audio.map(\.role) == [.system, .mic])
    }

    @Test func aPersonaListAnswerCarriesEveryPersona() throws {
        guard case .commandResult(let result) = try decodeEvent(fixture: "meeting-command-result-personas.event.json") else { Issue.record("no result"); return }
        #expect(result.commandId == "meeting-cmd-personas-001")
        #expect(result.personas?.map(\.name) == ["까다로운 면접관", "생각 정리 상대"])
        #expect(result.personas?.first?.feedback == "답의 구조와 근거, 말의 길이를 봐 줘")
    }

    @Test func aCaptureRequestWithAConversationIsAVirtualMeetings() throws {
        guard case .captureRequested(let start) = try decodeEvent(fixture: "meeting-capture-requested-conversation.event.json") else {
            Issue.record("not a capture request"); return
        }
        #expect(start.action == .start && start.generation == 2)
        #expect(start.conversation == PickyMeetingConversationRequest(mode: .handsFree, personaName: "까다로운 면접관", turn: 4, replyPending: true, offsetMs: 612_000))
        guard case .captureRequested(let pause) = try decodeEvent(fixture: "meeting-capture-requested-conversation-pause.event.json") else {
            Issue.record("not a capture request"); return
        }
        #expect(pause.action == .pause && pause.conversation?.turn == 5 && pause.conversation?.replyPending == false)
    }

    @Test func replyChunksDecodeEachKind() throws {
        func chunk(_ name: String) throws -> PickyMeetingReplyChunk? {
            guard case .replyChunk(let chunk) = try decodeEvent(fixture: name) else { return nil }
            return chunk
        }
        #expect(try chunk("meeting-reply-chunk-text.event.json")
            == PickyMeetingReplyChunk(meetingId: "m_virtual01", generation: 1, turn: 3, index: 0, kind: .text, text: "그 장애 원인은 어떻게 찾으셨어요?"))
        #expect(try chunk("meeting-reply-chunk-done.event.json") == PickyMeetingReplyChunk(meetingId: "m_virtual01", generation: 1, turn: 3, index: 2, kind: .done))
        #expect(try chunk("meeting-reply-chunk-error.event.json")
            == PickyMeetingReplyChunk(meetingId: "m_virtual01", generation: 1, turn: 4, index: 0, kind: .error, text: "The conversation model is not connected."))
    }

    @Test func anUnknownReplyKindEndsTheReplyAsAFailure() throws {
        let event = try decodeEvent("""
        {"id":"e-5","protocolVersion":"\(pickyAgentProtocolVersion)","timestamp":"2026-11-22T04:00:00.000Z","type":"meetingReplyChunk",
         "meetingId":"meeting-v1","generation":2,"turn":3,"index":1,"kind":"thinking"}
        """)
        guard case .replyChunk(let chunk) = event else { Issue.record("not a reply chunk"); return }
        #expect(chunk.kind == .error)
    }

    @Test func aRefusalForAMissingPersonaIsAKnownCode() {
        #expect(PickyMeetingCommandError.refused(code: "meetingPersonaNotFound", message: "").meetingCode == .meetingPersonaNotFound)
    }
}
