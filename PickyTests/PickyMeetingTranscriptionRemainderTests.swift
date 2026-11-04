//
//  PickyMeetingTranscriptionRemainderTests.swift
//  PickyTests
//
//  Finishing a Groq run with Apple (`finishMeetingTranscriptWithApple`): where Groq's saved pieces end, and how what Groq did and
//  what Apple writes for the rest become one transcript. The recognizer itself needs the Mac's speech models, so what it hears is
//  played by the test.
//

import Foundation
import Testing
@testable import Picky

struct PickyMeetingTranscriptionRemainderTests {
    private func progress(plan: [String], finishedChunks: Int, segments: [PickyGroqTranscriptionProgress.Segment] = []) -> PickyGroqTranscriptionProgress {
        PickyGroqTranscriptionProgress(model: "whisper-large-v3-turbo", plan: plan, finishedChunks: finishedChunks, sentSeconds: 10, segments: segments)
    }

    @Test func groqsFinishedPiecesEndWhereTheLastFinishedPieceOfThePlanEnds() {
        let plan = ["0.0-600.0", "600.0-1200.5", "1200.5-1800.0"]
        #expect(progress(plan: plan, finishedChunks: 2).finishedThroughMs == 1_200_500)
        #expect(progress(plan: plan, finishedChunks: 3).finishedThroughMs == 1_800_000)
        #expect(progress(plan: plan, finishedChunks: 0).finishedThroughMs == 0)
    }

    @Test func withoutAUsablePlanTheLastFinishedLineMarksTheEnd() {
        let lines: [PickyGroqTranscriptionProgress.Segment] = [
            .init(startMs: 0, endMs: 4_000, text: "a", suspect: false),
            .init(startMs: 590_000, endMs: 597_000, text: "b", suspect: false),
        ]
        #expect(progress(plan: [], finishedChunks: 1, segments: lines).finishedThroughMs == 597_000)
        #expect(progress(plan: ["garbage"], finishedChunks: 1, segments: lines).finishedThroughMs == 597_000)
    }

    @Test func appleLinesForTheRestAreMovedToTheirPlaceInTheRecordingAfterWhatGroqDid() {
        let kept = [
            PickyMeetingTranscribedSegment(startMs: 1_000, endMs: 5_000, text: "groq 1"),
            PickyMeetingTranscribedSegment(startMs: 1_190_000, endMs: 1_199_000, text: "groq 2"),
        ]
        // Apple heard the recording from the 20-minute mark, so its times start at zero there.
        let rest = [
            PickyMeetingTranscribedSegment(startMs: 2_000, endMs: 6_000, text: "apple 1"),
            PickyMeetingTranscribedSegment(startMs: 30_000, endMs: 33_000, text: "apple 2", suspect: true),
        ]
        let combined = PickyMeetingAudioTranscriber.combine(kept: kept, rest: rest, restStartMs: 1_200_000)
        #expect(combined.map(\.text) == ["groq 1", "groq 2", "apple 1", "apple 2"])
        #expect(combined.map(\.startMs) == [1_000, 1_190_000, 1_202_000, 1_230_000])
        #expect(combined.map(\.endMs) == [5_000, 1_199_000, 1_206_000, 1_233_000])
        #expect(combined.last?.suspect == true)
    }

    @Test func aRunWithNothingKeptIsJustApplesTranscript() {
        let rest = [PickyMeetingTranscribedSegment(startMs: 500, endMs: 900, text: "only")]
        #expect(PickyMeetingAudioTranscriber.combine(kept: [], rest: rest, restStartMs: 0) == rest)
    }
}
