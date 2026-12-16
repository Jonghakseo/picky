//
//  PickyStreamingSpeechPlaybackTests.swift
//  PickyTests
//
//  Streamed TTS playback through the real providers, with only the network
//  (URLProtocol) and the audio output (fake PCM player) replaced.
//

import Foundation
import Testing
@testable import Picky

/// Answers every request with the configured chunks, then finishes or fails.
private final class StreamingTTSURLProtocol: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var statusCode = 200
    nonisolated(unsafe) static var chunks: [Data] = []
    nonisolated(unsafe) static var failsAfterChunks = false
    nonisolated(unsafe) static var holdsResponse = false
    /// Sends the response and chunks, then leaves the stream open until the
    /// test calls `end()`, so a cut-off can follow audio the reader consumed.
    nonisolated(unsafe) static var holdsEnd = false
    nonisolated(unsafe) static weak var pending: StreamingTTSURLProtocol?
    // URLSession publishes a held request only after recording its body and open count.
    private static let heldLock = NSLock()
    nonisolated(unsafe) private static var held: [StreamingTTSURLProtocol] = []
    static var heldCount: Int { heldLock.withLock { held.count } }
    nonisolated(unsafe) static var requests: [URLRequest] = []
    nonisolated(unsafe) static var bodies: [Data] = []
    /// Per-request status codes, consumed in order; `statusCode` afterwards.
    nonisolated(unsafe) static var statusSequence: [Int] = []
    nonisolated(unsafe) static var openCount = 0
    nonisolated(unsafe) static var maxOpenCount = 0
    private var isOpen = false
    private var assignedStatusCode = 200

    static func reset(statusCode: Int = 200, statusSequence: [Int] = [], chunks: [Data] = [], failsAfterChunks: Bool = false, holdsResponse: Bool = false, holdsEnd: Bool = false) {
        self.statusCode = statusCode
        self.statusSequence = statusSequence
        self.chunks = chunks
        self.failsAfterChunks = failsAfterChunks
        self.holdsResponse = holdsResponse
        self.holdsEnd = holdsEnd
        pending = nil
        heldLock.withLock { held = [] }
        requests = []
        bodies = []
        openCount = 0
        maxOpenCount = 0
    }

    /// Free just one slot, leaving the first sentence in flight while prefetches finish.
    static func releaseLatest() {
        let request = heldLock.withLock { held.popLast() }
        request?.respond()
    }

    /// Sentences sent so far, decoded from the request bodies.
    static func sentTexts() -> [String] {
        bodies.compactMap { body in
            guard let json = try? JSONSerialization.jsonObject(with: body) as? [String: Any] else { return nil }
            // text-to-speech sends `text`; text-to-dialogue (eleven_v4) sends `inputs[].text`.
            if let text = json["text"] as? String { return text }
            return ((json["inputs"] as? [[String: Any]])?.first?["text"]) as? String
        }
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        Self.requests.append(request)
        Self.bodies.append(request.httpBody ?? Self.read(request.httpBodyStream))
        assignedStatusCode = Self.statusSequence.isEmpty ? Self.statusCode : Self.statusSequence.removeFirst()
        isOpen = true
        Self.openCount += 1
        Self.maxOpenCount = max(Self.maxOpenCount, Self.openCount)
        if Self.holdsResponse {
            Self.pending = self
            Self.heldLock.withLock { Self.held.append(self) }
            return
        }
        respond()
    }

    override func stopLoading() {
        close()
    }

    private func close() {
        guard isOpen else { return }
        isOpen = false
        Self.openCount -= 1
    }

    func respond() {
        let response = HTTPURLResponse(url: request.url!, statusCode: assignedStatusCode, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        for chunk in Self.chunks {
            client?.urlProtocol(self, didLoad: chunk)
        }
        if Self.holdsEnd {
            Self.pending = self
            return
        }
        end()
    }

    func end() {
        close()
        if Self.failsAfterChunks {
            client?.urlProtocol(self, didFailWithError: URLError(.networkConnectionLost))
        } else {
            client?.urlProtocolDidFinishLoading(self)
        }
    }

    private static func read(_ stream: InputStream?) -> Data {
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
        configuration.protocolClasses = [StreamingTTSURLProtocol.self]
        return URLSession(configuration: configuration)
    }
}

