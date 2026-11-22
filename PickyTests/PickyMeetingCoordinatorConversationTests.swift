//
//  PickyMeetingCoordinatorConversationTests.swift
//  PickyTests
//
//  A virtual meeting through the coordinator: the Host's capture requests with `conversation` and its reply sentences go to the
//  conversation engine, and what the engine hears and plays comes back to the Host as commands, in the order the TLA+ model checks
//  (tools/virtual-meeting/tla/VirtualTalk.tla). The engine is the real one; only its audio, voice, and listener are fakes, because
//  the real ones need a microphone and speakers.
//

import Foundation
import Testing
@testable import Picky

@MainActor
private final class Recording: PickyConversationRecording {
    var onUnexpectedStop: ((String) -> Void)?
    var positionMs = 0
    /// Starting the audio again after a pause fails (the device went away while paused).
    var resumeError: Error?
    private(set) var stops = 0

    func start(folder: URL, offsetMs: Int) async throws { positionMs = offsetMs }
    func pause() async {}
    func resume() async throws { if let resumeError { throw resumeError } }

    func stop() async throws -> PickyMeetingCaptureResult {
        stops += 1
        return PickyMeetingCaptureResult(
            files: [PickyMeetingTrackFile(role: .mic, url: URL(fileURLWithPath: "/tmp/m-v/audio/mic.m4a"), bytes: 10, durationMs: positionMs)],
            startedAt: Date(timeIntervalSince1970: 0), endedAt: Date(timeIntervalSince1970: 60), durationMs: positionMs, interrupted: false)
    }
}

@MainActor
private final class Speaker: PickyConversationSpeaking {
    var started: [() -> Void] = []
    var finished: [(Bool) -> Void] = []
    var texts: [String] = []

    func speak(_ text: String, turn: Int, onStarted: @escaping () -> Void, onCut: @escaping () -> Void, onFinish: @escaping (Bool) -> Void) {
        texts.append(text)
        started.append(onStarted)
        finished.append(onFinish)
    }

    func prefetch(_ text: String) {}
    func stop() {}
}

@MainActor
private final class Listener: PickyConversationListening {
    var onBegan: (() -> Void)?
    var onHearing: ((String) -> Void)?
    var onEnded: ((PickyTalkMachine.Heard?) -> Void)?
    var onMicOpen: ((Bool) -> Void)?
    var onFailure: ((PickyConversationFailure) -> Void)?
    /// How long getting ready takes, so a reply sentence can arrive while the engine is still starting.
    var prepareDelay: Duration = .zero
    var listening = false
    var presses: [Bool] = []
    /// Words the user is finishing when a pause or the end comes: they end as a turn while it settles.
    var settleWith: PickyTalkMachine.Heard?

    func prepare() async throws { try await Task.sleep(for: prepareDelay) }
    func listen() { listening = true }
    func pause() { listening = false }
    func stop() { listening = false }
    func pushToTalk(_ isDown: Bool) { presses.append(isDown) }
    func settle(within limit: Duration) async {
        guard let heard = settleWith else { return }
        settleWith = nil
        onEnded?(heard)
    }
}

private struct ConnectionGone: Error {}

private final class Sent {
    var commands: [PickyCommandEnvelope] = []
    /// The next capture report of this state cannot be sent.
    var failCapture: PickyMeetingCaptureState?
    /// Nothing can be sent: the connection is gone.
    var offline = false
}

@MainActor
struct PickyMeetingCoordinatorConversationTests {
    private struct Rig {
        let store: PickyMeetingStore
        let sent: Sent
        let coordinator: PickyMeetingCoordinator
        let engine: PickyMeetingConversation
        let recording: Recording
        let speaker: Speaker
        let listener: Listener
    }

    private struct NoTranscriber: PickyMeetingTranscribing {
        func transcribe(_ job: PickyMeetingTranscriptionJob) async throws -> PickyMeetingTranscriptionOutput { throw PickyMeetingTranscriptionError.failed("unused") }
    }

