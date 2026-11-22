//
//  PickyConversationEngineTests.swift
//  PickyTests
//
//  The conversation engine's facade with its audio, voice, and listener replaced by fakes: what the coordinator receives
//  (utterances, heard sentences with their recording times, cancels) and what a card draws, for the flows a meeting goes
//  through. The real adapters need a microphone and speakers and are not run here.
//

import Foundation
import Testing
@testable import Picky

@MainActor
private final class FakeRecording: PickyConversationRecording {
    var onUnexpectedStop: ((String) -> Void)?
    var positionMs = 0
    var calls: [String] = []

    func start(folder: URL, offsetMs: Int) async throws {
        positionMs = offsetMs
        calls.append("start \(offsetMs)")
    }

    func pause() async { calls.append("pause") }
    func resume() async throws { calls.append("resume") }

    func stop() async throws -> PickyMeetingCaptureResult {
        calls.append("stop")
        return PickyMeetingCaptureResult(files: [], startedAt: Date(), endedAt: Date(), durationMs: positionMs, interrupted: false)
    }
}

@MainActor
private final class FakeSpeaker: PickyConversationSpeaking {
    struct Speech {
        var text: String
        var started: () -> Void
        var finished: (Bool) -> Void
    }

    var speeches: [Speech] = []
    var prefetched: [String] = []
    var stops = 0

    func speak(_ text: String, turn: Int, onStarted: @escaping () -> Void, onCut: @escaping () -> Void, onFinish: @escaping (Bool) -> Void) {
        speeches.append(Speech(text: text, started: onStarted, finished: onFinish))
    }

    func prefetch(_ text: String) { prefetched.append(text) }
    func stop() { stops += 1 }
}

@MainActor
private final class FakeListener: PickyConversationListening {
    var onBegan: (() -> Void)?
    var onHearing: ((String) -> Void)?
    var onEnded: ((PickyTalkMachine.Heard?) -> Void)?
    var onMicOpen: ((Bool) -> Void)?
    var onFailure: ((PickyConversationFailure) -> Void)?
    var presses: [Bool] = []
    var prepareError: Error?
    var isListening = false

    func prepare() async throws { if let prepareError { throw prepareError } }
    func listen() { isListening = true }
    func pause() { isListening = false }
    func stop() { isListening = false }
    func pushToTalk(_ isDown: Bool) { presses.append(isDown) }
    func settle(within limit: Duration) async {}
}

@MainActor
struct PickyConversationEngineTests {
    private let recording = FakeRecording()
    private let speaker = FakeSpeaker()
    private let listener = FakeListener()

    private func makeEngine() -> PickyMeetingConversation {
        let parts = PickyMeetingConversation.Parts(recording: recording, speaker: speaker, listener: listener)
        return PickyMeetingConversation(makeParts: { _ in parts }, tickInterval: .seconds(3_600))
    }

    private func request(mode: PickyConversationMode = .pushToTalk, turn: Int = 0, replyPending: Bool = false, offsetMs: Int = 0) -> PickyConversationStart {
        PickyConversationStart(
            meetingID: "m1", generation: 1, folder: URL(fileURLWithPath: "/tmp/m1"), mode: mode,
            personaName: "악마의 대변인", turn: turn, replyPending: replyPending, offsetMs: offsetMs
        )
    }

    private func chunk(_ turn: Int, _ index: Int, _ text: String) -> PickyConversationReplyChunk {
        PickyConversationReplyChunk(generation: 1, turn: turn, index: index, kind: .text, text: text)
    }

