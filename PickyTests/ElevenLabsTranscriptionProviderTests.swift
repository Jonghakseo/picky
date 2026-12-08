//
//  ElevenLabsTranscriptionProviderTests.swift
//  PickyTests
//

import AVFoundation
import Foundation
import Testing
@testable import Picky

@Suite("ElevenLabs STT provider")
struct ElevenLabsTranscriptionProviderTests {
    // 1) 미설정 시 isConfigured=false
    @Test func unconfiguredProviderReportsMissingAPIKey() {
        let provider = ElevenLabsTranscriptionProvider(
            configuration: ElevenLabsTranscriptionConfiguration(apiKey: nil)
        )
        #expect(provider.isConfigured == false)
        #expect(provider.unavailableExplanation?.contains("api key") == true)
    }

    // 2) 키 있으면 isConfigured=true
    @Test func configuredProviderIsReady() {
        let provider = ElevenLabsTranscriptionProvider(
            configuration: ElevenLabsTranscriptionConfiguration(apiKey: "el-key")
        )
        #expect(provider.isConfigured == true)
        #expect(provider.unavailableExplanation == nil)
    }

    // 3) displayName
    @Test func displayNameIsElevenLabs() {
        let provider = ElevenLabsTranscriptionProvider(
            configuration: ElevenLabsTranscriptionConfiguration(apiKey: "el-key")
        )
        #expect(provider.displayName == "ElevenLabs Speech to Text")
    }

    // 4) requiresSpeechRecognitionPermission=false
    @Test func doesNotRequireSpeechRecognitionPermission() {
        let provider = ElevenLabsTranscriptionProvider(
            configuration: ElevenLabsTranscriptionConfiguration(apiKey: "el-key")
        )
        #expect(provider.requiresSpeechRecognitionPermission == false)
    }