    private final class FakeCapture: PickyMeetingCapturing {
        let live = PickyMeetingLiveTranscript()
        var onUnexpectedStop: ((PickyMeetingCaptureError) -> Void)?
        private(set) var activeMeetingID: String?
        func start(meetingID: String, folder: URL) async throws { activeMeetingID = meetingID }
        func pause() async throws {}
        func resume() async throws {}
        func stop() async throws -> PickyMeetingCaptureResult {
            activeMeetingID = nil
            return PickyMeetingCaptureResult(files: [], startedAt: Date(), endedAt: Date(), durationMs: 0, interrupted: false)
        }
    }

    private func makeRig() -> Rig {
        let sent = Sent()
        let store = PickyMeetingStore(environment: .init(send: { command in
            if sent.offline { throw ConnectionGone() }
            if command.type == .reportMeetingCapture, let failing = sent.failCapture, command.state == failing {
                sent.failCapture = nil
                throw ConnectionGone()
            }
            sent.commands.append(command)
        }, log: { _ in }))
        let recording = Recording()
        let speaker = Speaker()
        let listener = Listener()
        let parts = PickyMeetingConversation.Parts(recording: recording, speaker: speaker, listener: listener)
        let engine = PickyMeetingConversation(makeParts: { _ in parts }, tickInterval: .seconds(3_600))
        let progress = PickyGroqProgressStore(directory: FileManager.default.temporaryDirectory.appendingPathComponent("PickyMeetingCoordinatorConversationTests-\(UUID().uuidString)"))
        let coordinator = PickyMeetingCoordinator(
            store: store, capture: FakeCapture(), transcriber: NoTranscriber(), groqProgress: progress, conversation: engine)
        return Rig(store: store, sent: sent, coordinator: coordinator, engine: engine, recording: recording, speaker: speaker, listener: listener)
    }

    private func request(
        _ action: PickyMeetingCaptureAction, mode: PickyMeetingTalkMode = .pushToTalk, turn: Int = 0, replyPending: Bool = false, meetingID: String = "m-v"
    ) -> PickyMeetingCaptureRequest {
        PickyMeetingCaptureRequest(
            meetingId: meetingID, generation: 2, action: action, folder: "/tmp/\(meetingID)", title: "가격 인상 가설 검증",
            conversation: PickyMeetingConversationRequest(mode: mode, personaName: "악마의 대변인", turn: turn, replyPending: replyPending))
    }

    private func chunk(_ turn: Int, _ index: Int, _ kind: PickyMeetingReplyChunkKind, _ text: String? = nil) -> PickyMeetingReplyChunk {
        PickyMeetingReplyChunk(meetingId: "m-v", generation: 2, turn: turn, index: index, kind: kind, text: text)
    }

    private func waitUntil(_ rig: Rig, _ condition: () -> Bool) async throws {
        for _ in 0..<400 {
            await rig.store.settleForTesting()
            if condition() { return }
            try await Task.sleep(for: .milliseconds(5))
        }
        Issue.record("timed out; sent \(rig.sent.commands.map(\.type))")
        throw CancellationError()
    }

