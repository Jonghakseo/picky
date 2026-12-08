//
//  PickyMeetingStoreVirtualTests.swift
//  PickyTests
//
//  The store's side of virtual meetings: the personas the Host keeps, the starting personas offered once per connection, the start
//  and the persona commands with their answers and refusals, the reply sentences handed to the worker, and the worker's conversation
//  reports sent in the order they were made (docs/virtual-meeting-implementation.md 3, `TranscriptInOrder`). The Host is played by
//  the test.
//

import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyMeetingStoreVirtualTests {
    private final class Sent {
        var commands: [PickyCommandEnvelope] = []
        func types() -> [PickyCommandType] { commands.map(\.type) }
    }

    private static let seeds = [
        PickyMeetingPersonaInput(name: "면접관", description: "자료를 바탕으로 묻고 꼬리 질문을 해요."),
        PickyMeetingPersonaInput(name: "투자자", description: "숫자와 위험을 캐물어요.", opens: .me),
    ]

    private func makeStore(seeds: [PickyMeetingPersonaInput] = []) -> (PickyMeetingStore, Sent) {
        let sent = Sent()
        let store = PickyMeetingStore(environment: .init(
            send: { sent.commands.append($0) }, log: { _ in }, commandTimeout: .seconds(30), personaSeeds: { seeds }))
        return (store, sent)
    }

    private func persona(_ id: String, _ name: String) -> PickyMeetingPersona {
        PickyMeetingPersona(id: id, name: name, description: "\(name)의 설명", createdAt: Date(timeIntervalSince1970: 0))
    }

    private func snapshot(_ revision: Int, meetings: [PickyMeetingSummary] = [], personas: [PickyMeetingPersona] = []) -> PickyMeetingsSnapshot {
        PickyMeetingsSnapshot(revision: revision, meetings: meetings, settings: PickyMeetingSettings(transcriber: PickyMeetingTranscriber.apple), personas: personas)
    }

    private func virtualMeeting(_ id: String, _ status: PickyMeetingStatus = .recording) -> PickyMeetingSummary {
        PickyMeetingSummary(
            id: id, title: "가격 인상 가설 검증", source: .virtual, status: status, virtual: PickyMeetingVirtual(personaName: "면접관", mode: .pushToTalk),
            createdAt: Date(timeIntervalSince1970: 0))
    }

    private func nextCommand(_ store: PickyMeetingStore, _ sent: Sent, after count: Int) async throws -> PickyCommandEnvelope {
        for _ in 0..<200 {
            await store.settleForTesting()
            if sent.commands.count > count { return sent.commands[count] }
            await Task.yield()
        }
        throw Failure.nothingSent
    }

    private enum Failure: Error { case nothingSent }

    // MARK: - Personas

    @Test func personasFollowTheSnapshotAndEveryPersonaCommandsAnswer() async throws {
        let (store, sent) = makeStore()
        store.apply(snapshot(1, personas: [persona("p1", "면접관")]))
        #expect(store.personas.map(\.name) == ["면접관"])

        let saving = Task { try await store.savePersona(PickyMeetingPersonaInput(name: "깐깐한 CFO", description: "숫자만 본다.")) }
        let save = try await nextCommand(store, sent, after: 0)
        #expect(save.type == .saveMeetingPersona && save.personaId == nil && save.persona?.name == "깐깐한 CFO")
        store.apply(.commandResult(PickyMeetingCommandResult(commandId: save.id, personas: [persona("p1", "면접관"), persona("p2", "깐깐한 CFO")])))
        #expect(try await saving.value.map(\.id) == ["p1", "p2"])
        // The answer is the list until the next snapshot says otherwise.
        #expect(store.personas.map(\.id) == ["p1", "p2"])

        let deleting = Task { try await store.deletePersona("p1") }
        let delete = try await nextCommand(store, sent, after: 1)
        #expect(delete.type == .deleteMeetingPersona && delete.personaId == "p1")
        store.apply(.commandResult(PickyMeetingCommandResult(commandId: delete.id, personas: [persona("p2", "깐깐한 CFO")])))
        _ = try await deleting.value
        #expect(store.personas.map(\.id) == ["p2"])
        #expect(store.persona(id: "p1") == nil && store.persona(id: "p2")?.name == "깐깐한 CFO")

        store.connectionLost()
        #expect(store.personas.isEmpty)
    }

    @Test func aPersonaTheHostDoesNotKnowIsARefusalTheCallerSees() async throws {
        let (store, sent) = makeStore()
        store.apply(snapshot(1))
        let deleting = Task { try await store.deletePersona("gone") }
        let delete = try await nextCommand(store, sent, after: 0)
        #expect(store.handleError(commandID: delete.id, code: "meetingPersonaNotFound", message: "no such persona"))
        await #expect(throws: PickyMeetingCommandError.refused(code: "meetingPersonaNotFound", message: "no such persona")) { try await deleting.value }
    }

    /// The Host takes the starting personas once ever; the app offers them on the first snapshot of each connection and never twice
    /// on one, so a Host that lost them (a new install) gets them, and nothing is sent again on every change.
    @Test func theStartingPersonasAreOfferedOncePerConnection() async throws {
        let (store, sent) = makeStore(seeds: Self.seeds)
        store.apply(snapshot(1))
        let seed = try await nextCommand(store, sent, after: 0)
        #expect(seed.type == .seedMeetingPersonas && seed.personas == Self.seeds)
        store.apply(.commandResult(PickyMeetingCommandResult(commandId: seed.id, personas: [persona("p1", "면접관"), persona("p2", "투자자")])))

        store.apply(snapshot(2, personas: [persona("p1", "면접관")]))
        store.apply(snapshot(3))
        await store.settleForTesting()
        #expect(sent.types() == [.seedMeetingPersonas])

        store.connectionLost()
        store.connectionStarted()
        store.apply(snapshot(1))
        #expect(try await nextCommand(store, sent, after: 1).type == .seedMeetingPersonas)
    }

    @Test func noStartingPersonasMeansNothingIsOffered() async {
        let (store, sent) = makeStore(seeds: [])
        store.apply(snapshot(1))
        await store.settleForTesting()
        #expect(sent.commands.isEmpty)
    }

    /// The app offers its six starting personas as words in each language, never its string keys
    /// (docs/virtual-meeting-plan.md 3.5: the thinking partner and the investor hear the user first).
    @Test func theAppsStartingPersonasAreSixWordedPersonasInEachLanguage() {
        for language in [PickyLanguage.korean, .english] {
            let seeds = LocaleManager.shared.withTemporaryChoiceForTesting(language) {
                PickyMeetingPersonaSeeds.current()
            }
            #expect(seeds.count == 6, "\(language): a missing string must not drop every starting persona")
            #expect(seeds.map(\.opens) == [.me, .persona, .persona, .persona, .me, .persona])
            #expect(seeds.map { !$0.feedback.isEmpty } == [false, true, false, true, false, false])
            for seed in seeds {
                #expect(seed.name?.hasPrefix("hub.meetings.") == false)
                #expect(!seed.description.hasPrefix("hub.meetings.") && !seed.feedback.hasPrefix("hub.meetings."))
            }
        }
    }

    // MARK: - Starting and continuing

    @Test func startingAVirtualMeetingSendsTheSheetsChoicesAndAnswersTheMeeting() async throws {
        let (store, sent) = makeStore()
        store.apply(snapshot(1))
        let starting = Task {
            try await store.startVirtual(title: "모의면접", personaID: "p1", context: "채용 공고 링크", mode: .handsFree)
        }
        let start = try await nextCommand(store, sent, after: 0)
        #expect(start.type == .startVirtualMeeting)
        #expect(start.title == "모의면접" && start.personaId == "p1" && start.contextText == "채용 공고 링크" && start.mode == .handsFree)
        store.apply(.commandResult(PickyMeetingCommandResult(commandId: start.id, meeting: PickyMeetingDetail(summary: virtualMeeting("v1")))))
        #expect(try await starting.value.id == "v1")
    }

    @Test func anotherRecordingRefusesTheStartAndTheCallerSeesWhy() async throws {
        let (store, sent) = makeStore()
        store.apply(snapshot(1))
        let starting = Task { try await store.startVirtual(title: "모의면접", mode: .pushToTalk) }
        let start = try await nextCommand(store, sent, after: 0)
        #expect(store.handleError(commandID: start.id, code: "meetingRecordingBusy", message: "busy"))
        do {
            _ = try await starting.value
            Issue.record("the start went through")
        } catch let error as PickyMeetingCommandError {
            #expect(error.isRecordingBusy)
        }
    }

    @Test func continuingAFinishedMeetingNamesItAndTheWayOfTalking() async throws {
        let (store, sent) = makeStore()
        store.apply(snapshot(1, meetings: [virtualMeeting("v1", .ready)]))
        let continuing = Task { try await store.continueVirtual("v1", mode: .handsFree) }
        let command = try await nextCommand(store, sent, after: 0)
        #expect(command.type == .continueVirtualMeeting && command.meetingId == "v1" && command.mode == .handsFree)
        store.apply(.commandResult(PickyMeetingCommandResult(commandId: command.id, meeting: PickyMeetingDetail(summary: virtualMeeting("v1")))))
        #expect(try await continuing.value.summary.status == .recording)
    }

    // MARK: - The worker

    @MainActor
    private final class Worker: PickyMeetingWorkerHandling {
        var received: [String] = []
        func meetingCaptureRequested(_ request: PickyMeetingCaptureRequest) {
            received.append("capture:\(request.action.rawValue):\(request.conversation.map { "turn \($0.turn) pending \($0.replyPending)" } ?? "recording")")
        }
        func meetingTranscriptionRequested(_ request: PickyMeetingTranscriptionRequest) {}
        func meetingTranscriptionCancelled(_ request: PickyMeetingTranscriptionCancelRequest) {}
        func meetingRecoveryRequested(_ request: PickyMeetingRecoveryRequest) {}
        func meetingReplyChunk(_ chunk: PickyMeetingReplyChunk) { received.append("reply:\(chunk.turn):\(chunk.index):\(chunk.kind.rawValue)") }
    }

    /// The opening reply can start arriving before the coordinator set its handler: the sentences wait behind the start, in order.
    @Test func replySentencesReachTheWorkerAfterTheStartThatAskedForThem() {
        let (store, _) = makeStore()
        let conversation = PickyMeetingConversationRequest(mode: .pushToTalk, personaName: "면접관", turn: 0, replyPending: true)
        store.apply(.captureRequested(PickyMeetingCaptureRequest(meetingId: "v1", generation: 1, action: .start, folder: "/m/v1", title: "모의면접", conversation: conversation)))
        store.apply(.replyChunk(PickyMeetingReplyChunk(meetingId: "v1", generation: 1, turn: 0, index: 0, kind: .text, text: "자기소개부터 해 주세요.")))
        let worker = Worker()
        store.worker = worker
        store.apply(.replyChunk(PickyMeetingReplyChunk(meetingId: "v1", generation: 1, turn: 0, index: 1, kind: .done)))
        #expect(worker.received == ["capture:start:turn 0 pending true", "reply:0:0:text", "reply:0:1:done"])
    }

    /// TranscriptInOrder: the Host writes the transcript in the order the reports arrive, so a cut sentence, the cancel of its reply,
    /// and the user's new words leave the app in the order the conversation made them.
    @Test func conversationReportsLeaveInTheOrderTheyWereMade() async throws {
        let sent = Sent()
        // The first report is slow to leave; the ones made after it still wait behind it.
        let store = PickyMeetingStore(environment: .init(
            send: { command in
                if sent.commands.isEmpty { try await Task.sleep(for: .milliseconds(50)) }
                sent.commands.append(command)
            },
            log: { _ in }))
        let spoken = Task { try await store.reportSpoken("v1", generation: 1, turn: 2, text: "응하지 않은 고객은", startMs: 16_000, endMs: 17_200, interrupted: true) }
        let cancel = Task { try await store.cancelReply("v1", generation: 1, turn: 2) }
        let utterance = Task { try await store.submitUtterance("v1", generation: 1, turn: 3, text: "그 부분은 해지 설문을 봐야 해요.", startMs: 17_300, endMs: 20_000) }
        try await spoken.value
        try await cancel.value
        try await utterance.value
        #expect(sent.types() == [.reportMeetingSpoken, .cancelMeetingReply, .submitMeetingUtterance])
        #expect(sent.commands.map(\.turn) == [2, 2, 3])
        #expect(sent.commands[0].interrupted == true && sent.commands[2].typed == nil)
    }

    @Test func aLongSilencePausesWithItsReason() async throws {
        let (store, sent) = makeStore()
        store.apply(snapshot(1, meetings: [virtualMeeting("v1")]))
        let pausing = Task { try await store.pauseRecording("v1", reason: .silence) }
        let command = try await nextCommand(store, sent, after: 0)
        #expect(command.type == .pauseMeetingRecording && command.reason == "silence")
        store.apply(.commandResult(PickyMeetingCommandResult(commandId: command.id, meeting: PickyMeetingDetail(summary: virtualMeeting("v1", .paused)))))
        #expect(try await pausing.value.summary.status == .paused)
    }
}
