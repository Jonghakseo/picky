//
//  BuddyTranscriptionSilenceGuardTests.swift
//  PickyTests
//
//  A push-to-talk press with no speech must not turn into a message the user
//  never said. Whisper answers silence with video outros such as
//  "시청해주셔서 감사합니다.", so the recording is checked before it is sent and the
//  transcript after it comes back.
//

import AVFoundation
import Foundation
import Testing
@testable import Picky

@MainActor
@Suite(.serialized)
struct BuddyTranscriptionSilenceGuardTests {
    private struct Outcome {
        var finalTranscript: String?
        var requestCount: Int
    }

    private func dictateWithGroq(amplitude: Float, seconds: Double = 1.5, modelReply: String) async throws -> Outcome {
        SilenceGuardStubURLProtocol.reset(replyText: modelReply)
        let provider = GroqTranscriptionProvider(
            preferredLanguage: "ko",
            modelName: "whisper-large-v3",
            vocabulary: nil,
            apiKeyProvider: { "gsk_test" },
            urlSession: SilenceGuardStubURLProtocol.session(),
            audioBudget: PickyGroqAudioBudget(
                fileURL: FileManager.default.temporaryDirectory
                    .appendingPathComponent("BuddyTranscriptionSilenceGuardTests-\(UUID().uuidString)/usage.json")
            )
        )
        let finished = AsyncStream<String?>.makeStream()
        let session = try await provider.startStreamingSession(
            hints: BuddyTranscriptionHints(),
            onTranscriptUpdate: { _ in },
            onFinalTranscriptReady: { text in
                finished.continuation.yield(text)
                finished.continuation.finish()
            },
            onError: { _ in finished.continuation.finish() }
        )
        for _ in 0..<Int(seconds * 10) {
            session.appendAudioBuffer(BuddyTranscriptionAudioTestSupport.toneBuffer(frames: 1_600, amplitude: amplitude))
        }
        session.requestFinalTranscript()
        var finalTranscript: String?
        for await text in finished.stream { finalTranscript = text }
        return Outcome(finalTranscript: finalTranscript, requestCount: SilenceGuardStubURLProtocol.requestCount)
    }

    @Test func aPressThatHeardOnlyRoomNoiseIsNotSentAndEndsEmpty() async throws {
        // About -63 dBFS: a quiet room on a built-in microphone.
        let outcome = try await dictateWithGroq(amplitude: 0.001, modelReply: "시청해주셔서 감사합니다.")

        #expect(outcome.requestCount == 0)
        #expect(outcome.finalTranscript == "")
    }

    @Test(arguments: [
        "시청해주셔서 감사합니다.",
        "시청해 주셔서 감사합니다!",
        "시청해주셔서 감사합니다. 시청해주셔서 감사합니다.",
        "구독과 좋아요 부탁드립니다.",
        "구독과 좋아요 그리고 알림설정 부탁드립니다.",
        "MBC 뉴스 이덕영입니다.",
        "Thank you for watching!",
    ])
    func aSilenceOutroFromTheModelBecomesAnEmptyTranscript(modelReply: String) async throws {
        let outcome = try await dictateWithGroq(amplitude: 0.1, modelReply: modelReply)

        #expect(outcome.requestCount == 1)
        #expect(outcome.finalTranscript == "")
    }

    @Test(arguments: [
        "피키, 오늘 일정 알려줘",
        "영상 끝에 시청해주셔서 감사합니다 문구를 넣어 줘",
        "구독 좋아요 버튼 추가 부탁해요",
    ])
    func spokenRequestsAreKept(modelReply: String) async throws {
        let outcome = try await dictateWithGroq(amplitude: 0.1, modelReply: modelReply)

        #expect(outcome.requestCount == 1)
        #expect(outcome.finalTranscript == modelReply)
    }

    /// Azure ends a silent press the way the other providers do, so the meeting conversation and the phone
    /// treat it as "no speech" instead of a failure.
    @Test func aSilentAzurePressEndsWithAnEmptyTranscriptInsteadOfAnError() async throws {
        SilenceGuardStubURLProtocol.reset(replyText: "시청해주셔서 감사합니다.")
        let provider = AzureOpenAITranscriptionProvider(
            configuration: .fromTranscriptionEndpointURL(
                "https://picky-resource.openai.azure.com/openai/deployments/whisper-stt/audio/transcriptions?api-version=2024-02-01",
                apiKey: "test-key"
            ),
            urlSession: SilenceGuardStubURLProtocol.session()
        )
        let finished = AsyncStream<Result<String, Error>>.makeStream()
        let session = try await provider.startStreamingSession(
            hints: BuddyTranscriptionHints(),
            onTranscriptUpdate: { _ in },
            onFinalTranscriptReady: { text in
                finished.continuation.yield(.success(text))
                finished.continuation.finish()
            },
            onError: { error in
                finished.continuation.yield(.failure(error))
                finished.continuation.finish()
            }
        )
        for _ in 0..<15 {
            session.appendAudioBuffer(BuddyTranscriptionAudioTestSupport.toneBuffer(frames: 1_600, amplitude: 0.001))
        }
        session.requestFinalTranscript()
        var outcome: Result<String, Error>?
        for await result in finished.stream { outcome = result }

        #expect(SilenceGuardStubURLProtocol.requestCount == 0)
        #expect((try? outcome?.get()) == "")
    }
}

private final class SilenceGuardStubURLProtocol: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var replyText = ""
    nonisolated(unsafe) static var requestCount = 0

    static func reset(replyText: String) {
        self.replyText = replyText
        requestCount = 0
    }

    static func session() -> URLSession {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [SilenceGuardStubURLProtocol.self]
        return URLSession(configuration: configuration)
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        Self.requestCount += 1
        guard let url = request.url,
              let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil),
              let body = try? JSONSerialization.data(withJSONObject: ["text": Self.replyText]) else { return }
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: body)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}