    @Test func theOpeningSentenceThatArrivesWhileTheEngineStartsIsPlayedAndReportedBeforeTheUsersTurn() async throws {
        let rig = makeRig()
        rig.listener.prepareDelay = .milliseconds(40)
        // The persona opens: the Host starts the reply to turn 0 with the start request, so its first sentence can come before the
        // engine is ready (`NoStuckWaiting`: dropping it would leave the engine thinking forever).
        rig.coordinator.meetingCaptureRequested(request(.start, replyPending: true))
        rig.coordinator.meetingReplyChunk(chunk(0, 0, .text, "근거부터 들어 볼까요?"))
        rig.coordinator.meetingReplyChunk(chunk(0, 1, .done))
        try await waitUntil(rig) { rig.speaker.texts == ["근거부터 들어 볼까요?"] }

        rig.recording.positionMs = 1_000
        rig.speaker.started[0]()
        rig.recording.positionMs = 3_000
        rig.speaker.finished[0](true)
        // The reply's end rides the capture line too: the floor is the user's once it is in.
        try await waitUntil(rig) { rig.engine.live.floor == .waitingForKey }
        rig.listener.onBegan?()
        rig.listener.onEnded?(PickyTalkMachine.Heard(text: "인터뷰 열 건이요.", startMs: 4_000, endMs: 6_000))
        try await waitUntil(rig) { rig.sent.commands.count == 3 }

        let commands = rig.sent.commands
        #expect(commands.map(\.type) == [.reportMeetingCapture, .reportMeetingSpoken, .submitMeetingUtterance])
        #expect(commands[0].state == .started && commands[0].generation == 2)
        #expect(commands[1].turn == 0 && commands[1].text == "근거부터 들어 볼까요?" && commands[1].startMs == 1_000 && commands[1].endMs == 3_000)
        #expect(commands[2].turn == 1 && commands[2].text == "인터뷰 열 건이요." && commands[2].meetingId == "m-v" && commands[2].generation == 2)
    }

    @Test func endingWhileTheAnswerPlaysReportsTheCutSentenceBeforeTheRecordingEnds() async throws {
        let rig = makeRig()
        rig.coordinator.meetingCaptureRequested(request(.start, replyPending: true))
        rig.coordinator.meetingReplyChunk(chunk(0, 0, .text, "오늘 아젠다부터 볼까요?"))
        try await waitUntil(rig) { !rig.speaker.started.isEmpty }
        rig.recording.positionMs = 2_000
        rig.speaker.started[0]()
        rig.recording.positionMs = 2_700

        rig.coordinator.meetingCaptureRequested(request(.stop))
        try await waitUntil(rig) { rig.sent.commands.count == 3 }

        let commands = rig.sent.commands
        // `HeardIsWritten`: the cut sentence reaches the Host before `finished`, which lets the Host write the notes.
        #expect(commands.map(\.type) == [.reportMeetingCapture, .reportMeetingSpoken, .reportMeetingCapture])
        #expect(commands[1].interrupted == true && commands[1].startMs == 2_000 && commands[1].endMs == 2_700)
        #expect(commands[2].state == .finished && commands[2].files?.map(\.role) == [.mic])
        #expect(rig.engine.activeMeetingID == nil)
    }

    @Test func talkingOverTheAnswerCancelsItBeforeTheNewUtterance() async throws {
        let rig = makeRig()
        rig.coordinator.meetingCaptureRequested(request(.start, mode: .handsFree, turn: 1, replyPending: true))
        rig.coordinator.meetingReplyChunk(chunk(1, 0, .text, "그건 표본이 작아요."))
        try await waitUntil(rig) { !rig.speaker.started.isEmpty }
        rig.speaker.started[0]()
        rig.listener.onBegan?()
        rig.listener.onEnded?(PickyTalkMachine.Heard(text: "잠깐만요", startMs: 5_000, endMs: 5_500))
        try await waitUntil(rig) { rig.sent.commands.count == 4 }

        // `TranscriptInOrder`: the cut sentence, the cancel, then the new turn.
        #expect(rig.sent.commands.map(\.type) == [.reportMeetingCapture, .reportMeetingSpoken, .cancelMeetingReply, .submitMeetingUtterance])
        #expect(rig.sent.commands[2].turn == 1 && rig.sent.commands[3].turn == 2)
    }

    @Test func aRecordingIsRefusedWhileAConversationRunsAndTheOtherWayRound() async throws {
        let rig = makeRig()
        rig.coordinator.meetingCaptureRequested(request(.start))
        try await waitUntil(rig) { rig.sent.commands.count == 1 }
        rig.coordinator.meetingCaptureRequested(PickyMeetingCaptureRequest(meetingId: "rec", generation: 1, action: .start, folder: "/tmp/rec", title: "주간 1:1"))
        try await waitUntil(rig) { rig.sent.commands.count == 2 }
        #expect(rig.sent.commands[1].meetingId == "rec" && rig.sent.commands[1].state == .failed)

        let other = makeRig()
        other.coordinator.meetingCaptureRequested(PickyMeetingCaptureRequest(meetingId: "rec", generation: 1, action: .start, folder: "/tmp/rec", title: "주간 1:1"))
        try await waitUntil(other) { other.sent.commands.count == 1 }
        other.coordinator.meetingCaptureRequested(request(.start))
        try await waitUntil(other) { other.sent.commands.count == 2 }
        #expect(other.sent.commands[1].meetingId == "m-v" && other.sent.commands[1].state == .failed)
        #expect(other.engine.activeMeetingID == nil)
    }