@MainActor
private final class FakePCMStreamPlayer: PickyPCMStreamPlaying {
    var sampleRates: [Double] = []
    var enqueued: [Data] = []
    var stopCount = 0
    /// When false, playback "ends" only when the test calls `finishPlayback()`.
    var finishesImmediately = true
    private var onPlaybackFinished: (() -> Void)?

    var playedBytes: Data { enqueued.reduce(Data(), +) }
    var inputFinished = false

    var failsToStart = false

    func start(sampleRate: Double, onFailure: @escaping () -> Void) {
        sampleRates.append(sampleRate)
        inputFinished = false
        if failsToStart { onFailure() }
    }

    func enqueue(_ samples: Data) {
        enqueued.append(samples)
    }

    func finishInput(onPlaybackFinished: @escaping () -> Void) {
        inputFinished = true
        if finishesImmediately {
            onPlaybackFinished()
        } else {
            self.onPlaybackFinished = onPlaybackFinished
        }
    }

    func stop() {
        stopCount += 1
        onPlaybackFinished = nil
    }

    func finishPlayback() {
        let callback = onPlaybackFinished
        onPlaybackFinished = nil
        callback?()
    }
}

/// Fallback stand-in that only records whether it was asked to speak.
@MainActor
private final class RecordingFallbackProvider: PickySpeechPlaybackProvider {
    let displayName = "Recording fallback"
    let supportsIncrementalPlayback = true
    private(set) var spoken: [String] = []
    var isSpeaking: Bool { false }

    func speak(_ utterance: String, onFinish: @escaping (Bool) -> Void) -> Bool {
        spoken.append(utterance)
        onFinish(true)
        return true
    }

    func stopSpeaking() {}
}

@MainActor
private final class FakeOutputSilenceDetector: PickyAudioOutputSilenceDetecting {
    var silenced = false
    func isOutputSilenced() -> Bool { silenced }
}

/// Stands in for the muted timing provider so tests need not wait seconds.
@MainActor
private final class InstantSilentProvider: PickySpeechPlaybackProvider {
    let displayName = "Silent"
    private(set) var spoken: [String] = []
    var isSpeaking: Bool { false }

    func speak(_ utterance: String, onFinish: @escaping (Bool) -> Void) -> Bool {
        spoken.append(utterance)
        onFinish(true)
        return true
    }

    func stopSpeaking() {}
}

@MainActor
private func waitForStreamingCondition(
    timeout: TimeInterval = 2,
    _ predicate: @escaping @MainActor () -> Bool
) async throws {
    let deadline = Date().addingTimeInterval(timeout)
    while Date() < deadline {
        if predicate() { return }
        try await Task.sleep(nanoseconds: 5_000_000)
    }
    Issue.record("Timed out waiting for streaming TTS condition")
}

@MainActor
private func makeElevenLabsProvider(player: FakePCMStreamPlayer, outputFormat: String = "mp3_44100_128") -> ElevenLabsSpeechPlaybackProvider {
    ElevenLabsSpeechPlaybackProvider(
        configuration: ElevenLabsSpeechConfiguration(apiKey: "el-test-key", voiceID: "voice-ko", outputFormat: outputFormat),
        urlSession: StreamingTTSURLProtocol.session(),
        makePlayer: { player }
    )
}

private func pcmBytes(_ count: Int, offset: UInt8 = 0) -> Data {
    Data((0..<count).map { UInt8(truncatingIfNeeded: $0) &+ offset })
}

