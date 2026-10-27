//
//  ElevenLabsSpeechPlaybackProvider.swift
//  Picky
//
//  ElevenLabs text-to-speech provider. It is selected only when the
//  TTS provider setting is explicitly configured as ElevenLabs.
//

import AVFoundation
import Foundation

/// ElevenLabs serves models through different HTTP APIs. Eleven v4 is only
/// available through Text to Dialogue
/// (https://elevenlabs.io/docs/overview/models#eleven-v4); every other model
/// keeps using Text to Speech.
enum ElevenLabsSpeechEndpoint: Equatable {
    case textToSpeech
    case textToDialogue

    private static let textToDialogueOnlyModelIDs: Set<String> = ["eleven_v4"]

    static func forModelID(_ modelID: String) -> ElevenLabsSpeechEndpoint {
        textToDialogueOnlyModelIDs.contains(modelID.lowercased()) ? .textToDialogue : .textToSpeech
    }
}

struct ElevenLabsSpeechConfiguration: Equatable {
    static let defaultModelID = "eleven_v4"
    /// "Talia - Warm Soft Guide", the female voice ElevenLabs lists as the
    /// replacement for the retiring Sarah default voice
    /// (https://help.elevenlabs.io/hc/en-us/articles/26942950589969).
    /// Used when neither Settings nor the environment provides a voice ID.
    static let defaultVoiceID = "OZ0L6eISlOejga3XjDFt"
    private static let legacyPickyDefaultModelIDs: Set<String> = ["eleven_turbo_v2"]

    var apiKey: String?
    var voiceID: String?
    var modelID: String
    var outputFormat: String
    var baseURL: URL
    var requestTimeout: TimeInterval

    init(
        apiKey: String?,
        voiceID: String?,
        modelID: String = ElevenLabsSpeechConfiguration.defaultModelID,
        outputFormat: String = "mp3_44100_128",
        baseURL: URL = URL(string: "https://api.elevenlabs.io")!,
        requestTimeout: TimeInterval = 30
    ) {
        self.apiKey = apiKey?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
        self.voiceID = voiceID?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
        self.modelID = Self.normalizedModelID(modelID)
        self.outputFormat = outputFormat.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty ?? "mp3_44100_128"
        self.baseURL = baseURL
        self.requestTimeout = requestTimeout
    }

    private static func normalizedModelID(_ rawModelID: String) -> String {
        guard let modelID = rawModelID.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty else {
            return defaultModelID
        }

        if legacyPickyDefaultModelIDs.contains(modelID.lowercased()) {
            return defaultModelID
        }

        return modelID
    }

    var isConfigured: Bool {
        apiKey != nil && voiceID != nil
    }

    var missingConfigurationExplanation: String? {
        guard !isConfigured else { return nil }

        var missing = [String]()
        if apiKey == nil { missing.append("API key") }
        if voiceID == nil { missing.append("voice ID") }
        return "ElevenLabs TTS provider is missing: \(missing.joined(separator: ", "))."
    }

    static func fromEnvironment(
        environment: [String: String] = ProcessInfo.processInfo.environment
    ) -> ElevenLabsSpeechConfiguration {
        let baseURLString = AzureOpenAIKeychainStore.value(for: "ELEVENLABS_BASE_URL", environment: environment)
        let baseURL = baseURLString.flatMap(URL.init(string:)) ?? URL(string: "https://api.elevenlabs.io")!

        return ElevenLabsSpeechConfiguration(
            apiKey: AzureOpenAIKeychainStore.value(for: "ELEVENLABS_API_KEY", environment: environment),
            voiceID: AzureOpenAIKeychainStore.value(for: "ELEVENLABS_VOICE_ID", environment: environment) ?? defaultVoiceID,
            modelID: AzureOpenAIKeychainStore.value(for: "ELEVENLABS_MODEL_ID", environment: environment) ?? defaultModelID,
            outputFormat: AzureOpenAIKeychainStore.value(for: "ELEVENLABS_OUTPUT_FORMAT", environment: environment) ?? "mp3_44100_128",
            baseURL: baseURL
        )
    }