    @Test func aSpokenTurnIsSentAndTheAnswerIsReportedWithTheTimesItPlayed() async throws {
        let engine = makeEngine()
        var utterances: [PickyConversationUtterance] = []
        var spoken: [PickyConversationSpoken] = []
        engine.onUtterance = { utterances.append($0) }
        engine.onSpoken = { spoken.append($0) }
        try await engine.start(request())
        #expect(engine.live.floor == .waitingForKey)

        engine.pushToTalk(true)
        listener.onBegan?()
        listener.onMicOpen?(true)
        #expect(engine.live.floor == .listening)
        listener.onMicOpen?(false)
        listener.onEnded?(PickyTalkMachine.Heard(text: "가격을 20% 올리면 어떨까요?", startMs: 1_000, endMs: 3_000))

        #expect(utterances == [PickyConversationUtterance(generation: 1, turn: 1, text: "가격을 20% 올리면 어떨까요?", startMs: 1_000, endMs: 3_000, typed: false)])
        #expect(engine.live.floor == .thinking)

        engine.receive(chunk(1, 0, "이탈이 늘 수 있어요."))
        recording.positionMs = 4_000
        speaker.speeches[0].started()
        #expect(engine.live.floor == .speaking)
        recording.positionMs = 6_500
        speaker.speeches[0].finished(true)

        #expect(spoken == [PickyConversationSpoken(generation: 1, turn: 1, text: "이탈이 늘 수 있어요.", startMs: 4_000, endMs: 6_500, interrupted: false)])
        #expect(engine.live.lines.map(\.text) == ["가격을 20% 올리면 어떨까요?", "이탈이 늘 수 있어요."])
        #expect(engine.live.lines.last?.name == "악마의 대변인")
    }

    @Test func endingTheMeetingWhileTheAnswerPlaysReportsTheCutSentenceBeforeTheTracksAreArchived() async throws {
        let engine = makeEngine()
        var events: [String] = []
        engine.onSpoken = { events.append("spoken \($0.interrupted ? "cut" : "whole")") }
        try await engine.start(request(turn: 0, replyPending: true))
        engine.receive(chunk(0, 0, "오늘 아젠다부터 볼까요?"))
        speaker.speeches[0].started()
        recording.calls.removeAll()

        _ = try await engine.stop()
        events.append(contentsOf: recording.calls)

        #expect(events == ["spoken cut", "stop"])
        #expect(engine.activeMeetingID == nil)
        #expect(engine.live.floor == .off)
    }

    @Test func aLateCallbackOfACutSentenceDoesNotReportIt() async throws {
        let engine = makeEngine()
        var spoken: [PickyConversationSpoken] = []
        engine.onSpoken = { spoken.append($0) }
        try await engine.start(request(mode: .pushToTalk))
        engine.submitTyped("질문 하나")
        engine.receive(chunk(1, 0, "첫 답."))
        speaker.speeches[0].started()
        engine.submitTyped("잠깐만요") // cuts the answer
        spoken.removeAll()

        speaker.speeches[0].finished(true)

        #expect(spoken.isEmpty)
    }

    @Test func typedWordsAreATurnOfTheirOwnAtTheMomentTheyWereSent() async throws {
        let engine = makeEngine()
        var utterances: [PickyConversationUtterance] = []
        engine.onUtterance = { utterances.append($0) }
        try await engine.start(request(turn: 4, offsetMs: 60_000))
        recording.positionMs = 75_000

        engine.submitTyped("  마이크 없이 이어 갈게요 ")

        #expect(utterances == [PickyConversationUtterance(generation: 1, turn: 5, text: "마이크 없이 이어 갈게요", startMs: 75_000, endMs: 75_000, typed: true)])
        #expect(recording.calls == ["start 60000"])
    }

    @Test func whilePausedTheKeyAndTypingDoNothingAndAResumeWithAReplyPendingWaitsForIt() async throws {
        let engine = makeEngine()
        var utterances: [PickyConversationUtterance] = []
        engine.onUtterance = { utterances.append($0) }
        try await engine.start(request())
        engine.submitTyped("질문")
        await engine.pause()
        #expect(engine.live.floor == .paused)

        engine.pushToTalk(true)
        engine.submitTyped("멈춘 동안")
        #expect(listener.presses.isEmpty)
        #expect(utterances.count == 1)

        try await engine.resume(turn: 1, replyPending: true)
        #expect(engine.live.floor == .thinking)
        engine.receive(chunk(1, 0, "다시 쓴 답."))
        #expect(speaker.speeches.map(\.text) == ["다시 쓴 답."])
    }

