//
//  OpenAICompatibleRateLimitTests.swift
//  PickyTests
//
//  Groq dictation goes through the OpenAI provider. A 429 must reach the user as a
//  Groq usage-limit message with the wait, and the latency log must name Groq
//  with the status and the rate-limit headers, without retrying the request.
//

import AVFoundation
import Foundation
import Testing
@testable import Picky

@MainActor
@Suite(.serialized)
struct OpenAICompatibleRateLimitTests {
    private static let groqDailyLimitBody = """
    {"error":{"message":"Rate limit reached for model `whisper-large-v3` in organization `org_01abc` service tier `on_demand` on requests per day (RPD): Limit 100, Used 100, Requested 1. Please try again in 2m59.5s.","type":"requests","code":"rate_limit_exceeded"}}
    """

    private final class LogLines: @unchecked Sendable {
        private let lock = NSLock()
        private var lines: [String] = []
        func append(_ line: String) { lock.lock(); lines.append(line); lock.unlock() }
        var all: [String] { lock.lock(); defer { lock.unlock() }; return lines }
        func line(_ event: String) -> String? { all.first { $0.contains("event=\(event) ") } }
    }

    private func makeBudget() -> PickyGroqAudioBudget {
        let file = FileManager.default.temporaryDirectory
            .appendingPathComponent("OpenAICompatibleRateLimitTests-\(UUID().uuidString)/usage.json")
        return PickyGroqAudioBudget(fileURL: file)
    }

    private func groqDictationError(log: LogLines) async throws -> Error? {
        let provider = GroqTranscriptionProvider(
            preferredLanguage: nil,
            modelName: "whisper-large-v3",
            vocabulary: nil,
            apiKeyProvider: { "gsk_test" },
            urlSession: RateLimitStubURLProtocol.session(),
            audioBudget: makeBudget(),
            latencyLog: { log.append($0) }
        )
        return try await dictationError(provider)
    }

    private func dictationError(_ provider: any BuddyTranscriptionProvider) async throws -> Error? {
        let outcome = AsyncStream<Error?>.makeStream()
        let session = try await provider.startStreamingSession(
            hints: BuddyTranscriptionHints(),
            onTranscriptUpdate: { _ in },
            onFinalTranscriptReady: { _ in outcome.continuation.yield(nil); outcome.continuation.finish() },
            onError: { outcome.continuation.yield($0); outcome.continuation.finish() }
        )
        session.appendAudioBuffer(BuddyTranscriptionAudioTestSupport.toneBuffer(frames: 8_000))
        session.requestFinalTranscript()
        for await error in outcome.stream { return error }
        return nil
    }

    @Test func groqDictationRateLimitTellsTheUserWhenToRetryAndLogsGroq() async throws {
        RateLimitStubURLProtocol.respond(
            status: 429,
            headers: [
                "retry-after": "170",
                "x-ratelimit-limit-requests": "100",
                "x-ratelimit-remaining-requests": "0",
                "x-ratelimit-reset-requests": "2m59.5s",
            ],
            body: Self.groqDailyLimitBody
        )
        let log = LogLines()

        let error = try #require(try await groqDictationError(log: log) as? OpenAIAudioProviderError)

        guard case .rateLimited(let provider, let limit) = error else {
            Issue.record("expected rateLimited, got \(error)")
            return
        }
        #expect(provider == "Groq")
        #expect(limit.kind == .requestsPerDay)
        #expect(limit.retryAfter == 170)
        let message = try #require(error.errorDescription)
        #expect(message == L10n.t("dictation.rateLimited.retryMinutes", "Groq", 3))
        #expect(message.contains("Groq"))
        #expect(!message.contains("OpenAI"))
        #expect(!message.contains("org_01abc"))

        let failed = try #require(log.line("sttRequestFailed"))
        #expect(failed.contains("provider=groq"))
        #expect(failed.contains("status=429"))
        #expect(failed.contains("limit=rpd"))
        #expect(failed.contains("retryAfter=170s"))
        #expect(failed.contains("rateLimit=limit-requests=100,remaining-requests=0,reset-requests=2m59.5s"))
        #expect(log.line("sttRequestStarted")?.contains("provider=groq") == true)
        #expect(!log.all.contains { $0.contains("provider=openai") })
        // A retry would spend more of the same limit.
        #expect(RateLimitStubURLProtocol.requestCount == 1)
    }

    @Test func groqHourlyAudioLimitReadsTheWaitFromTheMessageWhenTheHeaderIsMissing() async throws {
        RateLimitStubURLProtocol.respond(
            status: 429,
            headers: [:],
            body: #"{"error":{"message":"Rate limit reached for model `whisper-large-v3` on seconds of audio per hour (ASH): Limit 7200, Used 7190, Requested 30. Please try again in 6m31.2s.","code":"rate_limit_exceeded"}}"#
        )

        let error = try #require(try await groqDictationError(log: LogLines()) as? OpenAIAudioProviderError)

        guard case .rateLimited(_, let limit) = error else {
            Issue.record("expected rateLimited, got \(error)")
            return
        }
        #expect(limit.kind == .audioSecondsPerHour)
        #expect(abs((limit.retryAfter ?? 0) - 391.2) < 0.01)
        #expect(error.errorDescription == L10n.t("dictation.rateLimited.retryMinutes", "Groq", 7))
    }

