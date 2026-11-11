//
//  EdgeTTSSpeechPlaybackProviderTests.swift
//  PickyTests
//

import Foundation
import Testing
@testable import Picky

private enum EdgeTTSTestError: Error {
    case connectionUnavailable
}

private struct EdgeTTSFakeConnectionStore: PickyAgentdConnectionInfoReading {
    let connection: PickyAgentdConnectionInfo

    func readConnectionInfo() throws -> PickyAgentdConnectionInfo { connection }
}

private struct EdgeTTSUnavailableConnectionStore: PickyAgentdConnectionInfoReading {
    func readConnectionInfo() throws -> PickyAgentdConnectionInfo {
        throw EdgeTTSTestError.connectionUnavailable
    }
}

private final class EdgeTTSURLProtocol: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var responseBody = Data()
    nonisolated(unsafe) static var statusCode = 200

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        let response = HTTPURLResponse(
            url: request.url!,
            statusCode: Self.statusCode,
            httpVersion: nil,
            headerFields: ["Content-Type": "application/json"]
        )!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Self.responseBody)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

private final class EdgeTTSSuspendedURLProtocol: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static weak var pending: EdgeTTSSuspendedURLProtocol?

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        Self.pending = self
    }

    override func stopLoading() {}

    static func finishWithEmptySuccess() {
        guard let pending, let url = pending.request.url else { return }
        let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!
        pending.client?.urlProtocol(pending, didReceive: response, cacheStoragePolicy: .notAllowed)
        pending.client?.urlProtocol(pending, didLoad: Data())
        pending.client?.urlProtocolDidFinishLoading(pending)
        self.pending = nil
    }
}

@MainActor
private final class EdgeTTSFallbackProvider: PickySpeechPlaybackProvider {
    let displayName = "Fallback"
    private(set) var speakCount = 0
    private(set) var isSpeaking = false
    private(set) var prefetchedUtterances: [String] = []
    var supportsIncrementalPlayback = false
    private var finish: ((Bool) -> Void)?

    @discardableResult
    func speak(_ utterance: String, onFinish: @escaping (Bool) -> Void) -> Bool {
        speakCount += 1
        isSpeaking = true
        finish = onFinish
        return true
    }

    func prefetch(_ utterance: String) {
        prefetchedUtterances.append(utterance)
    }

    func stopSpeaking() {
        isSpeaking = false
        finish = nil
    }

    func complete(_ didFinish: Bool) {
        isSpeaking = false
        let callback = finish
        finish = nil
        callback?(didFinish)
    }
}

private final class EdgeTTSCountingURLProtocol: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var requestCount = 0
    nonisolated(unsafe) static var responseBody = Data([0x01, 0x02, 0x03])

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        Self.requestCount += 1
        let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type": "audio/mpeg"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Self.responseBody)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

private final class EdgeTTSWarmUpURLProtocol: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var requests: [URLRequest] = []
    nonisolated(unsafe) static var bodies: [Data] = []

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        Self.requests.append(request)
        Self.bodies.append(request.httpBody ?? Self.read(request.httpBodyStream))
        let response = HTTPURLResponse(url: request.url!, statusCode: 204, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}

    private static func read(_ stream: InputStream?) -> Data {
        guard let stream else { return Data() }
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 1024)
        while stream.hasBytesAvailable {
            let count = stream.read(&buffer, maxLength: buffer.count)
            guard count > 0 else { break }
            data.append(buffer, count: count)
        }
        return data
    }
}

@MainActor
private func edgeTTSTestSession(protocolClass: URLProtocol.Type) -> URLSession {
    let configuration = URLSessionConfiguration.ephemeral
    configuration.protocolClasses = [protocolClass]
    return URLSession(configuration: configuration)
}