@Suite("Streaming TTS playback", .serialized)
struct PickyStreamingSpeechPlaybackTests {
    @MainActor
    @Test func playsEveryStreamedByteInOrderAndFinishesAfterPlayback() async throws {
        // Odd chunk sizes split 16-bit samples across chunks.
        let first = pcmBytes(3_001)
        let second = pcmBytes(1_999, offset: 7)
        StreamingTTSURLProtocol.reset(chunks: [first, second])
        let player = FakePCMStreamPlayer()
        player.finishesImmediately = false
        let provider = makeElevenLabsProvider(player: player)

        var completions: [Bool] = []
        #expect(provider.speak("첫 문장입니다.") { completions.append($0) })
        try await waitForStreamingCondition { player.inputFinished }

        #expect(player.sampleRates == [24_000])
        #expect(player.playedBytes == first + second)
        #expect(player.enqueued.allSatisfy { $0.count % 2 == 0 })
        // Still audible: the download ended but playback has not.
        #expect(completions.isEmpty)
        #expect(provider.isSpeaking)

        player.finishPlayback()
        #expect(completions == [true])
        #expect(provider.isSpeaking == false)
    }

    @MainActor
    @Test func firstSoundIsReportedOncePerSpokenSentenceThroughTheFallbackWrapper() async throws {
        StreamingTTSURLProtocol.reset(chunks: [pcmBytes(3_001), pcmBytes(1_999, offset: 7)])
        let player = FakePCMStreamPlayer()
        player.finishesImmediately = false
        let wrapper = PickyFallbackSpeechPlaybackProvider(primary: makeElevenLabsProvider(player: player), fallback: RecordingFallbackProvider())
        var milestones: [PickySpeechPlaybackMilestone] = []
        wrapper.setPlaybackMilestoneHandler { milestones.append($0) }

        #expect(wrapper.speak("첫 소리를 잽니다.") { _ in })
        try await waitForStreamingCondition { player.inputFinished }

        // Several chunks, one first sound, reported while the sentence is still playing.
        #expect(milestones == [PickySpeechPlaybackMilestone(kind: .audioStarted, provider: "elevenlabs")])
        player.finishPlayback()
    }

    @MainActor
    @Test func failureBeforeAnyAudioLetsTheFallbackSpeakTheSentence() async throws {
        StreamingTTSURLProtocol.reset(statusCode: 401, chunks: [Data("{\"detail\":\"invalid key\"}".utf8)])
        let player = FakePCMStreamPlayer()
        let fallback = RecordingFallbackProvider()
        let wrapper = PickyFallbackSpeechPlaybackProvider(primary: makeElevenLabsProvider(player: player), fallback: fallback)

        var completions: [Bool] = []
        #expect(wrapper.speak("안녕하세요.") { completions.append($0) })
        try await waitForStreamingCondition { completions.count == 1 }

        #expect(fallback.spoken == ["안녕하세요."])
        #expect(player.enqueued.isEmpty)
        #expect(completions == [true])
    }

    @MainActor
    @Test func audioOutputThatCannotStartLetsTheFallbackSpeakTheSentence() async throws {
        StreamingTTSURLProtocol.reset(chunks: [pcmBytes(4_800)])
        let player = FakePCMStreamPlayer()
        player.failsToStart = true
        let fallback = RecordingFallbackProvider()
        let wrapper = PickyFallbackSpeechPlaybackProvider(primary: makeElevenLabsProvider(player: player), fallback: fallback)

        var completions: [Bool] = []
        #expect(wrapper.speak("출력 장치가 없어요.") { completions.append($0) })
        try await waitForStreamingCondition { completions.count == 1 }

        #expect(fallback.spoken == ["출력 장치가 없어요."])
        #expect(completions == [true])
    }

    @MainActor
    @Test func streamCutOffAfterAudioStartedPlaysWhatArrivedWithoutRepeatingInTheFallback() async throws {
        let partial = pcmBytes(4_800)
        StreamingTTSURLProtocol.reset(chunks: [partial], failsAfterChunks: true, holdsEnd: true)
        let player = FakePCMStreamPlayer()
        let fallback = RecordingFallbackProvider()
        let wrapper = PickyFallbackSpeechPlaybackProvider(primary: makeElevenLabsProvider(player: player), fallback: fallback)

        var completions: [Bool] = []
        #expect(wrapper.speak("긴 문장이 중간에 끊깁니다.") { completions.append($0) })
        // Cut the connection only once the audio reached the player. Failing in
        // the same breath as the data let URLSession's byte stream throw before
        // yielding the buffered bytes, so nothing had started playing yet.
        try await waitForStreamingCondition { player.playedBytes.count == partial.count }
        StreamingTTSURLProtocol.pending?.end()
        try await waitForStreamingCondition { completions.count == 1 }

        #expect(player.playedBytes == partial)
        #expect(fallback.spoken.isEmpty)
        #expect(completions == [true])
    }