    var endpoint: ElevenLabsSpeechEndpoint {
        ElevenLabsSpeechEndpoint.forModelID(modelID)
    }

    func speechURL() -> URL? {
        guard let voiceID else { return nil }

        let base: URL
        switch endpoint {
        case .textToSpeech:
            base = baseURL
                .appendingPathComponent("v1")
                .appendingPathComponent("text-to-speech")
                .appendingPathComponent(voiceID)
        case .textToDialogue:
            // POST /v1/text-to-dialogue returns the whole audio file; the voice
            // travels in the body (`inputs[].voice_id`), not in the path.
            base = baseURL
                .appendingPathComponent("v1")
                .appendingPathComponent("text-to-dialogue")
        }

        guard var components = URLComponents(url: base, resolvingAgainstBaseURL: false) else { return nil }
        components.queryItems = [
            URLQueryItem(name: "output_format", value: outputFormat)
        ]
        return components.url
    }

    func configuredAPIKey() throws -> String {
        guard let apiKey else {
            throw ElevenLabsSpeechProviderError.notConfigured(missingConfigurationExplanation ?? "ElevenLabs API key is missing.")
        }
        return apiKey
    }
}

enum ElevenLabsSpeechProviderError: LocalizedError {
    case notConfigured(String)
    case invalidEndpoint
    case emptyResponse
    case httpError(statusCode: Int, body: String)

    var errorDescription: String? {
        switch self {
        case .notConfigured(let message):
            return message
        case .invalidEndpoint:
            return "Invalid ElevenLabs text-to-speech endpoint."
        case .emptyResponse:
            return "ElevenLabs returned an empty audio response."
        case .httpError(let statusCode, let body):
            let trimmedBody = body.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmedBody.isEmpty else {
                return "ElevenLabs request failed with HTTP \(statusCode)."
            }
            let normalizedBody = trimmedBody.replacingOccurrences(
                of: #"(?i)Authorization:\s*Bearer\s+[^\s,\"'}]+"#,
                with: "<redacted>",
                options: .regularExpression
            )
            let redactedBody = PickyDiagnosticTextRedactor.redact(normalizedBody)
            let truncatedBody = redactedBody.count > 200
                ? String(redactedBody.prefix(200)) + "…"
                : redactedBody
            return "ElevenLabs request failed with HTTP \(statusCode): \(truncatedBody)"
        }
    }
}

@MainActor
final class ElevenLabsSpeechPlaybackProvider: NSObject, PickySpeechPlaybackProvider {
    let displayName = "ElevenLabs Text to Speech"
    // Each narration sentence is its own request, so visual narration can
    // reveal each annotation as its sentence starts speaking instead of
    // waiting for one utterance of the whole reply.
    let supportsIncrementalPlayback = true

    var isSpeaking: Bool {
        isPlaybackInProgress
    }

    private let configuration: ElevenLabsSpeechConfiguration
    private let urlSession: URLSession

    private var speechTask: Task<Void, Never>?
    private var audioPlayer: AVAudioPlayer?
    private var onFinish: ((Bool) -> Void)?
    private var isPlaybackInProgress = false
    // Warmed audio for upcoming sentences, keyed by trimmed text. Synthesizing
    // the next sentence during the current one hides the request latency.
    private var prefetchTasks: [String: Task<Data, Error>] = [:]
    private static let maxPrefetchEntries = 3

    init(
        configuration: ElevenLabsSpeechConfiguration = .fromEnvironment(),
        urlSession: URLSession = .shared
    ) {
        self.configuration = configuration
        self.urlSession = urlSession
        super.init()
    }