    @Test func aFailedStartLeavesNoMeetingActive() async throws {
        let engine = makeEngine()
        listener.prepareError = PickyConversationError.speechRecognitionDenied

        await #expect(throws: PickyConversationError.speechRecognitionDenied) {
            try await engine.start(request())
        }
        #expect(engine.activeMeetingID == nil)
        #expect(recording.calls.isEmpty)
    }

    @Test func handsFreeStopsListeningWhileTheMainPickyHasTheShortcutAndAWaitingAnswerPlays() async throws {
        let engine = makeEngine()
        var utterances: [PickyConversationUtterance] = []
        engine.onUtterance = { utterances.append($0) }
        try await engine.start(request(mode: .handsFree, turn: 1, replyPending: true))
        #expect(listener.isListening)

        // The user starts speaking, so the arriving answer waits; then the shortcut goes to the main Picky.
        listener.onBegan?()
        engine.receive(chunk(1, 0, "표본이 작아요."))
        #expect(speaker.speeches.isEmpty)
        engine.holdListening(true)
        #expect(!listener.isListening)
        // The words were for the main Picky: no turn of the meeting, and the answer that waited plays.
        #expect(utterances.isEmpty)
        #expect(speaker.speeches.map(\.text) == ["표본이 작아요."])

        engine.holdListening(false)
        #expect(listener.isListening)
    }

    @Test func aHoldOnAPausedConversationDoesNotStartListeningWhenItEnds() async throws {
        let engine = makeEngine()
        try await engine.start(request(mode: .handsFree))
        engine.holdListening(true)
        await engine.pause()
        engine.holdListening(false)
        #expect(!listener.isListening)
        // Going on after the pause listens again; a hold still in place would keep it quiet.
        try await engine.resume(turn: 0, replyPending: false)
        #expect(listener.isListening)
    }

    @Test func aSentenceWhoseQueuedSoundTheOutputDroppedEndsCutAndTheFloorComesBack() async throws {
        // The real voice and clip player on a fake output: the engine restarted after a device change and threw its queue away, so
        // the queued buffers never report that they played.
        let output = PickyConversationOutput()
        var queued: [@Sendable () -> Void] = []
        output.sink = PickyConversationOutput.Sink(schedule: { _, played in queued.append(played) }, interrupt: { queued.removeAll() })
        let clip = PickyPCMClip(samples: Array(repeating: 0.1, count: 4_800), sampleRate: 24_000)
        let voice = PickyConversationVoice(provider: PickyConversationClipVoice(displayName: "Test", output: output) { _ in clip }, output: output)
        let parts = PickyMeetingConversation.Parts(recording: recording, speaker: voice, listener: listener)
        let engine = PickyMeetingConversation(makeParts: { _ in parts }, tickInterval: .seconds(3_600))
        var spoken: [PickyConversationSpoken] = []
        engine.onSpoken = { spoken.append($0) }
        try await engine.start(request(turn: 0, replyPending: true))

        recording.positionMs = 500
        engine.receive(chunk(0, 0, "장치가 바뀌는 중의 문장."))
        engine.receive(PickyConversationReplyChunk(generation: 1, turn: 0, index: 1, kind: .done, text: nil))
        for _ in 0..<200 where queued.isEmpty { try await Task.sleep(for: .milliseconds(5)) }
        #expect(!queued.isEmpty)
        #expect(engine.live.floor == .speaking)

        recording.positionMs = 1_700
        queued.removeAll()
        output.playbackDropped()

        #expect(spoken == [PickyConversationSpoken(generation: 1, turn: 0, text: "장치가 바뀌는 중의 문장.", startMs: 500, endMs: 1_700, interrupted: true)])
        #expect(engine.live.floor == .waitingForKey)
    }
}