    @MainActor
    @Test func stopDuringStreamSilencesPlaybackWithoutCompletion() async throws {
        StreamingTTSURLProtocol.reset(chunks: [pcmBytes(4_800)], holdsResponse: true)
        let player = FakePCMStreamPlayer()
        let provider = makeElevenLabsProvider(player: player)

        var completions: [Bool] = []
        #expect(provider.speak("멈출 문장") { completions.append($0) })
        try await waitForStreamingCondition { StreamingTTSURLProtocol.pending != nil }
        let stopsBefore = player.stopCount

        provider.stopSpeaking()
        StreamingTTSURLProtocol.pending?.respond()
        try await Task.sleep(nanoseconds: 100_000_000)

        #expect(player.stopCount > stopsBefore)
        #expect(player.enqueued.isEmpty)
        #expect(completions.isEmpty)
        #expect(provider.isSpeaking == false)
    }

    @MainActor
    @Test func prefetchedSentencePlaysFromItsDownloadWithoutASecondRequest() async throws {
        let audio = pcmBytes(4_800)
        StreamingTTSURLProtocol.reset(chunks: [audio])
        let player = FakePCMStreamPlayer()
        let provider = makeElevenLabsProvider(player: player)

        provider.prefetch("다음 문장")
        try await waitForStreamingCondition { StreamingTTSURLProtocol.requests.count == 1 }
        // Let the prefetch finish downloading before anyone listens to it.
        try await Task.sleep(nanoseconds: 50_000_000)

        var completions: [Bool] = []
        #expect(provider.speak("다음 문장") { completions.append($0) })
        try await waitForStreamingCondition { completions.count == 1 }

        #expect(StreamingTTSURLProtocol.requests.count == 1)
        #expect(player.playedBytes == audio)
        #expect(completions == [true])
    }

    @MainActor
    @Test func longReplyKeepsAtMostTwoRequestsOpenAndPrefetchesInReplyOrder() async throws {
        // A long reply queues every sentence while the first one plays. Sending
        // them all at once exceeded the account's concurrency limit and the
        // provider answered the next sentences with instant 429s.
        let audio = pcmBytes(4_800)
        StreamingTTSURLProtocol.reset(chunks: [audio], holdsResponse: true)
        let player = FakePCMStreamPlayer()
        let provider = makeElevenLabsProvider(player: player)
        let sentences = (1...6).map { "\($0)번째 문장입니다." }

        var completions: [Bool] = []
        #expect(provider.speak(sentences[0]) { completions.append($0) })
        // Concurrent URLSession tasks can reach startLoading in either order. Hold the
        // spoken request first, then observe the queue through a single free slot.
        try await waitForStreamingCondition { StreamingTTSURLProtocol.heldCount == 1 }
        for sentence in sentences.dropFirst() { provider.prefetch(sentence) }
        for count in 2...sentences.count {
            try await waitForStreamingCondition { StreamingTTSURLProtocol.heldCount == 2 }
            try #require(StreamingTTSURLProtocol.heldCount == 2)
            #expect(StreamingTTSURLProtocol.sentTexts() == Array(sentences.prefix(count)))
            StreamingTTSURLProtocol.releaseLatest()
        }
        StreamingTTSURLProtocol.releaseLatest()
        try await waitForStreamingCondition { completions.count == 1 }

        for sentence in sentences.dropFirst() {
            let finished = completions.count
            #expect(provider.speak(sentence) { completions.append($0) })
            try await waitForStreamingCondition { completions.count == finished + 1 }
        }

        #expect(StreamingTTSURLProtocol.sentTexts() == sentences)
        #expect(StreamingTTSURLProtocol.maxOpenCount <= 2)
        #expect(completions == Array(repeating: true, count: sentences.count))
        #expect(player.playedBytes == Data(Array(repeating: audio, count: sentences.count).joined()))
    }