    @discardableResult
    func speak(_ utterance: String, onFinish: @escaping (Bool) -> Void) -> Bool {
        let trimmedUtterance = utterance.trimmingCharacters(in: .whitespacesAndNewlines)
        // Reclaim this sentence's warmed audio before stopSpeaking() clears the
        // cache, so a prefetch in flight is consumed rather than discarded.
        let prefetched = trimmedUtterance.isEmpty ? nil : prefetchTasks.removeValue(forKey: trimmedUtterance)
        stopSpeaking()

        guard !trimmedUtterance.isEmpty else { return false }
        guard configuration.isConfigured else {
            print("🔊 ElevenLabs TTS not configured: \(configuration.missingConfigurationExplanation ?? "unknown missing configuration")")
            return false
        }
        guard let speechURL = configuration.speechURL() else {
            print("🔊 ElevenLabs TTS invalid endpoint for voice: \(configuration.voiceID ?? "<nil>")")
            return false
        }

        let requestBody: Data
        do {
            requestBody = try Self.encodeRequestBody(
                text: trimmedUtterance,
                configuration: configuration
            )
        } catch {
            print("🔊 ElevenLabs TTS request encoding failed: \(error.localizedDescription)")
            return false
        }

        isPlaybackInProgress = true
        self.onFinish = onFinish

        print("🔊 ElevenLabs TTS request — endpoint: \(configuration.endpoint), voice: \(configuration.voiceID ?? "<nil>"), model: \(configuration.modelID), format: \(configuration.outputFormat), chars: \(trimmedUtterance.count), prefetchHit: \(prefetched != nil)")

        speechTask = Task { [configuration, urlSession] in
            do {
                let audioData: Data
                if let prefetched {
                    audioData = try await prefetched.value
                } else {
                    audioData = try await Self.generateSpeechAudio(
                        requestBody: requestBody,
                        configuration: configuration,
                        speechURL: speechURL,
                        urlSession: urlSession
                    )
                }
                guard !Task.isCancelled else { return }
                self.playAudioData(audioData)
            } catch {
                guard !Task.isCancelled else { return }
                print("🔊 ElevenLabs TTS failed: \(error.localizedDescription)")
                self.finishPlayback(didFinish: false)
            }
        }

        return true
    }

    func prefetch(_ utterance: String) {
        let input = utterance.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !input.isEmpty,
              prefetchTasks[input] == nil,
              configuration.isConfigured,
              let speechURL = configuration.speechURL(),
              let requestBody = try? Self.encodeRequestBody(text: input, configuration: configuration) else { return }
        // Bound memory: drop a warmed entry once the cache is full.
        if prefetchTasks.count >= Self.maxPrefetchEntries, let stale = prefetchTasks.keys.first {
            prefetchTasks.removeValue(forKey: stale)?.cancel()
        }
        prefetchTasks[input] = Task { [configuration, urlSession] in
            try await Self.generateSpeechAudio(
                requestBody: requestBody,
                configuration: configuration,
                speechURL: speechURL,
                urlSession: urlSession
            )
        }
    }

    func stopSpeaking() {
        speechTask?.cancel()
        speechTask = nil
        audioPlayer?.delegate = nil
        audioPlayer?.stop()
        audioPlayer = nil
        onFinish = nil
        isPlaybackInProgress = false
        for task in prefetchTasks.values { task.cancel() }
        prefetchTasks.removeAll()
    }

    private static func generateSpeechAudio(
        requestBody: Data,
        configuration: ElevenLabsSpeechConfiguration,
        speechURL: URL,
        urlSession: URLSession
    ) async throws -> Data {
        var request = URLRequest(url: speechURL, timeoutInterval: configuration.requestTimeout)
        request.httpMethod = "POST"
        request.setValue(try configuration.configuredAPIKey(), forHTTPHeaderField: "xi-api-key")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("audio/mpeg", forHTTPHeaderField: "Accept")
        request.httpBody = requestBody

        let (data, response) = try await urlSession.data(for: request)
        try validateHTTPResponse(response, data: data)

        guard !data.isEmpty else {
            throw ElevenLabsSpeechProviderError.emptyResponse
        }

        return data
    }