    @Test func aLongSilenceAsksTheHostToPauseAndTheEngineFollowsTheHostsPause() async throws {
        let rig = makeRig()
        rig.coordinator.meetingCaptureRequested(request(.start, mode: .handsFree))
        try await waitUntil(rig) { rig.sent.commands.count == 1 }
        rig.engine.onSilence?()
        try await waitUntil(rig) { rig.sent.commands.count == 2 }
        #expect(rig.sent.commands[1].type == .pauseMeetingRecording && rig.sent.commands[1].reason == "silence")
        // `AgreeAtRest`: the engine pauses only when the Host's pause comes back.
        #expect(rig.engine.live.floor == .listening)

        rig.coordinator.meetingCaptureRequested(request(.pause, mode: .handsFree))
        try await waitUntil(rig) { rig.sent.commands.count == 3 }
        #expect(rig.sent.commands[2].state == .paused && rig.engine.live.floor == .paused)
    }

    @Test func theVoiceShortcutReachesAPushToTalkConversationOnlyWhileItRuns() async throws {
        let rig = makeRig()
        #expect(rig.coordinator.shortcutConversation == .none)
        rig.coordinator.meetingCaptureRequested(request(.start))
        try await waitUntil(rig) { rig.sent.commands.count == 1 }
        #expect(rig.coordinator.shortcutConversation == .pushToTalk)
        rig.coordinator.conversationPushToTalk(true)
        rig.coordinator.conversationPushToTalk(false)
        #expect(rig.listener.presses == [true, false])

        rig.coordinator.meetingCaptureRequested(request(.pause))
        try await waitUntil(rig) { rig.sent.commands.count == 2 }
        #expect(rig.coordinator.shortcutConversation == .none)
    }

    @Test func aTypedSentenceIsTheUsersTurn() async throws {
        let rig = makeRig()
        rig.coordinator.meetingCaptureRequested(request(.start, turn: 3))
        try await waitUntil(rig) { rig.sent.commands.count == 1 }
        rig.recording.positionMs = 9_000
        rig.coordinator.submitTyped(meetingID: "other", text: "무시돼요")
        rig.coordinator.submitTyped(meetingID: "m-v", text: " 글로 보낸 말 ")
        try await waitUntil(rig) { rig.sent.commands.count == 2 }
        let typed = rig.sent.commands[1]
        #expect(typed.type == .submitMeetingUtterance && typed.typed == true && typed.turn == 4 && typed.text == "글로 보낸 말")
        #expect(typed.startMs == 9_000 && typed.endMs == 9_000)
    }

    // MARK: A conversation never outlives what the Host knows

    @Test func aResumeThatFailsEndsTheConversationSoTheNextMeetingCanStartAndTheShortcutIsTheMainPickys() async throws {
        let rig = makeRig()
        rig.coordinator.meetingCaptureRequested(request(.start))
        rig.coordinator.meetingCaptureRequested(request(.pause))
        try await waitUntil(rig) { rig.sent.commands.count == 2 }
        rig.recording.resumeError = PickyMeetingCaptureError.captureFailed("no output device")

        rig.coordinator.meetingCaptureRequested(request(.resume))
        try await waitUntil(rig) { rig.sent.commands.count == 3 }

        // The tracks are kept: the meeting ends early instead of staying open with nothing running.
        #expect(rig.sent.commands[2].state == .finished && rig.sent.commands[2].interrupted == true)
        #expect(rig.engine.activeMeetingID == nil && rig.recording.stops == 1)
        #expect(rig.coordinator.shortcutConversation == .none)
        rig.coordinator.meetingCaptureRequested(request(.start, meetingID: "m-next"))
        try await waitUntil(rig) { rig.sent.commands.count == 4 }
        #expect(rig.sent.commands[3].meetingId == "m-next" && rig.sent.commands[3].state == .started)
    }