    @MainActor
    @Test func rateLimitedSentenceIsRetriedInsteadOfFallingBack() async throws {
        let audio = pcmBytes(4_800)
        StreamingTTSURLProtocol.reset(
            statusSequence: [429],
            chunks: [audio]
        )
        let player = FakePCMStreamPlayer()
        let fallback = RecordingFallbackProvider()
        let wrapper = PickyFallbackSpeechPlaybackProvider(primary: makeElevenLabsProvider(player: player), fallback: fallback)

        var completions: [Bool] = []
        #expect(wrapper.speak("잠시 붐비는 중") { completions.append($0) })
        try await waitForStreamingCondition(timeout: 4) { completions.count == 1 }

        #expect(StreamingTTSURLProtocol.requests.count == 2)
        #expect(fallback.spoken.isEmpty)
        #expect(player.playedBytes == audio)
        #expect(completions == [true])
    }

    @MainActor
    @Test func failedPrefetchIsRequestedAgainWhenItsSentenceIsSpoken() async throws {
        let audio = pcmBytes(4_800)
        StreamingTTSURLProtocol.reset(statusSequence: [500], chunks: [audio])
        let player = FakePCMStreamPlayer()
        let fallback = RecordingFallbackProvider()
        let wrapper = PickyFallbackSpeechPlaybackProvider(primary: makeElevenLabsProvider(player: player), fallback: fallback)

        wrapper.prefetch("다음 문장")
        try await waitForStreamingCondition { StreamingTTSURLProtocol.requests.count == 1 }
        // Let the prefetch fail before its sentence comes up.
        try await Task.sleep(nanoseconds: 100_000_000)

        var completions: [Bool] = []
        #expect(wrapper.speak("다음 문장") { completions.append($0) })
        try await waitForStreamingCondition { completions.count == 1 }

        #expect(StreamingTTSURLProtocol.requests.count == 2)
        #expect(fallback.spoken.isEmpty)
        #expect(player.playedBytes == audio)
        #expect(completions == [true])
    }

    @MainActor
    @Test func elevenLabsHonorsAPCMOutputFormatAndStreamsOtherwiseAt24kHz() async throws {
        for (outputFormat, expectedRate) in [("pcm_16000", 16_000), ("mp3_44100_192", 24_000), ("pcm_11025", 24_000)] {
            StreamingTTSURLProtocol.reset(chunks: [pcmBytes(480)])
            let player = FakePCMStreamPlayer()
            let provider = makeElevenLabsProvider(player: player, outputFormat: outputFormat)

            var completions: [Bool] = []
            #expect(provider.speak("형식 확인") { completions.append($0) })
            try await waitForStreamingCondition { completions.count == 1 }

            let request = try #require(StreamingTTSURLProtocol.requests.first)
            #expect(request.url?.query == "output_format=pcm_\(expectedRate)")
            #expect(player.sampleRates == [Double(expectedRate)])
        }
    }

    @MainActor
    @Test func openAIStreamsPCMPerSentence() async throws {
        StreamingTTSURLProtocol.reset(chunks: [pcmBytes(480)])
        let player = FakePCMStreamPlayer()
        let provider = OpenAISpeechPlaybackProvider(
            configuration: OpenAIAudioConfiguration(apiKey: "sk-test"),
            urlSession: StreamingTTSURLProtocol.session(),
            voice: "coral",
            instructions: "차분하게",
            makePlayer: { player }
        )
        #expect(provider.supportsIncrementalPlayback)
        #expect(PickyFallbackSpeechPlaybackProvider(primary: provider, fallback: PickySystemSpeechPlaybackProvider()).supportsIncrementalPlayback)

        var completions: [Bool] = []
        #expect(provider.speak("오픈에이아이 문장") { completions.append($0) })
        try await waitForStreamingCondition { completions.count == 1 }

        let request = try #require(StreamingTTSURLProtocol.requests.first)
        #expect(request.url?.path == "/v1/audio/speech")
        #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer sk-test")
        let body = try #require(JSONSerialization.jsonObject(with: StreamingTTSURLProtocol.bodies[0]) as? [String: String])
        #expect(body["response_format"] == "pcm")
        #expect(body["input"] == "오픈에이아이 문장")
        #expect(body["voice"] == "coral")
        #expect(body["instructions"] == "차분하게")
        #expect(player.sampleRates == [24_000])
        #expect(completions == [true])
    }