    private static func encodeRequestBody(
        text: String,
        configuration: ElevenLabsSpeechConfiguration
    ) throws -> Data {
        switch configuration.endpoint {
        case .textToSpeech:
            return try JSONEncoder().encode(SpeechRequest(text: text, modelID: configuration.modelID))
        case .textToDialogue:
            guard let voiceID = configuration.voiceID else {
                throw ElevenLabsSpeechProviderError.notConfigured(
                    configuration.missingConfigurationExplanation ?? "ElevenLabs voice ID is missing."
                )
            }
            return try JSONEncoder().encode(
                DialogueRequest(
                    inputs: [DialogueInput(text: text, voiceID: voiceID)],
                    modelID: configuration.modelID
                )
            )
        }
    }

    private static func validateHTTPResponse(_ response: URLResponse, data: Data) throws {
        guard let httpResponse = response as? HTTPURLResponse else { return }
        guard (200..<300).contains(httpResponse.statusCode) else {
            throw ElevenLabsSpeechProviderError.httpError(
                statusCode: httpResponse.statusCode,
                body: String(data: data, encoding: .utf8) ?? ""
            )
        }
    }

    private func playAudioData(_ audioData: Data) {
        do {
            let player = try AVAudioPlayer(data: audioData)
            player.delegate = self
            player.prepareToPlay()
            guard player.play() else {
                print("🔊 ElevenLabs TTS playback failed: AVAudioPlayer refused to start")
                finishPlayback(didFinish: false)
                return
            }
            audioPlayer = player
        } catch {
            print("🔊 ElevenLabs TTS playback failed: \(error.localizedDescription)")
            finishPlayback(didFinish: false)
        }
    }

    private func finishPlaybackIfActive(playerID: ObjectIdentifier, didFinish: Bool) {
        guard let active = audioPlayer, ObjectIdentifier(active) == playerID else { return }
        finishPlayback(didFinish: didFinish)
    }

    private func finishPlayback(didFinish: Bool) {
        speechTask?.cancel()
        speechTask = nil
        audioPlayer?.delegate = nil
        audioPlayer = nil
        isPlaybackInProgress = false

        let finishCallback = onFinish
        onFinish = nil
        finishCallback?(didFinish)
    }

    private struct SpeechRequest: Encodable {
        let text: String
        let modelID: String

        enum CodingKeys: String, CodingKey {
            case text
            case modelID = "model_id"
        }
    }

    /// Body for POST /v1/text-to-dialogue
    /// (https://elevenlabs.io/docs/api-reference/text-to-dialogue/convert).
    /// Picky speaks with one voice, so the dialogue has a single input.
    private struct DialogueRequest: Encodable {
        let inputs: [DialogueInput]
        let modelID: String

        enum CodingKeys: String, CodingKey {
            case inputs
            case modelID = "model_id"
        }
    }

    private struct DialogueInput: Encodable {
        let text: String
        let voiceID: String

        enum CodingKeys: String, CodingKey {
            case text
            case voiceID = "voice_id"
        }
    }
}

extension ElevenLabsSpeechPlaybackProvider: AVAudioPlayerDelegate {
    nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        let playerID = ObjectIdentifier(player)
        Task { @MainActor [weak self] in
            self?.finishPlaybackIfActive(playerID: playerID, didFinish: flag)
        }
    }

    nonisolated func audioPlayerDecodeErrorDidOccur(_ player: AVAudioPlayer, error: Error?) {
        let playerID = ObjectIdentifier(player)
        Task { @MainActor [weak self] in
            self?.finishPlaybackIfActive(playerID: playerID, didFinish: false)
        }
    }
}

private extension String {
    var nilIfEmpty: String? {
        isEmpty ? nil : self
    }
}
