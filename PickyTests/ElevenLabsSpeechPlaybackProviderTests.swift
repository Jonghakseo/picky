//
//  ElevenLabsSpeechPlaybackProviderTests.swift
//  PickyTests
//

import Foundation
import Testing
@testable import Picky

/// Records the outgoing request and answers with a fixed HTTP error, so the
/// provider finishes without playing audio and no paid call is made.
private final class ElevenLabsRecordingURLProtocol: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var lastRequest: URLRequest?
    nonisolated(unsafe) static var lastBody = Data()
    nonisolated(unsafe) static var holdsResponse = false
    nonisolated(unsafe) static weak var pending: ElevenLabsRecordingURLProtocol?
    nonisolated(unsafe) static var requestCount = 0

    static func reset(holdsResponse: Bool = false) {
        requestCount = 0
        lastRequest = nil
        lastBody = Data()
        self.holdsResponse = holdsResponse
        pending = nil
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        Self.requestCount += 1
        Self.lastRequest = request
        Self.lastBody = request.httpBody ?? Self.readBodyStream(request.httpBodyStream)
        if Self.holdsResponse {
            Self.pending = self
            return
        }
        respondWithError()
    }

    override func stopLoading() {}

    func respondWithError() {
        let response = HTTPURLResponse(url: request.url!, statusCode: 422, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data("{\"detail\":[]}".utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    private static func readBodyStream(_ stream: InputStream?) -> Data {
        guard let stream else { return Data() }
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 4096)
        while stream.hasBytesAvailable {
            let count = stream.read(&buffer, maxLength: buffer.count)
            guard count > 0 else { break }
            data.append(buffer, count: count)
        }
        return data
    }

    static func session() -> URLSession {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [ElevenLabsRecordingURLProtocol.self]
        return URLSession(configuration: configuration)
    }
}

/// Keeps the tests off the real audio output.
@MainActor
private final class SilentPCMPlayer: PickyPCMStreamPlaying {
    func start(sampleRate: Double, onFailure: @escaping () -> Void) {}
    func enqueue(_ samples: Data) {}
    func finishInput(onPlaybackFinished: @escaping () -> Void) { onPlaybackFinished() }
    func stop() {}
}

@MainActor
private func waitForElevenLabsCondition(
    timeout: TimeInterval = 2,
    _ predicate: @escaping @MainActor () -> Bool
) async throws {
    let deadline = Date().addingTimeInterval(timeout)
    while Date() < deadline {
        if predicate() { return }
        try await Task.sleep(nanoseconds: 5_000_000)
    }
    Issue.record("Timed out waiting for ElevenLabs provider condition")
}

@MainActor
private func sendElevenLabsRequest(modelID: String) async throws -> (URLRequest, [String: Any]) {
    ElevenLabsRecordingURLProtocol.reset()
    let provider = ElevenLabsSpeechPlaybackProvider(
        configuration: ElevenLabsSpeechConfiguration(apiKey: "el-test-key", voiceID: "voice-ko", modelID: modelID),
        urlSession: ElevenLabsRecordingURLProtocol.session(),
        makePlayer: { SilentPCMPlayer() }
    )
    var finished: Bool?
    #expect(provider.speak("안녕하세요, 피키입니다.") { finished = $0 })
    try await waitForElevenLabsCondition { finished != nil }
    #expect(finished == false)
    let request = try #require(ElevenLabsRecordingURLProtocol.lastRequest)
    let body = try #require(
        JSONSerialization.jsonObject(with: ElevenLabsRecordingURLProtocol.lastBody) as? [String: Any]
    )
    return (request, body)
}

