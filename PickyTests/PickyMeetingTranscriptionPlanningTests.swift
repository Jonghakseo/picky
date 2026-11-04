//
//  PickyMeetingTranscriptionPlanningTests.swift
//  PickyTests
//
//  What goes to Groq and how speakers are named (plan 3.2, 8.2, 8.7): the whole recording when it fits the
//  meeting's share, else pieces cut at quiet points, silence trimmed with 300 ms kept, and "me or them" from which
//  recorded track was louder.
//

import Foundation
import Testing
@testable import Picky

struct PickyMeetingTranscriptionPlanningTests {
    private let speech: Float = -20
    private let quiet: Float = -80

    /// One value per 100 ms.
    private func frames(_ parts: (seconds: Double, db: Float)...) -> [Float] {
        parts.flatMap { [Float](repeating: $0.db, count: Int(($0.seconds * 10).rounded())) }
    }

    @Test func aRecordingThatFitsTheShareGoesUpWholeWithSilenceTrimmedToThreeHundredMilliseconds() {
        let levels = frames((100, quiet), (400, speech), (100, quiet))

        let chunks = PickyGroqChunkPlanner.plan(frameDBs: levels)

        #expect(chunks.count == 1)
        #expect(abs(chunks[0].start - 99.7) < 0.001)
        #expect(abs(chunks[0].end - 500.3) < 0.001)
    }

    @Test func aRecordingExactlyAtTheShareIsStillOnePiece() {
        let levels = frames((4_800, speech))

        let chunks = PickyGroqChunkPlanner.plan(frameDBs: levels)

        #expect(chunks.count == 1)
        #expect(abs(chunks[0].seconds - 4_800) < 0.001)
    }

    @Test func aLongerRecordingIsCutAtTheQuietestMomentBeforeTheLimitAndNoPieceExceedsIt() {
        // Ten thousand seconds of speech with one second of quiet at 4,770 s (inside the last minute before 4,800 s).
        let levels = frames((4_770, speech), (1, quiet), (5_229, speech))

        let chunks = PickyGroqChunkPlanner.plan(frameDBs: levels)

        #expect(chunks.count == 3)
        #expect(chunks.allSatisfy { $0.seconds <= PickyGroqChunkPlanner.maximumChunkSeconds })
        #expect(abs(chunks[0].end - 4_770) < 0.001)
        // The second piece begins in the quiet second and keeps only 300 ms of it.
        #expect(abs(chunks[1].start - 4_770.7) < 0.001)
        // Nothing is dropped between pieces.
        #expect(chunks.last.map { abs($0.end - 10_000) < 0.001 } == true)
    }

    @Test func aRecordingOfSilenceSendsNothing() {
        #expect(PickyGroqChunkPlanner.plan(frameDBs: frames((600, quiet))).isEmpty)
    }

    @Test func theLongestPieceNeverExceedsTheMeetingShareOrTheUploadLimit() {
        #expect(PickyGroqChunkPlanner.effectiveMaximumChunkSeconds <= 4_800)
        // 4,800 s of AAC at 32 kbit/s is 19.2 MB, under the 25 MB upload limit.
        #expect(PickyGroqChunkPlanner.effectiveMaximumChunkSeconds * 4_000 < Double(PickyGroqChunkPlanner.maximumUploadBytes))
    }

    @Test func thePromptKeepsTheOrderDropsRepeatsAndStaysUnderTheTokenLimit() {
        let names = ["서종학", "Picky", "picky", "크리에이트립"] + (0..<200).map { "참석자 \($0)번 홍길동" }

        let prompt = PickyMeetingGroqPrompt.make(vocabulary: names)

        #expect(prompt?.hasPrefix("서종학, Picky, 크리에이트립") == true)
        #expect(prompt.map(PickyMeetingGroqPrompt.estimatedTokens).map { $0 <= PickyMeetingGroqPrompt.maximumTokens } == true)
        #expect(PickyMeetingGroqPrompt.make(vocabulary: ["", "  "]) == nil)
    }

    // MARK: Speakers

    private func envelope(_ levels: (seconds: Double, amplitude: Float)...) -> PickyMeetingLevelEnvelope {
        var envelope = PickyMeetingLevelEnvelope()
        for level in levels {
            envelope.append([Float](repeating: level.amplitude, count: Int(level.seconds * PickyMeetingAudio.sampleRate)))
        }
        return envelope
    }

    @Test func aSegmentBelongsToTheTrackThatWasLouderDuringIt() {
        // Seconds 0-2 the user talks (mic loud, system carries only a faint echo); seconds 2-4 the other side talks.
        let envelopes: [PickyMeetingTrackRole: PickyMeetingLevelEnvelope] = [
            .mic: envelope((2, 0.2), (2, 0.003)),
            .system: envelope((2, 0.0005), (2, 0.2)),
        ]

        #expect(PickyMeetingSpeakerAttribution.speaker(from: 0.2, to: 1.8, envelopes: envelopes) == .me)
        #expect(PickyMeetingSpeakerAttribution.speaker(from: 2.2, to: 3.8, envelopes: envelopes) == .them)
    }

    @Test func aTieGoesToTheOtherSideBecauseTheMicrophoneHearsTheSpeakers() {
        #expect(PickyMeetingSpeakerAttribution.speaker(systemDB: -20, micDB: -18) == .them)
        #expect(PickyMeetingSpeakerAttribution.speaker(systemDB: -20, micDB: -10) == .me)
    }

    @Test func roomNoiseOnBothTracksHasNoSpeaker() {
        #expect(PickyMeetingSpeakerAttribution.speaker(systemDB: -70, micDB: -55) == nil)
    }

    @Test func aSingleImportedFileHasNoSpeakers() {
        #expect(PickyMeetingSpeakerAttribution.speaker(from: 0, to: 5, envelopes: [:]) == nil)
    }
}