    @Test func aStartWhoseReportFailsDoesNotLeaveTheMicrophoneOpen() async throws {
        let rig = makeRig()
        rig.sent.failCapture = .started

        rig.coordinator.meetingCaptureRequested(request(.start, mode: .handsFree))
        try await waitUntil(rig) { rig.sent.commands.count == 1 }

        #expect(rig.sent.commands[0].state == .finished && rig.sent.commands[0].interrupted == true)
        #expect(rig.engine.activeMeetingID == nil && !rig.listener.listening)
        rig.coordinator.meetingCaptureRequested(request(.start, meetingID: "m-next"))
        try await waitUntil(rig) { rig.sent.commands.count == 2 }
        #expect(rig.sent.commands[1].meetingId == "m-next" && rig.sent.commands[1].state == .started)
    }

    @Test func aLostConnectionStopsTheConversationAtOnceAndTheHostsRecoveryGetsItsTracks() async throws {
        let rig = makeRig()
        rig.coordinator.meetingCaptureRequested(request(.start, mode: .handsFree))
        try await waitUntil(rig) { rig.sent.commands.count == 1 }
        rig.listener.onEnded?(PickyTalkMachine.Heard(text: "질문이에요", startMs: 1_000, endMs: 2_000))
        try await waitUntil(rig) { rig.sent.commands.count == 2 }
        // Thinking: the Host was writing the reply when the connection ended, and will never finish it.
        #expect(rig.engine.live.floor == .thinking)

        rig.store.connectionLost()
        try await waitUntil(rig) { rig.engine.activeMeetingID == nil }
        #expect(!rig.listener.listening)
        #expect(rig.coordinator.shortcutConversation == .none)

        rig.store.connectionStarted()
        rig.store.apply(.recoveryRequested(PickyMeetingRecoveryRequest(meetings: [PickyMeetingRecoveryItem(meetingId: "m-v", generation: 2, folder: "/tmp/m-v")])))
        try await waitUntil(rig) { rig.sent.commands.count == 3 }

        let recovered = rig.sent.commands[2]
        #expect(recovered.state == .finished && recovered.interrupted == true && recovered.generation == 2)
        #expect(recovered.files?.map(\.role) == [.mic])
        #expect(rig.recording.stops == 1)
    }

    @Test func whatTheEngineSaidWhileTheLostConnectionStoppedItReachesTheHostBeforeTheRecoveredTracks() async throws {
        let rig = makeRig()
        rig.coordinator.meetingCaptureRequested(request(.start, mode: .handsFree, turn: 1, replyPending: true))
        rig.coordinator.meetingReplyChunk(chunk(1, 0, .text, "그건 표본이 작아요."))
        try await waitUntil(rig) { !rig.speaker.started.isEmpty && rig.sent.commands.count == 1 }
        rig.recording.positionMs = 1_000
        rig.speaker.started[0]()
        // The user is talking over the answer when the connection ends: the stop settles those words.
        rig.listener.settleWith = PickyTalkMachine.Heard(text: "그건 아니고요", startMs: 1_500, endMs: 2_000)
        rig.recording.positionMs = 2_200

        rig.sent.offline = true
        rig.store.connectionLost()
        try await waitUntil(rig) { rig.engine.activeMeetingID == nil }
        rig.sent.offline = false
        rig.store.connectionStarted()
        rig.store.apply(.recoveryRequested(PickyMeetingRecoveryRequest(meetings: [PickyMeetingRecoveryItem(meetingId: "m-v", generation: 2, folder: "/tmp/m-v")])))
        try await waitUntil(rig) { rig.sent.commands.count == 5 }

        // `HeardIsWritten` and `TranscriptInOrder` across the lost connection: the cut sentence, the cancel, the words, then `finished`.
        let commands = rig.sent.commands
        #expect(commands.map(\.type) == [.reportMeetingCapture, .reportMeetingSpoken, .cancelMeetingReply, .submitMeetingUtterance, .reportMeetingCapture])
        #expect(commands[1].interrupted == true && commands[1].startMs == 1_000 && commands[1].endMs == 2_200)
        #expect(commands[3].turn == 2 && commands[3].text == "그건 아니고요" && commands[3].generation == 2)
        #expect(commands[4].state == .finished && commands[4].interrupted == true)
    }