    @Test func rateLimitWithoutARetryTimeLeavesTheWaitOut() async throws {
        RateLimitStubURLProtocol.respond(status: 429, headers: [:], body: "")
        let log = LogLines()

        let error = try #require(try await groqDictationError(log: log) as? OpenAIAudioProviderError)

        #expect(error.errorDescription == L10n.t("dictation.rateLimited", "Groq"))
        let failed = try #require(log.line("sttRequestFailed"))
        #expect(failed.contains("status=429 limit=unknown"))
        #expect(!failed.contains("retryAfter="))
    }

    /// A custom OpenAI-compatible server can send any retry value; converting it for the message or the log
    /// must not crash the app.
    @Test(arguments: [
        ("inf", nil as TimeInterval?),
        ("99999999999999999999", 7 * 24 * 3_600), // OpenAICompatibleRateLimit.longestRetryAfter
    ])
    func absurdRetryAfterValuesDoNotCrashDictation(header: String, expected: TimeInterval?) async throws {
        RateLimitStubURLProtocol.respond(status: 429, headers: ["retry-after": header], body: "")
        let log = LogLines()
        let provider = OpenAITranscriptionProvider(
            configuration: OpenAIAudioConfiguration(apiKey: "sk-test", baseURL: URL(string: "https://proxy.example.com")!),
            urlSession: RateLimitStubURLProtocol.session(),
            latencyLog: { log.append($0) }
        )

        let error = try #require(try await dictationError(provider) as? OpenAIAudioProviderError)

        guard case .rateLimited(let name, let limit) = error else {
            Issue.record("expected rateLimited, got \(error)")
            return
        }
        #expect(name == "proxy.example.com")
        #expect(limit.retryAfter == expected)
        #expect(error.errorDescription?.contains("proxy.example.com") == true)
        let failed = try #require(log.line("sttRequestFailed"))
        #expect(failed.contains("provider=openai-compatible"))
        #expect(failed.contains("status=429"))
    }

    @Test func openAIBaseURLWithATrailingSlashIsStillOpenAI() throws {
        let url = try #require(OpenAIAudioConfiguration.parseBaseURLOverride("https://api.openai.com/"))
        #expect(OpenAICompatibleProviderIdentity.forOpenAIBaseURL(url) == .openAI)
    }

    @Test func longWaitsAreGivenInHours() {
        let message = OpenAIAudioProviderError.rateLimitedMessage(provider: "Groq", retryAfter: 3 * 3_600 - 10)
        #expect(message == L10n.t("dictation.rateLimited.retryHours", "Groq", 3))
    }

    @Test func openAIDictationFailureStillNamesOpenAIAndLogsTheStatus() async throws {
        RateLimitStubURLProtocol.respond(status: 500, headers: [:], body: "upstream down")
        let log = LogLines()
        let provider = OpenAITranscriptionProvider(
            configuration: OpenAIAudioConfiguration(apiKey: "sk-test"),
            urlSession: RateLimitStubURLProtocol.session(),
            latencyLog: { log.append($0) }
        )

        let error = try #require(try await dictationError(provider) as? OpenAIAudioProviderError)

        #expect(error.errorDescription == "OpenAI request failed with HTTP 500: upstream down")
        let failed = try #require(log.line("sttRequestFailed"))
        #expect(failed.contains("provider=openai"))
        #expect(failed.contains("status=500"))
    }

    @Test func openAIDictationSuccessStillLogsOpenAI() async throws {
        RateLimitStubURLProtocol.respond(status: 200, headers: ["Content-Type": "application/json"], body: #"{"text":"hello"}"#)
        let log = LogLines()
        let provider = OpenAITranscriptionProvider(
            configuration: OpenAIAudioConfiguration(apiKey: "sk-test"),
            urlSession: RateLimitStubURLProtocol.session(),
            latencyLog: { log.append($0) }
        )

        let error = try await dictationError(provider)

        #expect(error == nil)
        #expect(log.line("sttRequestFinished")?.contains("provider=openai") == true)
    }

    @Test func connectionCheckReportsGroqRateLimit() async {
        RateLimitStubURLProtocol.respond(status: 429, headers: ["retry-after": "5"], body: "")

        let result = await OpenAITranscriptionProvider.checkConnection(
            configuration: OpenAIAudioConfiguration(apiKey: "gsk_test", baseURL: GroqTranscriptionDefaults.baseURL),
            modelName: "whisper-large-v3",
            urlSession: RateLimitStubURLProtocol.session()
        )

        #expect(result == .rateLimited)
    }
}

private final class RateLimitStubURLProtocol: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var status = 200
    nonisolated(unsafe) static var headers: [String: String] = [:]
    nonisolated(unsafe) static var body = ""
    nonisolated(unsafe) static var requestCount = 0

    static func respond(status: Int, headers: [String: String], body: String) {
        self.status = status
        self.headers = headers
        self.body = body
        requestCount = 0
    }

    static func session() -> URLSession {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [RateLimitStubURLProtocol.self]
        return URLSession(configuration: configuration)
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        Self.requestCount += 1
        let response = HTTPURLResponse(url: request.url!, statusCode: Self.status, httpVersion: "HTTP/1.1", headerFields: Self.headers)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(Self.body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}