@Suite("ElevenLabs TTS provider", .serialized)
struct ElevenLabsSpeechPlaybackProviderTests {
    @MainActor
    @Test func elevenV4StreamsThroughTextToDialogueWithSingleVoiceInput() async throws {
        let (request, body) = try await sendElevenLabsRequest(modelID: " eleven_v4 ")

        #expect(request.httpMethod == "POST")
        #expect(request.url?.path == "/v1/text-to-dialogue/stream")
        #expect(request.url?.query == "output_format=pcm_24000")
        #expect(request.value(forHTTPHeaderField: "xi-api-key") == "el-test-key")
        #expect(body["model_id"] as? String == "eleven_v4")
        #expect(body["text"] == nil)
        let inputs = try #require(body["inputs"] as? [[String: String]])
        #expect(inputs == [["text": "안녕하세요, 피키입니다.", "voice_id": "voice-ko"]])
    }

    @MainActor
    @Test func otherModelsStreamThroughTextToSpeechEndpoint() async throws {
        for modelID in ["eleven_multilingual_v2", "eleven_v3", "eleven_flash_v2_5"] {
            let (request, body) = try await sendElevenLabsRequest(modelID: modelID)

            #expect(request.url?.path == "/v1/text-to-speech/voice-ko/stream")
            #expect(body["text"] as? String == "안녕하세요, 피키입니다.")
            #expect(body["model_id"] as? String == modelID)
            #expect(body["inputs"] == nil)
        }
    }

    @MainActor
    @Test func supportsIncrementalPlaybackSoNarrationStreamsPerSentence() {
        let provider = ElevenLabsSpeechPlaybackProvider(
            configuration: ElevenLabsSpeechConfiguration(apiKey: "el-test-key", voiceID: "voice-ko", modelID: "eleven_flash_v2_5")
        )
        #expect(provider.supportsIncrementalPlayback)
        #expect(PickyFallbackSpeechPlaybackProvider(primary: provider, fallback: PickySystemSpeechPlaybackProvider()).supportsIncrementalPlayback)
    }

    @MainActor
    @Test func prefetchFailedByTheServerIsRequestedAgainWhenTheSentenceIsSpoken() async throws {
        for modelID in ["eleven_flash_v2_5", "eleven_v4"] {
            ElevenLabsRecordingURLProtocol.reset()
            let provider = ElevenLabsSpeechPlaybackProvider(
                configuration: ElevenLabsSpeechConfiguration(apiKey: "el-test-key", voiceID: "voice-ko", modelID: modelID),
                urlSession: ElevenLabsRecordingURLProtocol.session(),
                makePlayer: { SilentPCMPlayer() }
            )

            provider.prefetch("다음 문장")
            try await waitForElevenLabsCondition { ElevenLabsRecordingURLProtocol.requestCount == 1 }

            var completions: [Bool] = []
            #expect(provider.speak("다음 문장") { completions.append($0) })
            try await waitForElevenLabsCondition { completions.count == 1 }

            // The prefetch got an HTTP error, so speak() asks again instead of reusing the failure.
            // Reuse of a successful download is covered in PickyStreamingSpeechPlaybackTests.
            #expect(ElevenLabsRecordingURLProtocol.requestCount == 2)
            #expect(completions == [false])
        }
    }

    @MainActor
    @Test func stoppingDuringDialogueRequestSuppressesCompletion() async throws {
        ElevenLabsRecordingURLProtocol.reset(holdsResponse: true)
        let provider = ElevenLabsSpeechPlaybackProvider(
            configuration: ElevenLabsSpeechConfiguration(apiKey: "el-test-key", voiceID: "voice-ko", modelID: "eleven_v4"),
            urlSession: ElevenLabsRecordingURLProtocol.session(),
            makePlayer: { SilentPCMPlayer() }
        )
        var finishCalls = 0
        #expect(provider.speak("긴 답변") { _ in finishCalls += 1 })
        try await waitForElevenLabsCondition { ElevenLabsRecordingURLProtocol.pending != nil }

        provider.stopSpeaking()
        #expect(provider.isSpeaking == false)
        ElevenLabsRecordingURLProtocol.pending?.respondWithError()
        try await Task.sleep(nanoseconds: 100_000_000)

        #expect(finishCalls == 0)
        #expect(provider.isSpeaking == false)
    }

