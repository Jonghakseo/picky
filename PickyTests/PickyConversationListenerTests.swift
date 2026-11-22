//
//  PickyConversationListenerTests.swift
//  PickyTests
//
//  The push-to-talk listener of a virtual meeting with the meeting's microphone and the dictation provider replaced by fakes: a press
//  whose dictation session never starts ends, and ending or pausing the conversation right after the key came up still sends the
//  words. The microphone itself is not opened.
//

import AVFoundation
import Foundation
import Testing
@testable import Picky

@MainActor
private final class FakeMicAudio: PickyConversationPushToTalkAudio {
    var positionMs = 0
    let mic = PickyConversationMicSink()
    func openMic() async throws {}
    func closeMic() async {}
}

private struct DictationUnavailable: Error {}

@MainActor
private final class FakeDictation: BuddyTranscriptionProvider {
    final class Session: BuddyStreamingTranscriptionSession {
        let finalTranscriptFallbackDelaySeconds: TimeInterval = 5
        var finalText: String?
        let onFinal: (String) -> Void
        init(onFinal: @escaping (String) -> Void) { self.onFinal = onFinal }
        func appendAudioBuffer(_ audioBuffer: AVAudioPCMBuffer) {}
        func requestFinalTranscript() { if let finalText { onFinal(finalText) } }
        func cancel() {}
    }

    let displayName = "Fake"
    let requiresSpeechRecognitionPermission = false
    let isConfigured = true
    let unavailableExplanation: String? = nil
    /// How many session starts fail before one succeeds.
    var failingStarts = 0
    var finalText: String?
    private(set) var starts = 0
    private(set) var sessions: [Session] = []

    func startStreamingSession(
        hints: BuddyTranscriptionHints,
        onTranscriptUpdate: @escaping (String) -> Void,
        onFinalTranscriptReady: @escaping (String) -> Void,
        onError: @escaping (Error) -> Void
    ) async throws -> any BuddyStreamingTranscriptionSession {
        starts += 1
        if failingStarts > 0 {
            failingStarts -= 1
            throw DictationUnavailable()
        }
        let session = Session(onFinal: onFinalTranscriptReady)
        session.finalText = finalText
        sessions.append(session)
        return session
    }
}

@MainActor
struct PickyConversationListenerTests {
    private func waitUntil(_ condition: () -> Bool) async throws {
        for _ in 0..<400 {
            if condition() { return }
            try await Task.sleep(for: .milliseconds(5))
        }
        Issue.record("timed out")
        throw CancellationError()
    }

    /// Long enough that a press is not taken for a slip of the finger.
    private func holdKey() async throws {
        try await Task.sleep(for: .seconds(PickyConversationPushToTalkListener.minimumPress + 0.05))
    }

    @Test func aPressWhoseDictationDidNotStartEndsSoTheNextPressIsHeard() async throws {
        let audio = FakeMicAudio()
        let dictation = FakeDictation()
        dictation.failingStarts = 1
        dictation.finalText = "두 번째 누름이에요"
        let listener = PickyConversationPushToTalkListener(audio: audio, makeProvider: { dictation })
        var began = 0
        var ended: [PickyTalkMachine.Heard?] = []
        var failures: [PickyConversationFailure] = []
        listener.onBegan = { began += 1 }
        listener.onEnded = { ended.append($0) }
        listener.onFailure = { failures.append($0) }
        try await listener.prepare()
        listener.listen()

        // The key is still down when the session fails to start.
        listener.pushToTalk(true)
        try await waitUntil { !ended.isEmpty }
        #expect(ended == [nil])
        #expect(failures.count == 1)
        listener.pushToTalk(false)

        listener.pushToTalk(true)
        try await waitUntil { dictation.sessions.count == 1 }
        try await holdKey()
        listener.pushToTalk(false)
        try await waitUntil { ended.count == 2 }

        #expect(began == 2)
        #expect(ended.last??.text == "두 번째 누름이에요")
    }

    @Test func endingRightAfterTheKeyCameUpSendsTheLastWordsBeforeTheRecordingStops() async throws {
        let audio = FakeMicAudio()
        let dictation = FakeDictation()
        let recording = SettleRecording()
        let listener = PickyConversationPushToTalkListener(audio: audio, makeProvider: { dictation })
        let parts = PickyMeetingConversation.Parts(recording: recording, speaker: SilentSpeaker(), listener: listener)
        let engine = PickyMeetingConversation(makeParts: { _ in parts }, tickInterval: .seconds(3_600))
        var events: [String] = []
        engine.onUtterance = { events.append("utterance \($0.text)") }
        recording.onStop = { events.append("recording stopped") }
        try await engine.start(PickyConversationStart(
            meetingID: "m1", generation: 1, folder: URL(fileURLWithPath: "/tmp/m1"), mode: .pushToTalk,
            personaName: "악마의 대변인", turn: 0, replyPending: false, offsetMs: 0))

        engine.pushToTalk(true)
        try await waitUntil { dictation.sessions.count == 1 }
        try await holdKey()
        engine.pushToTalk(false)
        // The final text comes only when asked for, after "대화 끝내기" was pressed.
        dictation.sessions[0].finalText = "마지막 말이에요"
        _ = try await engine.stop()

        #expect(events == ["utterance 마지막 말이에요", "recording stopped"])
    }

    @Test func pausingWhileTheKeyIsStillDownSendsWhatWasHeard() async throws {
        let audio = FakeMicAudio()
        let dictation = FakeDictation()
        dictation.finalText = "멈추기 전 말"
        let recording = SettleRecording()
        let listener = PickyConversationPushToTalkListener(audio: audio, makeProvider: { dictation })
        let parts = PickyMeetingConversation.Parts(recording: recording, speaker: SilentSpeaker(), listener: listener)
        let engine = PickyMeetingConversation(makeParts: { _ in parts }, tickInterval: .seconds(3_600))
        var utterances: [String] = []
        engine.onUtterance = { utterances.append($0.text) }
        try await engine.start(PickyConversationStart(
            meetingID: "m1", generation: 1, folder: URL(fileURLWithPath: "/tmp/m1"), mode: .pushToTalk,
            personaName: "Picky", turn: 2, replyPending: false, offsetMs: 0))

        engine.pushToTalk(true)
        try await waitUntil { dictation.sessions.count == 1 }
        try await holdKey()
        await engine.pause()

        #expect(utterances == ["멈추기 전 말"])
        #expect(engine.live.floor == .paused)
    }
}

@MainActor
private final class SettleRecording: PickyConversationRecording {
    var onUnexpectedStop: ((String) -> Void)?
    var onStop: (() -> Void)?
    var positionMs = 0
    func start(folder: URL, offsetMs: Int) async throws {}
    func pause() async {}
    func resume() async throws {}
    func stop() async throws -> PickyMeetingCaptureResult {
        onStop?()
        return PickyMeetingCaptureResult(files: [], startedAt: Date(), endedAt: Date(), durationMs: positionMs, interrupted: false)
    }
}

@MainActor
private final class SilentSpeaker: PickyConversationSpeaking {
    func speak(_ text: String, turn: Int, onStarted: @escaping () -> Void, onCut: @escaping () -> Void, onFinish: @escaping (Bool) -> Void) {}
    func prefetch(_ text: String) {}
    func stop() {}
}