    @MainActor
    @Test func azureOpenAIStreamsPCMPerSentence() async throws {
        StreamingTTSURLProtocol.reset(chunks: [pcmBytes(480)])
        let player = FakePCMStreamPlayer()
        let provider = AzureOpenAISpeechPlaybackProvider(
            configuration: AzureOpenAIAudioConfiguration(
                endpoint: URL(string: "https://example.openai.azure.com"),
                apiKey: "azure-key",
                deploymentName: "tts-deploy",
                apiVersion: AzureOpenAISpeechPlaybackProvider.defaultAPIVersion
            ),
            urlSession: StreamingTTSURLProtocol.session(),
            voice: "nova",
            makePlayer: { player }
        )
        #expect(provider.supportsIncrementalPlayback)

        provider.prefetch("애저 문장")
        try await waitForStreamingCondition { StreamingTTSURLProtocol.requests.count == 1 }
        var completions: [Bool] = []
        #expect(provider.speak("애저 문장") { completions.append($0) })
        try await waitForStreamingCondition { completions.count == 1 }

        #expect(StreamingTTSURLProtocol.requests.count == 1)
        let request = try #require(StreamingTTSURLProtocol.requests.first)
        #expect(request.url?.path == "/openai/deployments/tts-deploy/audio/speech")
        #expect(request.value(forHTTPHeaderField: "api-key") == "azure-key")
        let body = try #require(JSONSerialization.jsonObject(with: StreamingTTSURLProtocol.bodies[0]) as? [String: String])
        #expect(body["response_format"] == "pcm")
        #expect(body["model"] == "tts-deploy")
        #expect(completions == [true])
    }

    @MainActor
    @Test func mutedOutputSendsNoPaidRequestAndStillFinishesEachSentence() async throws {
        StreamingTTSURLProtocol.reset(chunks: [pcmBytes(480)])
        let player = FakePCMStreamPlayer()
        let detector = FakeOutputSilenceDetector()
        detector.silenced = true
        let silent = InstantSilentProvider()
        let gate = PickyOutputSilenceGatedSpeechPlaybackProvider(
            paid: makeElevenLabsProvider(player: player),
            silent: silent,
            detector: detector
        )
        let fallback = RecordingFallbackProvider()
        let wrapper = PickyFallbackSpeechPlaybackProvider(primary: gate, fallback: fallback)
        #expect(wrapper.supportsIncrementalPlayback)

        var completions: [Bool] = []
        wrapper.prefetch("두 번째 문장")
        #expect(wrapper.speak("첫 문장") { completions.append($0) })
        try await waitForStreamingCondition { completions.count == 1 }
        try await Task.sleep(nanoseconds: 50_000_000)

        #expect(StreamingTTSURLProtocol.requests.isEmpty)
        #expect(silent.spoken == ["첫 문장"])
        #expect(fallback.spoken.isEmpty)
        #expect(completions == [true])

        // Turning the volume back up makes the next sentence audible again.
        detector.silenced = false
        #expect(wrapper.speak("두 번째 문장") { completions.append($0) })
        try await waitForStreamingCondition { completions.count == 2 }

        #expect(StreamingTTSURLProtocol.requests.count == 1)
        #expect(silent.spoken == ["첫 문장"])
        #expect(player.playedBytes == pcmBytes(480))
        #expect(completions == [true, true])
        #expect(fallback.spoken.isEmpty)
    }

