//
//  PickyMeetingDiarizationTests.swift
//  PickyTests
//
//  Voices on a finished transcript, through the transcriber the coordinator uses: a line is split where the voice changes,
//  a word or two of crosstalk does not split it, the user's own voice reads "me" on a call, voices are numbered in the order
//  first heard, and a diarizer failure leaves the transcript as it was. The transcriber and SpeakerKit are faked.
//

import AVFoundation
import Foundation
import Testing
@testable import Picky

struct PickyMeetingDiarizationTests {
    private struct FakeTranscriber: PickyMeetingTranscribing {
        let segments: [PickyMeetingTranscribedSegment]
        func transcribe(_ job: PickyMeetingTranscriptionJob) async throws -> PickyMeetingTranscriptionOutput {
            PickyMeetingTranscriptionOutput(durationMs: 20_000, sentSeconds: 0, segments: segments)
        }
    }

    private struct FakeDiarizer: PickyMeetingDiarizing {
        let turns: [PickyMeetingVoiceTurn]
        var fails = false
        func voiceTurns(samples: [Float], speakerCount: Int?) async throws -> [PickyMeetingVoiceTurn] {
            if fails { throw PickyMeetingTranscriptionError.failed("models missing") }
            return turns
        }
    }

    /// One second of silence: the diarizer is faked, but the mixdown still reads the recorded files.
    private func silentTrack() throws -> PickyMeetingTrackFile {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("PickyMeetingDiarizationTests-\(UUID().uuidString).caf")
        let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 16_000, channels: 1, interleaved: false)!
        let file = try AVAudioFile(
            forWriting: url,
            settings: [AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: 16_000, AVNumberOfChannelsKey: 1, AVLinearPCMBitDepthKey: 16, AVLinearPCMIsFloatKey: false],
            commonFormat: .pcmFormatFloat32,
            interleaved: false
        )
        let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 16_000)!
        buffer.frameLength = 16_000
        try file.write(from: buffer)
        return PickyMeetingTrackFile(role: .mic, url: url, bytes: 32_000, durationMs: 1_000)
    }

    private func words(_ pieces: [(Int, Int, String)]) -> [PickyMeetingTimedWord] {
        pieces.map { PickyMeetingTimedWord(startMs: $0.0, endMs: $0.1, text: $0.2) }
    }

    private func line(_ speaker: PickyMeetingTrackSpeaker?, _ pieces: [(Int, Int, String)]) -> PickyMeetingTranscribedSegment {
        let words = words(pieces)
        return PickyMeetingTranscribedSegment(
            startMs: words.first!.startMs, endMs: words.last!.endMs, speaker: speaker,
            text: words.map(\.text).joined(), words: words
        )
    }

    private func run(_ segments: [PickyMeetingTranscribedSegment], turns: [PickyMeetingVoiceTurn], fails: Bool = false) async throws -> [PickyMeetingTranscribedSegment] {
        let track = try silentTrack()
        defer { try? FileManager.default.removeItem(at: track.url) }
        let transcriber = PickyMeetingDiarizingTranscriber(
            transcriber: FakeTranscriber(segments: segments),
            diarizer: FakeDiarizer(turns: turns, fails: fails)
        )
        return try await transcriber.transcribe(PickyMeetingTranscriptionJob(runID: "run-1", transcriber: "apple", files: [track])).segments
    }

    private func summary(_ segments: [PickyMeetingTranscribedSegment]) -> [String] {
        segments.map { "\($0.startMs) \($0.speaker.map { "\($0)" } ?? "-") \($0.voice.map(String.init) ?? "-") \($0.text)" }
    }

    @Test func roomMeetingSplitsALineWhereTheVoiceChangesAndNumbersVoicesInOrderHeard() async throws {
        // One microphone in a room: every line is "me" by the tracks, so the voices carry who speaks.
        let segments = [
            line(.me, [(0, 1_500, "오늘"), (1_500, 3_000, " 안건은"), (3_000, 4_000, " 두"), (4_000, 5_000, " 가지예요."), (5_200, 6_000, " 질문"), (6_000, 7_500, " 있어요?")]),
            line(.me, [(8_000, 9_500, "네"), (9_500, 11_000, " 있어요.")]),
        ]
        let turns = [
            PickyMeetingVoiceTurn(startMs: 0, endMs: 5_100, voice: 17),
            PickyMeetingVoiceTurn(startMs: 5_100, endMs: 7_600, voice: 4),
            PickyMeetingVoiceTurn(startMs: 7_900, endMs: 11_000, voice: 9),
        ]
        let result = try await run(segments, turns: turns)
        #expect(summary(result) == [
            "0 me 1 오늘 안건은 두 가지예요.",
            "5200 me 2 질문 있어요?",
            "8000 me 3 네 있어요.",
        ])
    }

    @Test func aWordOfCrosstalkDoesNotCutTheSentence() async throws {
        let segments = [line(.me, [(0, 2_000, "그래서"), (2_000, 2_400, " 네"), (2_400, 4_000, " 다음"), (4_000, 6_000, " 주에 해요.")])]
        let turns = [
            PickyMeetingVoiceTurn(startMs: 0, endMs: 2_000, voice: 1),
            PickyMeetingVoiceTurn(startMs: 2_000, endMs: 2_400, voice: 2),
            PickyMeetingVoiceTurn(startMs: 2_400, endMs: 6_000, voice: 1),
        ]
        let result = try await run(segments, turns: turns)
        #expect(summary(result) == ["0 me 1 그래서 네 다음 주에 해요."])
    }

    @Test func onACallTheOneVoiceOnTheMicrophoneIsTheUser() async throws {
        let segments = [
            line(.them, [(0, 2_000, "안녕하세요"), (2_000, 3_000, " 시작할게요.")]),
            line(.me, [(4_000, 6_000, "네"), (6_000, 7_000, " 좋아요.")]),
            line(.them, [(8_000, 10_000, "저도"), (10_000, 11_000, " 들려요.")]),
        ]
        let turns = [
            PickyMeetingVoiceTurn(startMs: 0, endMs: 3_000, voice: 5),
            PickyMeetingVoiceTurn(startMs: 4_000, endMs: 7_000, voice: 2),
            PickyMeetingVoiceTurn(startMs: 8_000, endMs: 11_000, voice: 0),
        ]
        let result = try await run(segments, turns: turns)
        #expect(summary(result) == [
            "0 them 1 안녕하세요 시작할게요.",
            "4000 me - 네 좋아요.",
            "8000 them 2 저도 들려요.",
        ])
    }

    @Test func aLineWithoutWordsTakesTheVoiceItOverlapsMost() async throws {
        let segments = [PickyMeetingTranscribedSegment(startMs: 0, endMs: 10_000, speaker: nil, text: "Groq이 쓴 한 줄")]
        let turns = [
            PickyMeetingVoiceTurn(startMs: 0, endMs: 3_000, voice: 1),
            PickyMeetingVoiceTurn(startMs: 3_000, endMs: 10_000, voice: 2),
        ]
        let result = try await run(segments, turns: turns)
        #expect(summary(result) == ["0 - 1 Groq이 쓴 한 줄"])
    }

    @Test func aFailedDiarizationKeepsTheTranscript() async throws {
        let segments = [line(.me, [(0, 1_000, "그대로"), (1_000, 2_000, " 둬요.")])]
        let result = try await run(segments, turns: [], fails: true)
        #expect(summary(result) == ["0 me - 그대로 둬요."])
    }
}
