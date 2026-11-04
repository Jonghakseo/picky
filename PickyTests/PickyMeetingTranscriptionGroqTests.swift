//
//  PickyMeetingTranscriptionGroqTests.swift
//  PickyTests
//
//  Groq's answer and the request loop around it (plan 3.2): verbose_json to segments with offsets and the
//  hallucination flag, five requests a minute, and 429 handling.
//

import Foundation
import Testing
@testable import Picky

struct PickyMeetingTranscriptionGroqTests {
    private let verboseJSON = Data("""
    {
      "text": " 안녕하세요 가격표 보내드릴게요 시청해주셔서 감사합니다",
      "segments": [
        {"id": 0, "start": 0.0, "end": 3.4, "text": " 안녕하세요", "no_speech_prob": 0.01},
        {"id": 1, "start": 3.4, "end": 8.25, "text": " 가격표 보내드릴게요", "no_speech_prob": 0.2},
        {"id": 2, "start": 8.25, "end": 10.0, "text": "   ", "no_speech_prob": 0.0},
        {"id": 3, "start": 10.0, "end": 12.5, "text": " 시청해주셔서 감사합니다", "no_speech_prob": 0.93}
      ]
    }
    """.utf8)

    @Test func segmentsKeepTheirTimesMovedByThePieceOffsetAndHighNoSpeechIsSuspect() throws {
        let segments = try PickyGroqVerboseJSON.parse(verboseJSON, offset: 100)

        #expect(segments == [
            PickyMeetingTranscribedSegment(startMs: 100_000, endMs: 103_400, text: "안녕하세요"),
            PickyMeetingTranscribedSegment(startMs: 103_400, endMs: 108_250, text: "가격표 보내드릴게요"),
            PickyMeetingTranscribedSegment(startMs: 110_000, endMs: 112_500, text: "시청해주셔서 감사합니다", suspect: true),
        ])
    }

    @Test func aSegmentWhisperDoubtsByItsOwnNumbersIsSuspectWhateverItsNoSpeechProbability() throws {
        let data = Data("""
        {"segments": [
          {"start": 0.0, "end": 2.0, "text": "정상", "no_speech_prob": 0.1, "avg_logprob": -0.35, "compression_ratio": 1.4},
          {"start": 2.0, "end": 4.0, "text": "추측한 말", "no_speech_prob": 0.1, "avg_logprob": -1.3, "compression_ratio": 1.4},
          {"start": 4.0, "end": 9.0, "text": "면담을 통해 면담을 통해 면담을 통해", "no_speech_prob": 0.1, "avg_logprob": -0.4, "compression_ratio": 2.9},
          {"start": 9.0, "end": 11.0, "text": "경계", "no_speech_prob": 0.6, "avg_logprob": -1.0, "compression_ratio": 2.4}
        ]}
        """.utf8)

        let segments = try PickyGroqVerboseJSON.parse(data, offset: 0)

        #expect(segments.map(\.suspect) == [false, true, true, false])
    }

    @Test func anAnswerWithTextButNoSegmentsBecomesOneSegmentOverThePiece() throws {
        let data = Data(#"{"text": " 안녕하세요"}"#.utf8)

        let segments = try PickyGroqVerboseJSON.parse(data, offset: 10, fallbackDuration: 5)

        #expect(segments == [PickyMeetingTranscribedSegment(startMs: 10_000, endMs: 15_000, text: "안녕하세요")])
    }

    @Test func anAnswerThatIsNotJSONFailsWithAReadableError() {
        #expect(throws: PickyMeetingTranscriptionError.self) {
            try PickyGroqVerboseJSON.parse(Data("<html>".utf8), offset: 0)
        }
    }

    // MARK: Request loop

    private final class Script: @unchecked Sendable {
        private let lock = NSLock()
        private var answers: [(status: Int, headers: [String: String], body: Data)]
        private(set) var requests = 0
        private(set) var sleeps: [TimeInterval] = []
        private var clock = Date(timeIntervalSince1970: 1_800_000_000)

        init(_ answers: [(status: Int, headers: [String: String], body: Data)]) { self.answers = answers }

        func next(_ request: URLRequest) -> (Data, URLResponse) {
            lock.lock(); defer { lock.unlock() }
            requests += 1
            let answer = answers.removeFirst()
            let response = HTTPURLResponse(url: request.url!, statusCode: answer.status, httpVersion: nil, headerFields: answer.headers)!
            return (answer.body, response)
        }

        /// Sleeping moves the fake clock, so the loop sees time pass the way it would for real.
        func slept(_ seconds: TimeInterval) {
            lock.lock(); defer { lock.unlock() }
            sleeps.append(seconds)
            clock = clock.addingTimeInterval(seconds)
        }

        var now: Date {
            lock.lock(); defer { lock.unlock() }
            return clock
        }
    }

    private func makeClient(_ script: Script) -> PickyGroqTranscriptionClient {
        PickyGroqTranscriptionClient(
            send: { script.next($0) },
            sleep: { script.slept($0) },
            now: { script.now }
        )
    }

    private func request() -> PickyGroqTranscriptionClient.Request {
        .init(apiKey: "key", baseURL: URL(string: "https://api.groq.com/openai")!, model: "whisper-large-v3-turbo",
              language: "ko", prompt: "서종학", audio: Data([1, 2, 3]), fileName: "meeting.m4a", contentType: "audio/mp4")
    }

    @Test func aRateLimitedRequestWaitsForRetryAfterOrTenSecondsAndThenSucceeds() async throws {
        let script = Script([
            (429, ["retry-after": "30"], Data()),
            (429, [:], Data()),
            (200, [:], verboseJSON),
        ])

        let segments = try await makeClient(script).transcribe(request(), offset: 0, duration: 12.5)

        #expect(segments.count == 3)
        #expect(script.requests == 3)
        // First wait: retry-after (30) beats the 10 s floor. Second: the floor has doubled to 20 s.
        #expect(script.sleeps == [30, 20])
    }

    @Test func anHourlyAudioLimitBecomesAGroqBudgetWaitInsteadOfALongSleep() async {
        let script = Script([(429, ["retry-after": "1800"], Data())])

        await #expect(throws: PickyMeetingTranscriptionError.groqBudget(resumeAt: Date(timeIntervalSince1970: 1_800_000_000 + 1_800))) {
            try await makeClient(script).transcribe(request(), offset: 0, duration: 10)
        }
        #expect(script.sleeps.isEmpty)
    }

    @Test func requestsAreSpacedSoMeetingsStayUnderFivePerMinute() async throws {
        let script = Script([(200, [:], verboseJSON), (200, [:], verboseJSON)])
        let client = makeClient(script)

        _ = try await client.transcribe(request(), offset: 0, duration: 12.5)
        _ = try await client.transcribe(request(), offset: 0, duration: 12.5)

        // The second request follows the first at once, so it waits the whole interval.
        #expect(script.sleeps == [PickyGroqTranscriptionClient.minimumRequestInterval])
    }

    @Test func aRejectedKeyFailsWithoutRetrying() async {
        let script = Script([(401, [:], Data(#"{"error":{"message":"Invalid API Key"}}"#.utf8))])

        await #expect(throws: PickyMeetingTranscriptionError.self) {
            try await makeClient(script).transcribe(request(), offset: 0, duration: 10)
        }
        #expect(script.requests == 1)
    }
}