    // 5) 미설정 + startStreamingSession → notConfigured throw
    @Test func startStreamingSessionThrowsWhenUnconfigured() async {
        let provider = ElevenLabsTranscriptionProvider(
            configuration: ElevenLabsTranscriptionConfiguration(apiKey: nil)
        )
        await #expect(throws: ElevenLabsTranscriptionProviderError.self) {
            _ = try await provider.startStreamingSession(
                hints: BuddyTranscriptionHints(),
                onTranscriptUpdate: { _ in },
                onFinalTranscriptReady: { _ in },
                onError: { _ in }
            )
        }
    }

    // 6) 빈 modelID → default scribe_v2 fallback
    @Test func emptyModelIDFallsBackToDefault() async throws {
        ElevenLabsSTTStubURLProtocol.reset()
        let provider = ElevenLabsTranscriptionProvider(
            configuration: ElevenLabsTranscriptionConfiguration(apiKey: "el-key"),
            modelID: "  ",
            urlSession: ElevenLabsSTTStubURLProtocol.session()
        )
        let finished = AsyncStream<Void>.makeStream()
        let session = try await provider.startStreamingSession(
            hints: BuddyTranscriptionHints(),
            onTranscriptUpdate: { _ in },
            onFinalTranscriptReady: { _ in finished.continuation.finish() },
            onError: { _ in finished.continuation.finish() }
        )
        let format = try #require(AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 16_000, channels: 1, interleaved: false))
        let buffer = try #require(AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 1_600))
        buffer.frameLength = 1_600
        session.appendAudioBuffer(buffer)
        session.requestFinalTranscript()
        for await _ in finished.stream {}

        #expect(ElevenLabsSTTStubURLProtocol.lastBodyText.contains("name=\"model_id\"\r\n\r\nscribe_v2\r\n"))
    }

    // 7) configuration trim
    @Test func configurationTrimsAPIKey() {
        let configuration = ElevenLabsTranscriptionConfiguration(apiKey: "  el-key  ")
        #expect(configuration.apiKey == "el-key")
    }

    // 8) transcriptionURL
    @Test func transcriptionURLIsBaseURLPlusV1Path() {
        let configuration = ElevenLabsTranscriptionConfiguration(apiKey: "el-key")
        #expect(configuration.transcriptionURL().absoluteString == "https://api.elevenlabs.io/v1/speech-to-text")
    }

    // 9) configuredAPIKey throws when missing
    @Test func configuredAPIKeyThrowsWhenMissing() {
        let configuration = ElevenLabsTranscriptionConfiguration(apiKey: nil)
        #expect(throws: ElevenLabsTranscriptionProviderError.self) {
            _ = try configuration.configuredAPIKey()
        }
    }

    // 10) fromEnvironment override
    @Test func fromEnvironmentPrefersExplicitOverride() {
        let configuration = ElevenLabsTranscriptionConfiguration.fromEnvironment(
            apiKeyOverride: "el-explicit",
            environment: ["ELEVENLABS_API_KEY": "el-env"]
        )
        #expect(configuration.apiKey == "el-explicit")
    }

    // 11) fromEnvironment env fallback
    @Test func fromEnvironmentFallsBackToEnvironmentVariable() {
        let configuration = ElevenLabsTranscriptionConfiguration.fromEnvironment(
            apiKeyOverride: nil,
            environment: ["ELEVENLABS_API_KEY": "el-env"]
        )
        #expect(configuration.apiKey == "el-env")
    }

    // 12) Factory: settings.sttProvider == .elevenLabs 이고 key 있으면 ElevenLabs 라우팅
    @Test func factoryRoutesToElevenLabsWhenSelected() {
        var settings = PickySettings.defaults(appSupportRoot: FileManager.default.temporaryDirectory, seedDefaultWorkspace: false)
        settings.sttProvider = .elevenLabs
        let keychain = PickyInMemorySecretStore()
        keychain.setSecret("el-key", for: .elevenLabsSTTAPIKey)

        let provider = BuddyTranscriptionProviderFactory.makeDefaultProvider(
            settings: settings,
            environment: [:],
            secretStore: keychain
        )
        #expect(provider is ElevenLabsTranscriptionProvider)
    }

    // 13) Factory: ENV provider routing no longer overrides the local default
    @Test func envPickySTTProviderNoLongerRoutesToElevenLabsAutomatically() {
        // The factory must not infer a provider from ENV alone — the user's
        // settings.sttProvider is the source of truth. PickySettings.defaults()
        // baselines to .local (Apple Speech).
        let settings = PickySettings.defaults(appSupportRoot: FileManager.default.temporaryDirectory, seedDefaultWorkspace: false)

        let provider = BuddyTranscriptionProviderFactory.makeDefaultProvider(
            settings: settings,
            environment: [
                "PICKY_STT_PROVIDER": "elevenlabs",
                "ELEVENLABS_API_KEY": "el-env"
            ]
        )
        #expect(provider is AppleSpeechTranscriptionProvider)
    }

    // 14) Factory: 키 없어도 ElevenLabs provider 만들고 unavailableExplanation 노출
    @Test func factoryStillRoutesToElevenLabsEvenWithoutKey() {
        var settings = PickySettings.defaults(appSupportRoot: FileManager.default.temporaryDirectory, seedDefaultWorkspace: false)
        settings.sttProvider = .elevenLabs

        let provider = BuddyTranscriptionProviderFactory.makeDefaultProvider(
            settings: settings,
            environment: [:]
        )
        #expect(provider is ElevenLabsTranscriptionProvider)
        #expect(provider.isConfigured == false)
        #expect(provider.unavailableExplanation != nil)
    }

    // 15) Factory: OpenAI/Azure 회귀 보호
    @Test func factoryOpenAIPathStillRoutesToOpenAI() {
        var settings = PickySettings.defaults(appSupportRoot: FileManager.default.temporaryDirectory, seedDefaultWorkspace: false)
        settings.sttProvider = .openai
        let keychain = PickyInMemorySecretStore()
        keychain.setSecret("sk-test", for: .openAISTTAPIKey)

        let provider = BuddyTranscriptionProviderFactory.makeDefaultProvider(
            settings: settings,
            environment: [:],
            secretStore: keychain
        )
        #expect(provider is OpenAITranscriptionProvider)
    }
}

private final class ElevenLabsSTTStubURLProtocol: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var lastBodyText = ""

    static func reset() {
        lastBodyText = ""
    }

    static func session() -> URLSession {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [ElevenLabsSTTStubURLProtocol.self]
        return URLSession(configuration: configuration)
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        Self.lastBodyText = String(decoding: Self.bodyData(of: request), as: UTF8.self)
        let response = HTTPURLResponse(
            url: request.url!,
            statusCode: 200,
            httpVersion: nil,
            headerFields: ["Content-Type": "application/json"]
        )!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(#"{"text":"ok"}"#.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}

    private static func bodyData(of request: URLRequest) -> Data {
        if let body = request.httpBody { return body }
        guard let stream = request.httpBodyStream else { return Data() }
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 4_096)
        while stream.hasBytesAvailable {
            let count = stream.read(&buffer, maxLength: buffer.count)
            guard count > 0 else { break }
            data.append(buffer, count: count)
        }
        return data
    }
}