    @Test func configurationRequiresAPIKeyAndVoiceID() {
        let configuration = ElevenLabsSpeechConfiguration(apiKey: nil, voiceID: nil)

        #expect(configuration.isConfigured == false)
        #expect(configuration.missingConfigurationExplanation?.contains("API key") == true)
        #expect(configuration.missingConfigurationExplanation?.contains("voice ID") == true)
    }

    @Test func factoryUsesPersistedTTSSettings() {
        var settings = PickySettings.defaults(appSupportRoot: FileManager.default.temporaryDirectory, seedDefaultWorkspace: false)
        settings.elevenLabsTTSVoiceID = " voice-123 "
        settings.elevenLabsTTSModel = " eleven_flash_v2_5 "
        settings.elevenLabsTTSOutputFormat = " pcm_24000 "
        settings.elevenLabsTTSBaseURL = " https://api.elevenlabs.io "
        let keychain = PickyInMemorySecretStore()
        keychain.setSecret(" el-tts-key ", for: .elevenLabsTTSAPIKey)

        let configuration = PickySpeechPlaybackProviderFactory.makeElevenLabsTTSConfiguration(
            settings: settings,
            environment: [:],
            secretStore: keychain
        )

        #expect(configuration.apiKey == "el-tts-key")
        #expect(configuration.voiceID == "voice-123")
        #expect(configuration.modelID == "eleven_flash_v2_5")
        #expect(configuration.outputFormat == "pcm_24000")
        #expect(configuration.baseURL.absoluteString == "https://api.elevenlabs.io")
    }

    @Test func factoryDefaultsBlankModelAndVoiceToV4AndKyung() {
        let settings = PickySettings.defaults(appSupportRoot: FileManager.default.temporaryDirectory, seedDefaultWorkspace: false)
        let keychain = PickyInMemorySecretStore()
        keychain.setSecret("el-tts-key", for: .elevenLabsTTSAPIKey)

        let configuration = PickySpeechPlaybackProviderFactory.makeElevenLabsTTSConfiguration(
            settings: settings,
            environment: [:],
            secretStore: keychain
        )

        #expect(configuration.isConfigured)
        #expect(configuration.modelID == "eleven_flash_v2_5")
        #expect(configuration.voiceID == "JQaWvPoEUkcuOTfxFYpJ")
        #expect(configuration.endpoint == .textToSpeech)
    }

    @Test func factoryFallsBackToSTTKeyWhenTTSKeyEmpty() {
        var settings = PickySettings.defaults(appSupportRoot: FileManager.default.temporaryDirectory, seedDefaultWorkspace: false)
        settings.elevenLabsTTSVoiceID = "voice-123"
        let keychain = PickyInMemorySecretStore()
        keychain.setSecret(" el-shared-key ", for: .elevenLabsSTTAPIKey)

        let configuration = PickySpeechPlaybackProviderFactory.makeElevenLabsTTSConfiguration(
            settings: settings,
            environment: [:],
            secretStore: keychain
        )

        #expect(configuration.apiKey == "el-shared-key")
        #expect(configuration.voiceID == "voice-123")
    }

    @MainActor
    @Test func factoryRoutesToElevenLabsWhenSelected() throws {
        var settings = PickySettings.defaults(appSupportRoot: FileManager.default.temporaryDirectory, seedDefaultWorkspace: false)
        settings.ttsProvider = .elevenLabs
        settings.elevenLabsTTSVoiceID = "voice-123"
        let keychain = PickyInMemorySecretStore()
        keychain.setSecret("el-tts-key", for: .elevenLabsTTSAPIKey)

        let provider = PickySpeechPlaybackProviderFactory.makeDefaultProvider(
            settings: settings,
            environment: [:],
            secretStore: keychain
        )

        let wrapper = try #require(provider as? PickyFallbackSpeechPlaybackProvider)
        #expect(wrapper.primary is ElevenLabsSpeechPlaybackProvider)
        #expect(wrapper.fallback is PickySystemSpeechPlaybackProvider)
    }
}