    @Test func archivedTracksWhoseFinishedCouldNotBeSentWaitForTheRecoveryInsteadOfFailingTheMeeting() async throws {
        let rig = makeRig()
        rig.coordinator.meetingCaptureRequested(request(.start))
        try await waitUntil(rig) { rig.sent.commands.count == 1 }
        rig.recording.positionMs = 42_000
        rig.sent.failCapture = .finished

        rig.coordinator.meetingCaptureRequested(request(.stop))
        rig.store.apply(.recoveryRequested(PickyMeetingRecoveryRequest(meetings: [PickyMeetingRecoveryItem(meetingId: "m-v", generation: 2, folder: "/tmp/m-v")])))
        try await waitUntil(rig) { rig.sent.commands.count == 2 }

        let finished = rig.sent.commands[1]
        #expect(finished.state == .finished && finished.files?.first?.durationMs == 42_000)
        #expect(!rig.sent.commands.contains { $0.state == .failed })
        #expect(rig.recording.stops == 1)
    }

    @Test func endingAMeetingWhileTheEngineIsStillGettingReadyDoesNotWaitForIt() async throws {
        let rig = makeRig()
        var mainSpeechStops = 0
        rig.coordinator.onConversationStarts = { mainSpeechStops += 1 }
        // The first hands-free meeting downloads the recognizer's language model before it can start.
        rig.listener.prepareDelay = .seconds(600)

        rig.coordinator.meetingCaptureRequested(request(.start, mode: .handsFree, replyPending: true))
        try await waitUntil(rig) { rig.engine.live.isPreparing }
        // The main Picky stopped speaking before the persona's turn; the dock can say the meeting is getting ready.
        #expect(mainSpeechStops == 1)
        #expect(rig.engine.live.floor == .off && rig.coordinator.shortcutConversation == .none)

        rig.coordinator.meetingCaptureRequested(request(.stop, mode: .handsFree))
        try await waitUntil(rig) { rig.sent.commands.count == 1 }

        // Nothing was recorded: the meeting ends with what it had, not as a failure.
        #expect(rig.sent.commands[0].state == .finished && rig.sent.commands[0].files?.isEmpty != false)
        #expect(!rig.engine.live.isPreparing && rig.engine.activeMeetingID == nil && !rig.listener.listening)
        rig.listener.prepareDelay = .zero
        rig.coordinator.meetingCaptureRequested(request(.start, meetingID: "m-next"))
        try await waitUntil(rig) { rig.sent.commands.count == 2 }
        #expect(rig.sent.commands[1].meetingId == "m-next" && rig.sent.commands[1].state == .started)
    }

    @Test func aRecoveryRequestForTheConversationStillRunningEndsItAsIfTheAppHadDied() async throws {
        let rig = makeRig()
        rig.coordinator.meetingCaptureRequested(request(.start, replyPending: true))
        try await waitUntil(rig) { rig.sent.commands.count == 1 }

        rig.store.apply(.recoveryRequested(PickyMeetingRecoveryRequest(meetings: [PickyMeetingRecoveryItem(meetingId: "m-v", generation: 2, folder: "/tmp/m-v")])))
        try await waitUntil(rig) { rig.sent.commands.count == 2 }

        #expect(rig.sent.commands[1].state == .finished && rig.sent.commands[1].interrupted == true)
        #expect(rig.engine.activeMeetingID == nil && rig.engine.live.floor == .off)
    }
}
