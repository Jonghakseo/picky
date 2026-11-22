//
//  PickyMeetingProtocolVirtualTests.swift
//  PickyTests
//
//  The virtual meeting messages of agentd/src/domain/meeting.ts ("Virtual meetings") and agentd/src/host/meeting-protocol.ts, from
//  the app's side: the bytes the app sends, and the events and records the Host sends with every field and without the optional ones.
//  The JSON here has the shape of the zod schemas; when contracts/meetings/ gains its virtual meeting fixtures, they replace it.
//

import Foundation
import Testing
@testable import Picky

struct PickyMeetingProtocolVirtualTests {
    private func object(_ data: Data) throws -> NSDictionary {
        try #require(try JSONSerialization.jsonObject(with: data) as? NSDictionary)
    }

    private func object(_ json: String) throws -> NSDictionary { try object(Data(json.utf8)) }

    private func encoded(_ command: PickyCommandEnvelope) throws -> NSDictionary {
        try object(JSONEncoder.pickyAgentProtocolEncoder().encode(command))
    }

    private func decodeEvent(_ json: String) throws -> PickyMeetingEvent {
        let envelope = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: Data(json.utf8))
        guard case .meeting(let event) = envelope.event else { throw Failure.notAMeetingEvent }
        return event
    }

    private enum Failure: Error { case notAMeetingEvent }

    private func date(_ iso: String) throws -> Date {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return try #require(formatter.date(from: iso))
    }

    // MARK: - Commands

    @Test func startVirtualMeetingSendsItsContextAsTextUnderTheEnvelopesContextKey() throws {
        let command = PickyCommandEnvelope.startVirtualMeeting(
            title: "가격 인상 가설 검증", persona: PickyMeetingPersonaInput(name: "깐깐한 CFO", description: "숫자와 현금흐름만 본다."), savePersona: true,
            context: "지난 분기 인터뷰 10건\nhttps://www.notion.so/team/pricing", materials: ["https://example.com/deck"], mode: .handsFree,
            id: "meeting-cmd-virtual-start-001")
        #expect(try encoded(command) == object("""
        {"id":"meeting-cmd-virtual-start-001","protocolVersion":"\(pickyAgentProtocolVersion)","type":"startVirtualMeeting",
         "title":"가격 인상 가설 검증","persona":{"name":"깐깐한 CFO","description":"숫자와 현금흐름만 본다.","opens":"persona","feedback":""},
         "savePersona":true,"context":"지난 분기 인터뷰 10건\\nhttps://www.notion.so/team/pricing","materials":["https://example.com/deck"],"mode":"handsFree"}
        """))
    }

    @Test func startVirtualMeetingWithASavedPersonaOrNoneSendsOnlyWhatIsSet() throws {
        let saved = PickyCommandEnvelope.startVirtualMeeting(title: "모의면접", personaId: "persona-interviewer", mode: .pushToTalk, id: "meeting-cmd-virtual-start-002")
        #expect(try encoded(saved) == object("""
        {"id":"meeting-cmd-virtual-start-002","protocolVersion":"\(pickyAgentProtocolVersion)","type":"startVirtualMeeting",
         "title":"모의면접","personaId":"persona-interviewer","mode":"pushToTalk"}
        """))
        let picky = PickyCommandEnvelope.startVirtualMeeting(title: "생각 정리", mode: .pushToTalk, id: "meeting-cmd-virtual-start-003")
        #expect(try encoded(picky) == object("""
        {"id":"meeting-cmd-virtual-start-003","protocolVersion":"\(pickyAgentProtocolVersion)","type":"startVirtualMeeting","title":"생각 정리","mode":"pushToTalk"}
        """))
    }

    /// The text `context` of a virtual meeting shares the envelope's key with the context packet every other command carries; a
    /// command without either leaves the key out, and a packet still encodes as the object it was.
    @Test func theEnvelopesContextKeyStillCarriesAPacketAndIsLeftOutWhenEmpty() throws {
        let plain = PickyCommandEnvelope.getMeeting("meeting-1", id: "meeting-cmd-get-001")
        #expect(try encoded(plain)["context"] == nil)

        let packet = PickyContextPacket(
            id: "ctx-1", source: "text", capturedAt: try date("2026-11-22T01:00:00.000Z"), transcript: "안녕", selectedText: nil, cwd: nil,
            activeApp: nil, activeWindow: nil, browser: nil, screenshots: [], warnings: [])
        let submit = PickyCommandEnvelope(id: "cmd-1", type: .followUp, context: packet, sessionId: "s-1", text: "안녕")
        let context = try #require(try encoded(submit)["context"] as? NSDictionary)
        #expect(context["id"] as? String == "ctx-1")
        #expect(context["transcript"] as? String == "안녕")

        // Both forms come back as they were sent.
        let decoder = JSONDecoder.pickyAgentProtocolDecoder()
        let encoder = JSONEncoder.pickyAgentProtocolEncoder()
        #expect(try decoder.decode(PickyCommandEnvelope.self, from: encoder.encode(submit)) == submit)
        let start = PickyCommandEnvelope.startVirtualMeeting(title: "주제", context: "맥락", mode: .pushToTalk)
        let decodedStart = try decoder.decode(PickyCommandEnvelope.self, from: encoder.encode(start))
        #expect(decodedStart.$context == "맥락")
        #expect(decodedStart.context == nil)
        #expect(try decoder.decode(PickyCommandEnvelope.self, from: encoder.encode(plain)) == plain)
    }

    @Test func continueAndPersonaCommandsMatchTheHostsShapes() throws {
        let persona = PickyMeetingPersonaInput(name: "면접관", description: "자료를 바탕으로 묻고 꼬리 질문을 해요.", opens: .persona, feedback: "답변마다 평가한다.")
        let commands: [(PickyCommandEnvelope, String)] = [
            (.continueVirtualMeeting("meeting-v1", id: "c-1"), #"{"id":"c-1","type":"continueVirtualMeeting","meetingId":"meeting-v1"}"#),
            (.continueVirtualMeeting("meeting-v1", mode: .handsFree, id: "c-2"), #"{"id":"c-2","type":"continueVirtualMeeting","meetingId":"meeting-v1","mode":"handsFree"}"#),
            (.listMeetingPersonas(id: "c-3"), #"{"id":"c-3","type":"listMeetingPersonas"}"#),
            (.saveMeetingPersona(persona, id: "c-4"), #"{"id":"c-4","type":"saveMeetingPersona","persona":{"name":"면접관","description":"자료를 바탕으로 묻고 꼬리 질문을 해요.","opens":"persona","feedback":"답변마다 평가한다."}}"#),
            (.saveMeetingPersona(persona, personaId: "persona-1", id: "c-5"), #"{"id":"c-5","type":"saveMeetingPersona","personaId":"persona-1","persona":{"name":"면접관","description":"자료를 바탕으로 묻고 꼬리 질문을 해요.","opens":"persona","feedback":"답변마다 평가한다."}}"#),
            (.deleteMeetingPersona("persona-1", id: "c-6"), #"{"id":"c-6","type":"deleteMeetingPersona","personaId":"persona-1"}"#),
            (.seedMeetingPersonas([persona], id: "c-7"), #"{"id":"c-7","type":"seedMeetingPersonas","personas":[{"name":"면접관","description":"자료를 바탕으로 묻고 꼬리 질문을 해요.","opens":"persona","feedback":"답변마다 평가한다."}]}"#),
            (.pauseMeetingRecording("meeting-v1", reason: .silence, id: "c-8"), #"{"id":"c-8","type":"pauseMeetingRecording","meetingId":"meeting-v1","reason":"silence"}"#),
            (.pauseMeetingRecording("meeting-v1", id: "c-9"), #"{"id":"c-9","type":"pauseMeetingRecording","meetingId":"meeting-v1"}"#),
        ]
        for (command, json) in commands {
            let expected = try object(json).mutableCopy() as! NSMutableDictionary
            expected["protocolVersion"] = pickyAgentProtocolVersion
            #expect(try encoded(command) == expected, "\(command.type) differs")
        }
    }

    @Test func theWorkersConversationReportsCarryTheTurnAndTimes() throws {
        let commands: [(PickyCommandEnvelope, String)] = [
            (.submitMeetingUtterance("meeting-v1", generation: 2, turn: 3, text: "지난 분기 인터뷰에서요.", startMs: 11_000, endMs: 15_500, id: "w-1"),
             #"{"id":"w-1","type":"submitMeetingUtterance","meetingId":"meeting-v1","generation":2,"turn":3,"text":"지난 분기 인터뷰에서요.","startMs":11000,"endMs":15500}"#),
            (.submitMeetingUtterance("meeting-v1", generation: 2, turn: 4, text: "글로 보낸 말", startMs: 20_000, endMs: 20_000, typed: true, id: "w-2"),
             #"{"id":"w-2","type":"submitMeetingUtterance","meetingId":"meeting-v1","generation":2,"turn":4,"text":"글로 보낸 말","startMs":20000,"endMs":20000,"typed":true}"#),
            (.reportMeetingSpoken("meeting-v1", generation: 2, turn: 0, text: "근거가 뭔가요?", startMs: 2_000, endMs: 4_100, id: "w-3"),
             #"{"id":"w-3","type":"reportMeetingSpoken","meetingId":"meeting-v1","generation":2,"turn":0,"text":"근거가 뭔가요?","startMs":2000,"endMs":4100}"#),
            (.reportMeetingSpoken("meeting-v1", generation: 2, turn: 3, text: "응하지 않은 고객은", startMs: 16_000, endMs: 17_200, interrupted: true, id: "w-4"),
             #"{"id":"w-4","type":"reportMeetingSpoken","meetingId":"meeting-v1","generation":2,"turn":3,"text":"응하지 않은 고객은","startMs":16000,"endMs":17200,"interrupted":true}"#),
            (.cancelMeetingReply("meeting-v1", generation: 2, turn: 3, id: "w-5"),
             #"{"id":"w-5","type":"cancelMeetingReply","meetingId":"meeting-v1","generation":2,"turn":3}"#),
        ]
        for (command, json) in commands {
            let expected = try object(json).mutableCopy() as! NSMutableDictionary
            expected["protocolVersion"] = pickyAgentProtocolVersion
            #expect(try encoded(command) == expected, "\(command.type) differs")
        }
    }

    // MARK: - Events

    private static let virtualSummaryJSON = """
    "id":"meeting-v1","title":"가격 인상 가설 검증","source":"virtual","status":"ready",
    "startedAt":"2026-11-22T03:31:00.000Z","endedAt":"2026-11-22T03:49:05.000Z","durationMs":1085000,
    "attendees":[],"interrupted":false,"visibleRunId":"run-v1","transcriber":"virtual",
    "actionCounts":{"total":2,"open":2,"handing":0,"running":0,"done":0},"notesUnread":true,"hasNotes":true,"autoRecord":false,
    "virtual":{"personaName":"악마의 대변인","mode":"handsFree"},"liveCandidates":[],"bytes":9856000,
    "createdAt":"2026-11-22T03:31:00.000Z","updatedAt":"2026-11-22T03:50:00.000Z"
    """

    @Test func aSnapshotCarriesVirtualMeetingsAndThePersonas() throws {
        let event = try decodeEvent("""
        {"id":"e-1","protocolVersion":"\(pickyAgentProtocolVersion)","timestamp":"2026-11-22T04:00:00.000Z","type":"meetingsSnapshot","revision":7,
         "meetings":[{\(Self.virtualSummaryJSON)},
           {"id":"meeting-v2","title":"시리즈 A 피치","source":"virtual","status":"paused","attendees":[],"interrupted":false,
            "actionCounts":{"total":0,"open":0,"handing":0,"running":0,"done":0},
            "virtual":{"personaName":"Picky","mode":"handsFree","pausedBySilence":true},"bytes":0,
            "createdAt":"2026-11-22T03:00:00.000Z","updatedAt":"2026-11-22T03:10:00.000Z"}],
         "settings":{"transcriber":"apple"},
         "personas":[{"id":"persona-devil","name":"악마의 대변인","description":"내 주장의 반대편에서 근거를 요구해요.","opens":"persona","feedback":"버틴 논점과 무너진 논점",
                      "createdAt":"2026-11-22T00:00:00.000Z","updatedAt":"2026-11-22T00:00:00.000Z"},
                     {"id":"persona-mine","name":"첫 직장 사수","description":"결론부터 말하라고 한다.","createdAt":"2026-11-22T01:00:00.000Z","updatedAt":"2026-11-22T01:00:00.000Z"}]}
        """)
        guard case .snapshot(let snapshot) = event else { Issue.record("not a snapshot"); return }
        let ready = snapshot.meetings[0]
        #expect(ready.source == .virtual && ready.isVirtual)
        #expect(ready.virtual == PickyMeetingVirtual(personaName: "악마의 대변인", mode: .handsFree))
        #expect(ready.virtualPersonaName == "악마의 대변인")
        #expect(ready.transcriber == PickyMeetingTranscriber.virtual)
        #expect(snapshot.meetings[1].virtual?.isPausedBySilence == true)
        #expect(snapshot.personas.map(\.id) == ["persona-devil", "persona-mine"])
        // The Host's defaults for a persona's optional fields.
        #expect(snapshot.personas[1].opens == .persona && snapshot.personas[1].feedback.isEmpty)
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

    @Test func aVirtualMeetingsDetailCarriesItsPersonaAndTheNotesFeedback() throws {
        let event = try decodeEvent("""
        {"id":"e-3","protocolVersion":"\(pickyAgentProtocolVersion)","timestamp":"2026-11-22T04:00:00.000Z","type":"meetingCommandResult",
         "commandId":"meeting-cmd-get-001",
         "meeting":{\(Self.virtualSummaryJSON),"audio":[],"folder":"/tmp/meeting-v1","actions":[],"runs":[],"materials":[],
           "notes":{"summary":"반대 입장에서 따져 봤어요.","decisions":[],"feedback":"- **버틴 논점**: 연동 기능","runId":"run-v1","createdAt":"2026-11-22T03:50:00.000Z"},
           "persona":{"id":"persona-devil","description":"내 주장의 반대편에서 근거를 요구해요.","opens":"persona","feedback":""}},
         "personas":[]}
        """)
        guard case .commandResult(let result) = event, let meeting = result.meeting else { Issue.record("no meeting"); return }
        #expect(meeting.persona == PickyMeetingVirtualPersona(id: "persona-devil", description: "내 주장의 반대편에서 근거를 요구해요.", opens: .persona))
        #expect(meeting.notes?.shownFeedback == "- **버틴 논점**: 연동 기능")
        #expect(result.personas == [])
    }

    @Test func aCaptureRequestWithAConversationIsAVirtualMeetings() throws {
        let event = try decodeEvent("""
        {"id":"e-4","protocolVersion":"\(pickyAgentProtocolVersion)","timestamp":"2026-11-22T04:00:00.000Z","type":"meetingCaptureRequested",
         "meetingId":"meeting-v1","generation":2,"action":"start","folder":"/tmp/meeting-v1","title":"가격 인상 가설 검증",
         "conversation":{"mode":"pushToTalk","personaName":"악마의 대변인","turn":4,"replyPending":true,"offsetMs":1085000}}
        """)
        guard case .captureRequested(let request) = event else { Issue.record("not a capture request"); return }
        #expect(request.conversation == PickyMeetingConversationRequest(mode: .pushToTalk, personaName: "악마의 대변인", turn: 4, replyPending: true, offsetMs: 1_085_000))
    }

    @Test func replyChunksDecodeEachKindAndAnUnknownKindEndsTheReplyAsAFailure() throws {
        func chunk(_ body: String) throws -> PickyMeetingReplyChunk {
            let event = try decodeEvent("""
            {"id":"e-5","protocolVersion":"\(pickyAgentProtocolVersion)","timestamp":"2026-11-22T04:00:00.000Z","type":"meetingReplyChunk",
             "meetingId":"meeting-v1","generation":2,"turn":3,\(body)}
            """)
            guard case .replyChunk(let chunk) = event else { throw Failure.notAMeetingEvent }
            return chunk
        }
        #expect(try chunk(#""index":0,"kind":"text","text":"근거가 뭔가요?""#) == PickyMeetingReplyChunk(meetingId: "meeting-v1", generation: 2, turn: 3, index: 0, kind: .text, text: "근거가 뭔가요?"))
        #expect(try chunk(#""index":2,"kind":"done""#).kind == .done)
        #expect(try chunk(#""index":1,"kind":"error","text":"model unavailable""#).text == "model unavailable")
        #expect(try chunk(#""index":1,"kind":"thinking""#).kind == .error)
    }

    @Test func aRefusalForAMissingPersonaIsAKnownCode() {
        #expect(PickyMeetingCommandError.refused(code: "meetingPersonaNotFound", message: "").meetingCode == .meetingPersonaNotFound)
    }
}