@MainActor
private func waitForEdgeTTSCondition(
    timeout: TimeInterval = 1,
    _ predicate: @escaping @MainActor () -> Bool
) async throws {
    let deadline = Date().addingTimeInterval(timeout)
    while Date() < deadline {
        if predicate() { return }
        try await Task.sleep(nanoseconds: 5_000_000)
    }
    throw EdgeTTSTestError.connectionUnavailable
}

@Suite("Edge TTS provider", .serialized)
struct EdgeTTSSpeechPlaybackProviderTests {
    @Test func connectionInfoConvertsLoopbackWebSocketURLToHTTP() throws {
        let connection = PickyAgentdConnectionInfo(url: "ws://127.0.0.1:17631/?token=old", token: "secret")
        #expect(try connection.httpURL(path: "/v1/edge-tts/voices").absoluteString == "http://127.0.0.1:17631/v1/edge-tts/voices")
    }

    /// Under a Host `url` is the Host, which answers plain HTTP with 426: the primary's own base is where the Edge routes are.
    @Test func connectionInfoReachesTheEdgeRoutesAtThePrimarysHttpBaseWhenTheHostNamesOne() throws {
        let connection = PickyAgentdConnectionInfo(url: "ws://127.0.0.1:17631", token: "secret", primaryHttpUrl: "http://127.0.0.1:50123")
        #expect(try connection.httpURL(path: "/v1/edge-tts/speech").absoluteString == "http://127.0.0.1:50123/v1/edge-tts/speech")
    }

    @Test func connectionInfoReadsThePrimaryBaseFromTheFileAndFallsBackToTheEndpointWithoutOne() throws {
        let withBase = #"{"url":"ws://127.0.0.1:17631","token":"t","primaryHttpUrl":"http://127.0.0.1:50123","port":17631}"#
        let withoutBase = #"{"url":"ws://127.0.0.1:50123","token":"t","port":50123}"#

        let host = try JSONDecoder().decode(PickyAgentdConnectionInfo.self, from: Data(withBase.utf8))
        let standalone = try JSONDecoder().decode(PickyAgentdConnectionInfo.self, from: Data(withoutBase.utf8))

        #expect(try host.httpURL(path: "/v1/edge-tts/voices").port == 50123)
        #expect(try standalone.httpURL(path: "/v1/edge-tts/voices").port == 50123)
    }

