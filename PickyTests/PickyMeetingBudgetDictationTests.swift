//
//  PickyMeetingBudgetDictationTests.swift
//  PickyTests
//
//  Dictation and meetings share Groq's limits, so a Groq dictation request that succeeds must show up in the
//  tally meetings check (plan 3.2), and one that fails must not.
//

import AVFoundation
import Foundation
import Testing
@testable import Picky

@Suite(.serialized)
struct PickyMeetingBudgetDictationTests {
    private let now = Date()

    private func makeBudget() -> PickyGroqAudioBudget {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("PickyMeetingBudgetDictationTests-\(UUID().uuidString)/usage.json")
        // A small hourly total makes dictation's share visible in a meeting's allowance.
        return PickyGroqAudioBudget(fileURL: file, limits: .init(totalPerHour: 100))
    }

    private func dictate(seconds: Double, statusCode: Int, budget: PickyGroqAudioBudget, amplitude: Float = 0.1) async throws {
        DictationStubURLProtocol.statusCode = statusCode
        let provider = GroqTranscriptionProvider(
            preferredLanguage: nil,
            modelName: "whisper-large-v3",
            vocabulary: nil,
            apiKeyProvider: { "gsk_test" },
            urlSession: DictationStubURLProtocol.session(),
            audioBudget: budget
        )
        let finished = AsyncStream<Void>.makeStream()
        let session = try await provider.startStreamingSession(
            hints: BuddyTranscriptionHints(),
            onTranscriptUpdate: { _ in },
            onFinalTranscriptReady: { _ in finished.continuation.finish() },
            onError: { _ in finished.continuation.finish() }
        )
        for _ in 0..<Int(seconds * 2) {
            session.appendAudioBuffer(BuddyTranscriptionAudioTestSupport.toneBuffer(frames: 8_000, amplitude: amplitude))
        }
        session.requestFinalTranscript()
        for await _ in finished.stream {}
    }

    @Test func aSuccessfulGroqDictationCountsItsAudioAgainstTheSharedHour() async throws {
        let budget = makeBudget()
        #expect(budget.meetingAllowance(now: now) == .available(seconds: 100))

        try await dictate(seconds: 12, statusCode: 200, budget: budget)

        #expect(budget.meetingAllowance(now: Date()) == .available(seconds: 88))
    }

    @Test func aShortGroqDictationIsBilledTenSeconds() async throws {
        let budget = makeBudget()

        try await dictate(seconds: 2, statusCode: 200, budget: budget)

        #expect(budget.meetingAllowance(now: Date()) == .available(seconds: 90))
    }

    /// A press that caught only room noise is never sent, so Groq never bills it.
    @Test func aSilentGroqDictationCostsNothing() async throws {
        let budget = makeBudget()

        try await dictate(seconds: 12, statusCode: 200, budget: budget, amplitude: 0.001)

        #expect(budget.meetingAllowance(now: Date()) == .available(seconds: 100))
    }

    @Test func aFailedGroqDictationCostsNothing() async throws {
        let budget = makeBudget()

        try await dictate(seconds: 12, statusCode: 500, budget: budget)

        #expect(budget.meetingAllowance(now: Date()) == .available(seconds: 100))
    }
}

private final class DictationStubURLProtocol: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var statusCode = 200

    static func session() -> URLSession {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [DictationStubURLProtocol.self]
        return URLSession(configuration: configuration)
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        guard let url = request.url,
              let response = HTTPURLResponse(url: url, statusCode: Self.statusCode, httpVersion: nil, headerFields: nil) else { return }
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(#"{"text":"ok"}"#.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}