    @MainActor
    @Test func audibleOutputPrefetchesThroughTheGateAndSpeakReusesIt() async throws {
        let audio = pcmBytes(4_800)
        StreamingTTSURLProtocol.reset(chunks: [audio])
        let player = FakePCMStreamPlayer()
        let gate = PickyOutputSilenceGatedSpeechPlaybackProvider(
            paid: makeElevenLabsProvider(player: player),
            silent: InstantSilentProvider(),
            detector: FakeOutputSilenceDetector()
        )

        gate.prefetch("다음 문장")
        try await waitForStreamingCondition { StreamingTTSURLProtocol.requests.count == 1 }
        // Let the prefetch finish downloading before anyone listens to it.
        try await Task.sleep(nanoseconds: 50_000_000)

        var completions: [Bool] = []
        #expect(gate.speak("다음 문장") { completions.append($0) })
        try await waitForStreamingCondition { completions.count == 1 }

        #expect(StreamingTTSURLProtocol.requests.count == 1)
        #expect(player.playedBytes == audio)
        #expect(completions == [true])
    }

    @MainActor
    @Test func mutedSentenceCountsAsSpeakingUntilStoppedSoPlaybackPollingWaitsForIt() async throws {
        StreamingTTSURLProtocol.reset(chunks: [pcmBytes(480)])
        let detector = FakeOutputSilenceDetector()
        detector.silenced = true
        let gate = PickyOutputSilenceGatedSpeechPlaybackProvider(
            paid: makeElevenLabsProvider(player: FakePCMStreamPlayer()),
            detector: detector
        )

        #expect(gate.speak("조용한 문장") { _ in })
        #expect(gate.isSpeaking)

        gate.stopSpeaking()
        #expect(!gate.isSpeaking)
        #expect(StreamingTTSURLProtocol.requests.isEmpty)
    }

    @MainActor
    @Test func factoryGatesPaidProvidersOnlyWhenSkipWhileMutedIsOn() throws {
        var settings = PickySettings.defaults(appSupportRoot: FileManager.default.temporaryDirectory, seedDefaultWorkspace: false)
        #expect(settings.ttsSkipWhileMuted == false)
        let keychain = PickyInMemorySecretStore()
        keychain.setSecret("key", for: .elevenLabsTTSAPIKey)
        keychain.setSecret("key", for: .openAITTSAPIKey)
        keychain.setSecret("key", for: .azureOpenAITTSAPIKey)
        settings.azureOpenAITTSEndpoint = "https://example.openai.azure.com/openai/deployments/tts/audio/speech?api-version=2025-04-01-preview"

        for skipWhileMuted in [false, true] {
            settings.ttsSkipWhileMuted = skipWhileMuted
            for selection in [PickyVoiceProviderSelection.elevenLabs, .openai, .azure, .edge] {
                settings.ttsProvider = selection
                let provider = PickySpeechPlaybackProviderFactory.makeDefaultProvider(settings: settings, environment: [:], secretStore: keychain)
                let wrapper = try #require(provider as? PickyFallbackSpeechPlaybackProvider)
                let expectsGate = skipWhileMuted && selection != .edge
                #expect((wrapper.primary is PickyOutputSilenceGatedSpeechPlaybackProvider) == expectsGate, "\(selection) skip=\(skipWhileMuted)")
            }
        }
    }

    @MainActor
    @Test func skipWhileMutedDefaultsOffForSavedSettingsWithoutTheKeyAndRoundTrips() throws {
        let decoded = try JSONDecoder().decode(PickySettings.self, from: Data("{}".utf8))
        #expect(decoded.ttsSkipWhileMuted == false)

        var settings = PickySettings.defaults(appSupportRoot: FileManager.default.temporaryDirectory, seedDefaultWorkspace: false)
        settings.ttsSkipWhileMuted = true
        let reloaded = try JSONDecoder().decode(PickySettings.self, from: JSONEncoder().encode(settings))
        #expect(reloaded.ttsSkipWhileMuted)
        // Toggling it changes the voice snapshot, so the provider is rebuilt.
        #expect(PickyVoiceProviderSettings(reloaded, secretStore: PickyInMemorySecretStore())
            != PickyVoiceProviderSettings(PickySettings.defaults(appSupportRoot: FileManager.default.temporaryDirectory, seedDefaultWorkspace: false), secretStore: PickyInMemorySecretStore()))
    }
}