    @Test func connectionInfoRejectsANonLoopbackPrimaryBase() {
        let connection = PickyAgentdConnectionInfo(url: "ws://127.0.0.1:17631", token: "secret", primaryHttpUrl: "http://example.com:50123")
        #expect(throws: EdgeTTSError.self) {
            _ = try connection.httpURL(path: "/v1/edge-tts/voices")
        }
    }

    @Test func connectionInfoRejectsNonLoopbackDaemonURL() {
        let connection = PickyAgentdConnectionInfo(url: "ws://example.com:17631", token: "secret")
        #expect(throws: EdgeTTSError.self) {
            _ = try connection.httpURL(path: "/v1/edge-tts/voices")
        }
    }

    @Test func connectionInfoStoreRequiresOwnerOnlyPermissions() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? FileManager.default.removeItem(at: root) }
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let file = root.appendingPathComponent("agentd-connection.json")
        try "{\"url\":\"ws://127.0.0.1:17631\",\"token\":\"secret\"}".data(using: .utf8)!.write(to: file)
        try FileManager.default.setAttributes([.posixPermissions: 0o644], ofItemAtPath: file.path)
        let store = PickyAgentdConnectionInfoStore(appSupportRoot: root)
        #expect(throws: EdgeTTSError.self) { _ = try store.readConnectionInfo() }

        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
        #expect(try store.readConnectionInfo().token == "secret")
    }

    @MainActor
    @Test func speechRequestUsesLocalRouteBearerTokenAndJSONBody() throws {
        let request = try EdgeTTSSpeechPlaybackProvider.makeSpeechRequest(
            input: "안녕하세요",
            voice: "ko-KR-SunHiNeural",
            connection: PickyAgentdConnectionInfo(url: "ws://127.0.0.1:17631", token: "test-token")
        )
        #expect(request.url?.absoluteString == "http://127.0.0.1:17631/v1/edge-tts/speech")
        #expect(request.httpMethod == "POST")
        #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer test-token")
        #expect(request.value(forHTTPHeaderField: "Accept") == "audio/mpeg")
        let body = try #require(request.httpBody)
        let payload = try JSONSerialization.jsonObject(with: body) as? [String: String]
        #expect(payload?["input"] == "안녕하세요")
        #expect(payload?["voice"] == "ko-KR-SunHiNeural")
    }

    @MainActor
    @Test func catalogClientSortsVoicesByLocaleAndName() async throws {
        EdgeTTSURLProtocol.statusCode = 200
        EdgeTTSURLProtocol.responseBody = """
        {"voices":[
          {"shortName":"ko-KR-SunHiNeural","locale":"ko-KR","gender":"Female","friendlyName":"SunHi"},
          {"shortName":"en-US-ZoeNeural","locale":"en-US","gender":"Female","friendlyName":"Zoe"},
          {"shortName":"en-US-AriaNeural","locale":"en-US","gender":"Female","friendlyName":"Aria"}
        ]}
        """.data(using: .utf8)!
        let client = EdgeTTSVoiceCatalogClient(
            connectionInfoStore: EdgeTTSFakeConnectionStore(connection: PickyAgentdConnectionInfo(url: "ws://127.0.0.1:17631", token: "test-token")),
            urlSession: edgeTTSTestSession(protocolClass: EdgeTTSURLProtocol.self)
        )

        let voices = try await client.listVoices()
        #expect(voices.map(\.shortName) == ["en-US-AriaNeural", "en-US-ZoeNeural", "ko-KR-SunHiNeural"])
    }

    @MainActor
    @Test func catalogIndexesSortedVoicesReplacesOnRefreshAndRetainsCacheOnFailure() async throws {
        EdgeTTSURLProtocol.statusCode = 200
        EdgeTTSURLProtocol.responseBody = Data(
            """
            {"voices":[
              {"shortName":"ko-KR-SunHiNeural","locale":"ko-KR","gender":"Female","friendlyName":"SunHi"},
              {"shortName":"en-US-ZoeNeural","locale":"en-US","gender":"Female","friendlyName":"Zoe"},
              {"shortName":"en-US-AriaNeural","locale":"en-US","gender":"Female","friendlyName":"Aria"}
            ]}
            """.utf8
        )
        let connection = EdgeTTSFakeConnectionStore(
            connection: PickyAgentdConnectionInfo(url: "ws://127.0.0.1:17631", token: "test-token")
        )
        let catalog = EdgeTTSVoiceCatalog(client: EdgeTTSVoiceCatalogClient(
            connectionInfoStore: connection,
            urlSession: edgeTTSTestSession(protocolClass: EdgeTTSURLProtocol.self)
        ))

        catalog.refresh()
        try await waitForEdgeTTSCondition { catalog.state == .loaded }
        #expect(catalog.locales == ["en-US", "ko-KR"])
        #expect(catalog.locales(selectedVoice: "fr-FR-DeniseNeural") == ["en-US", "fr-FR", "ko-KR"])
        #expect(catalog.locales(selectedVoice: "retired-voice") == ["__unavailable__", "en-US", "ko-KR"])
        #expect(
            catalog.voices(in: "en-US").map(\.shortName)
                == ["en-US-AriaNeural", "en-US-ZoeNeural"]
        )

        EdgeTTSURLProtocol.responseBody = Data(
            """
            {"voices":[
              {"shortName":"ja-JP-NanamiNeural","locale":"ja-JP","gender":"Female","friendlyName":"Nanami"}
            ]}
            """.utf8
        )
        catalog.refresh()
        try await waitForEdgeTTSCondition {
            catalog.voices.map(\.shortName) == ["ja-JP-NanamiNeural"]
        }
        #expect(catalog.locales == ["ja-JP"])
        #expect(catalog.voices(in: "en-US").isEmpty)

        EdgeTTSURLProtocol.statusCode = 500
        EdgeTTSURLProtocol.responseBody = Data("error".utf8)
        catalog.refresh()
        try await waitForEdgeTTSCondition {
            if case .failed = catalog.state { return true }
            return false
        }
        #expect(catalog.locales == ["ja-JP"])
        #expect(catalog.voices(in: "ja-JP").map(\.shortName) == ["ja-JP-NanamiNeural"])
    }

    @Test func missingSavedVoiceKeepsItsDerivedLocaleAndAddsUnavailableLocaleWhenUnknown() {
        let voices = [EdgeTTSVoice(shortName: "ko-KR-SunHiNeural", locale: "ko-KR", gender: "Female", friendlyName: "SunHi")]
        #expect(EdgeTTSVoiceCatalogProjection.selectedLocale(voice: "en-US-AriaNeural", voices: voices) == "en-US")
        #expect(EdgeTTSVoiceCatalogProjection.selectedLocale(voice: "sr-Latn-RS-NicholasNeural", voices: voices) == "sr-Latn-RS")
        #expect(EdgeTTSVoiceCatalogProjection.selectedLocale(voice: "zh-Hans-XiaoxiaoNeural", voices: voices) == "zh-Hans")
        #expect(EdgeTTSVoiceCatalogProjection.locales(voices: voices, selectedVoice: "en-US-AriaNeural") == ["en-US", "ko-KR"])
        #expect(EdgeTTSVoiceCatalogProjection.locales(voices: voices, selectedVoice: "unknown") == [EdgeTTSVoiceCatalogProjection.unavailableLocale, "ko-KR"])
        #expect(EdgeTTSVoiceCatalogProjection.isSelectedVoiceAvailable("en-US-AriaNeural", voices: voices) == false)
    }

    @Test func genderProjectionUsesLocalizedLabelsAndOmitsUnknownValues() {
        #expect(EdgeTTSVoiceCatalogProjection.genderLocalizationKey("Male") == "settings.voice.edge.gender.male")
        #expect(EdgeTTSVoiceCatalogProjection.genderLocalizationKey("female") == "settings.voice.edge.gender.female")
        #expect(EdgeTTSVoiceCatalogProjection.genderLocalizationKey("Nonbinary") == nil)
    }

    @MainActor
    @Test func HTTPErrorDescriptionDoesNotExposeDaemonResponseBody() async {
        let rawDaemonResponse = #"{"error":"unexpected upstream response"}"#
        EdgeTTSURLProtocol.statusCode = 502
        EdgeTTSURLProtocol.responseBody = Data(rawDaemonResponse.utf8)
        let client = EdgeTTSVoiceCatalogClient(
            connectionInfoStore: EdgeTTSFakeConnectionStore(connection: PickyAgentdConnectionInfo(url: "ws://127.0.0.1:17631", token: "test-token")),
            urlSession: edgeTTSTestSession(protocolClass: EdgeTTSURLProtocol.self)
        )

        do {
            _ = try await client.listVoices()
            Issue.record("Expected the Edge TTS daemon HTTP error.")
        } catch {
            #expect(error.localizedDescription.contains("502"))
            #expect(!error.localizedDescription.contains(rawDaemonResponse))
        }
    }

    @MainActor
    @Test func emptyInputIsRefusedWithoutStartingPlayback() {
        let provider = EdgeTTSSpeechPlaybackProvider(
            voice: "ko-KR-SunHiNeural",
            connectionInfoStore: EdgeTTSUnavailableConnectionStore()
        )
        var completionCount = 0
        #expect(provider.speak(" \n") { _ in completionCount += 1 } == false)
        #expect(provider.isSpeaking == false)
        #expect(completionCount == 0)
    }

    @MainActor
    @Test func unavailableConnectionFinishesOnceWithFailure() async throws {
        let provider = EdgeTTSSpeechPlaybackProvider(
            voice: "ko-KR-SunHiNeural",
            connectionInfoStore: EdgeTTSUnavailableConnectionStore()
        )
        var completions: [Bool] = []
        #expect(provider.speak("hello") { completions.append($0) })

        try await waitForEdgeTTSCondition { completions.count == 1 }
        #expect(completions == [false])
        #expect(provider.isSpeaking == false)
    }

    @MainActor
    @Test func HTTPFailureAndEmptyBodyFinishWithFailure() async throws {
        let connection = EdgeTTSFakeConnectionStore(connection: PickyAgentdConnectionInfo(url: "ws://127.0.0.1:17631", token: "test-token"))
        for (statusCode, body) in [(500, Data("error".utf8)), (200, Data())] {
            EdgeTTSURLProtocol.statusCode = statusCode
            EdgeTTSURLProtocol.responseBody = body
            let provider = EdgeTTSSpeechPlaybackProvider(
                voice: "ko-KR-SunHiNeural",
                connectionInfoStore: connection,
                urlSession: edgeTTSTestSession(protocolClass: EdgeTTSURLProtocol.self)
            )
            var completions: [Bool] = []
            #expect(provider.speak("hello") { completions.append($0) })
            try await waitForEdgeTTSCondition { completions.count == 1 }
            #expect(completions == [false])
            #expect(provider.isSpeaking == false)
        }
    }

    @MainActor
    @Test func cancellationSuppressesLateCompletionAndKeepsProviderIdle() async throws {
        EdgeTTSSuspendedURLProtocol.pending = nil
        let provider = EdgeTTSSpeechPlaybackProvider(
            voice: "ko-KR-SunHiNeural",
            connectionInfoStore: EdgeTTSFakeConnectionStore(connection: PickyAgentdConnectionInfo(url: "ws://127.0.0.1:17631", token: "test-token")),
            urlSession: edgeTTSTestSession(protocolClass: EdgeTTSSuspendedURLProtocol.self)
        )
        var completions: [Bool] = []
        #expect(provider.speak("hello") { completions.append($0) })
        try await waitForEdgeTTSCondition { EdgeTTSSuspendedURLProtocol.pending != nil }

        provider.stopSpeaking()
        EdgeTTSSuspendedURLProtocol.finishWithEmptySuccess()
        try await Task.sleep(nanoseconds: 20_000_000)

        #expect(completions.isEmpty)
        #expect(provider.isSpeaking == false)
    }

    @MainActor
    @Test func primaryFailureStartsFallbackOnceAndCompletesOnce() async throws {
        let primary = EdgeTTSSpeechPlaybackProvider(
            voice: "ko-KR-SunHiNeural",
            connectionInfoStore: EdgeTTSUnavailableConnectionStore()
        )
        let fallback = EdgeTTSFallbackProvider()
        let provider = PickyFallbackSpeechPlaybackProvider(primary: primary, fallback: fallback)
        var completions: [Bool] = []

        #expect(provider.speak("hello") { completions.append($0) })
        try await waitForEdgeTTSCondition { fallback.speakCount == 1 }
        #expect(completions.isEmpty)
        fallback.complete(true)
        try await waitForEdgeTTSCondition { completions.count == 1 }
        #expect(completions == [true])
        #expect(fallback.speakCount == 1)
    }

    /// A reply must not go back to the Edge voice after one sentence fell back
    /// to the macOS voice; the next reply tries Edge again.
    @MainActor
    @Test func replyStaysOnFallbackVoiceAfterPrimaryFailsAndNextReplyTriesPrimaryAgain() async throws {
        EdgeTTSCountingURLProtocol.requestCount = 0
        // The stub's bytes are not playable audio, so every primary sentence fails after its request.
        let primary = EdgeTTSSpeechPlaybackProvider(
            voice: "ko-KR-SunHiNeural",
            connectionInfoStore: EdgeTTSFakeConnectionStore(connection: PickyAgentdConnectionInfo(url: "ws://127.0.0.1:17631", token: "test-token")),
            urlSession: edgeTTSTestSession(protocolClass: EdgeTTSCountingURLProtocol.self)
        )
        let fallback = EdgeTTSFallbackProvider()
        let provider = PickyFallbackSpeechPlaybackProvider(primary: primary, fallback: fallback)

        provider.setCurrentReply("reply-1")
        provider.speak("first sentence") { _ in }
        try await waitForEdgeTTSCondition { fallback.speakCount == 1 }
        #expect(EdgeTTSCountingURLProtocol.requestCount == 1)
        fallback.complete(true)

        provider.setCurrentReply("reply-1")
        provider.prefetch("third sentence")
        provider.speak("second sentence") { _ in }
        #expect(fallback.speakCount == 2)
        fallback.complete(true)
        // Neither the second sentence nor the queued third one asked the primary again.
        #expect(EdgeTTSCountingURLProtocol.requestCount == 1)

        provider.setCurrentReply("reply-2")
        provider.speak("next reply") { _ in }
        try await waitForEdgeTTSCondition { EdgeTTSCountingURLProtocol.requestCount == 2 }
    }

    @MainActor
    @Test func supportsIncrementalPlaybackSoNarrationStreamsPerSentence() {
        let provider = EdgeTTSSpeechPlaybackProvider(
            voice: "ko-KR-SunHiNeural",
            connectionInfoStore: EdgeTTSUnavailableConnectionStore()
        )
        #expect(provider.supportsIncrementalPlayback)
    }

    @MainActor
    @Test func prefetchedSentenceIsConsumedBySpeakWithoutASecondRequest() async throws {
        EdgeTTSCountingURLProtocol.requestCount = 0
        let provider = EdgeTTSSpeechPlaybackProvider(
            voice: "ko-KR-SunHiNeural",
            connectionInfoStore: EdgeTTSFakeConnectionStore(connection: PickyAgentdConnectionInfo(url: "ws://127.0.0.1:17631", token: "test-token")),
            urlSession: edgeTTSTestSession(protocolClass: EdgeTTSCountingURLProtocol.self)
        )

        provider.prefetch("warmed sentence")
        try await waitForEdgeTTSCondition { EdgeTTSCountingURLProtocol.requestCount == 1 }

        var completions: [Bool] = []
        #expect(provider.speak("warmed sentence") { completions.append($0) })
        try await waitForEdgeTTSCondition { completions.count == 1 }

        // The warmed request was reused; speak() must not issue a second one.
        #expect(EdgeTTSCountingURLProtocol.requestCount == 1)
    }

    @MainActor
    @Test func upcomingSpeechWarmsAgentdOnceWithinTheIntervalAndAgainAfterIt() async throws {
        EdgeTTSWarmUpURLProtocol.requests = []
        EdgeTTSWarmUpURLProtocol.bodies = []
        var clock = Date(timeIntervalSince1970: 1_000)
        let provider = EdgeTTSSpeechPlaybackProvider(
            voice: "ko-KR-SunHiNeural",
            connectionInfoStore: EdgeTTSFakeConnectionStore(connection: PickyAgentdConnectionInfo(url: "ws://127.0.0.1:17631", token: "test-token")),
            urlSession: edgeTTSTestSession(protocolClass: EdgeTTSWarmUpURLProtocol.self),
            now: { clock }
        )
        // Through the fallback wrapper, as the factory builds it.
        let wrapper = PickyFallbackSpeechPlaybackProvider(primary: provider, fallback: PickySystemSpeechPlaybackProvider())

        wrapper.prepareForUpcomingSpeech()
        try await waitForEdgeTTSCondition { EdgeTTSWarmUpURLProtocol.requests.count == 1 }
        clock.addTimeInterval(EdgeTTSSpeechPlaybackProvider.warmUpInterval - 1)
        wrapper.prepareForUpcomingSpeech()
        try await Task.sleep(nanoseconds: 50_000_000)
        #expect(EdgeTTSWarmUpURLProtocol.requests.count == 1)

        clock.addTimeInterval(2)
        wrapper.prepareForUpcomingSpeech()
        try await waitForEdgeTTSCondition { EdgeTTSWarmUpURLProtocol.requests.count == 2 }

        let request = try #require(EdgeTTSWarmUpURLProtocol.requests.first)
        #expect(request.httpMethod == "POST")
        #expect(request.url?.path == "/v1/edge-tts/warm")
        #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer test-token")
        let body = try #require(JSONSerialization.jsonObject(with: EdgeTTSWarmUpURLProtocol.bodies[0]) as? [String: String])
        #expect(body == ["voice": "ko-KR-SunHiNeural"])
    }

    @MainActor
    @Test func fallbackWrapperForwardsIncrementalCapabilityFromBothProviders() {
        let primary = EdgeTTSSpeechPlaybackProvider(
            voice: "ko-KR-SunHiNeural",
            connectionInfoStore: EdgeTTSUnavailableConnectionStore()
        )
        let fallback = EdgeTTSFallbackProvider()

        fallback.supportsIncrementalPlayback = true
        #expect(PickyFallbackSpeechPlaybackProvider(primary: primary, fallback: fallback).supportsIncrementalPlayback)

        fallback.supportsIncrementalPlayback = false
        #expect(!PickyFallbackSpeechPlaybackProvider(primary: primary, fallback: fallback).supportsIncrementalPlayback)
    }

    @MainActor
    @Test func fallbackWrapperForwardsPrefetchToBothProviders() async throws {
        EdgeTTSCountingURLProtocol.requestCount = 0
        let primary = EdgeTTSSpeechPlaybackProvider(
            voice: "ko-KR-SunHiNeural",
            connectionInfoStore: EdgeTTSFakeConnectionStore(connection: PickyAgentdConnectionInfo(url: "ws://127.0.0.1:17631", token: "test-token")),
            urlSession: edgeTTSTestSession(protocolClass: EdgeTTSCountingURLProtocol.self)
        )
        let fallback = EdgeTTSFallbackProvider()
        let provider = PickyFallbackSpeechPlaybackProvider(primary: primary, fallback: fallback)

        provider.prefetch("warmed sentence")
        try await waitForEdgeTTSCondition { EdgeTTSCountingURLProtocol.requestCount == 1 }
        #expect(fallback.prefetchedUtterances == ["warmed sentence"])

        // Speak reclaims the warmed audio before the primary self-stops. The stub
        // bytes are not playable, so the primary reports failure and the wrapper
        // fails over to the fake fallback — but the reclaim path must not issue a
        // second synthesis request for the same sentence.
        provider.speak("warmed sentence") { _ in }
        try await waitForEdgeTTSCondition { fallback.speakCount == 1 }
        #expect(EdgeTTSCountingURLProtocol.requestCount == 1)
    }

    @MainActor
    @Test func factoryRoutesExplicitEdgeSelectionThroughMacOSFallback() throws {
        var settings = PickySettings.defaults(appSupportRoot: FileManager.default.temporaryDirectory, seedDefaultWorkspace: false)
        settings.ttsProvider = .edge
        settings.edgeTTSVoice = "en-US-AriaNeural"

        let provider = PickySpeechPlaybackProviderFactory.makeDefaultProvider(settings: settings, environment: [:])
        let wrapper = try #require(provider as? PickyFallbackSpeechPlaybackProvider)
        #expect(wrapper.primary is EdgeTTSSpeechPlaybackProvider)
        #expect(wrapper.fallback is PickySystemSpeechPlaybackProvider)
    }
}
