//
//  ElevenLabsSpeechPlaybackProvider.swift
//  Picky
//
//  ElevenLabs text-to-speech provider. It is selected only when the
//  TTS provider setting is explicitly configured as ElevenLabs.
//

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
    static let defaultModelID = "eleven_flash_v2_5"
    /// "Kyung - Warm, Calm & Clear", a Korean (Seoul) female voice from the
    /// ElevenLabs library that supports eleven_v4 and eleven_flash_v2_5.
    /// Used when neither Settings nor the environment provides a voice ID.
    static let defaultVoiceID = "JQaWvPoEUkcuOTfxFYpJ"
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

    /// PCM sample rates ElevenLabs streams
    /// (https://elevenlabs.io/docs/api-reference/text-to-dialogue/stream).
    /// 44.1kHz requires the Pro tier.
    private static let streamablePCMSampleRates: Set<Int> = [8_000, 16_000, 22_050, 24_000, 32_000, 44_100, 48_000]
    static let defaultStreamingSampleRate = 24_000

    /// Playback streams raw PCM, so only a `pcm_<rate>` setting is honored. Any
    /// other value, including the old `mp3_44100_128` default, uses 24kHz PCM.
    var streamingSampleRate: Int {
        let lowered = outputFormat.lowercased()
        guard lowered.hasPrefix("pcm_"),
              let rate = Int(lowered.dropFirst("pcm_".count)),
              Self.streamablePCMSampleRates.contains(rate) else {
            return Self.defaultStreamingSampleRate
        }
        return rate
    }

    /// The streaming variant of the model's endpoint
    /// (`/v1/text-to-speech/{voice}/stream` or `/v1/text-to-dialogue/stream`).
    func speechURL() -> URL? {
        guard let voiceID else { return nil }

        let base: URL
        switch endpoint {
        case .textToSpeech:
            base = baseURL
                .appendingPathComponent("v1")
                .appendingPathComponent("text-to-speech")
                .appendingPathComponent(voiceID)
                .appendingPathComponent("stream")
        case .textToDialogue:
            // The voice travels in the body (`inputs[].voice_id`), not in the path.
            base = baseURL
                .appendingPathComponent("v1")
                .appendingPathComponent("text-to-dialogue")
                .appendingPathComponent("stream")
        }

        guard var components = URLComponents(url: base, resolvingAgainstBaseURL: false) else { return nil }
        components.queryItems = [
            URLQueryItem(name: "output_format", value: "pcm_\(streamingSampleRate)")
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
    case httpError(statusCode: Int, body: String)

    var errorDescription: String? {
        switch self {
        case .notConfigured(let message):
            return message
        case .invalidEndpoint:
            return "Invalid ElevenLabs text-to-speech endpoint."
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
final class ElevenLabsSpeechPlaybackProvider: PickySpeechPlaybackProvider {
    let displayName = "ElevenLabs Text to Speech"
    // Each narration sentence is its own request, so visual narration can
    // reveal each annotation as its sentence starts speaking instead of
    // waiting for one utterance of the whole reply.
    let supportsIncrementalPlayback = true

    var isSpeaking: Bool {
        playback.isSpeaking
    }

    private let configuration: ElevenLabsSpeechConfiguration
    private let playback: PickyStreamingSpeechPlayback

    init(
        configuration: ElevenLabsSpeechConfiguration = .fromEnvironment(),
        urlSession: URLSession = .shared,
        makePlayer: (() -> any PickyPCMStreamPlaying)? = nil
    ) {
        self.configuration = configuration
        self.playback = PickyStreamingSpeechPlayback(
            providerLabel: "ElevenLabs",
            sampleRate: Double(configuration.streamingSampleRate),
            urlSession: urlSession,
            makePlayer: makePlayer,
            httpError: { ElevenLabsSpeechProviderError.httpError(statusCode: $0, body: $1) }
        )
    }

    @discardableResult
    func speak(_ utterance: String, onFinish: @escaping (Bool) -> Void) -> Bool {
        let trimmedUtterance = utterance.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedUtterance.isEmpty else {
            stopSpeaking()
            return false
        }
        guard configuration.isConfigured else {
            stopSpeaking()
            print("🔊 ElevenLabs TTS not configured: \(configuration.missingConfigurationExplanation ?? "unknown missing configuration")")
            return false
        }

        print("🔊 ElevenLabs TTS request — endpoint: \(configuration.endpoint), voice: \(configuration.voiceID ?? "<nil>"), model: \(configuration.modelID), format: pcm_\(configuration.streamingSampleRate), chars: \(trimmedUtterance.count)")
        return playback.speak(
            key: trimmedUtterance,
            request: { [configuration] in try Self.makeRequest(text: trimmedUtterance, configuration: configuration) },
            onFinish: onFinish
        )
    }

    func prefetch(_ utterance: String) {
        let input = utterance.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !input.isEmpty, configuration.isConfigured else { return }
        playback.prefetch(key: input) { [configuration] in
            try Self.makeRequest(text: input, configuration: configuration)
        }
    }

    func stopSpeaking() {
        playback.stop()
    }

    func setPlaybackMilestoneHandler(_ handler: ((PickySpeechPlaybackMilestone) -> Void)?) {
        playback.milestoneHandler = handler
    }

    static func makeRequest(text: String, configuration: ElevenLabsSpeechConfiguration) throws -> URLRequest {
        guard let speechURL = configuration.speechURL() else {
            throw ElevenLabsSpeechProviderError.invalidEndpoint
        }
        var request = URLRequest(url: speechURL, timeoutInterval: configuration.requestTimeout)
        request.httpMethod = "POST"
        request.setValue(try configuration.configuredAPIKey(), forHTTPHeaderField: "xi-api-key")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try encodeRequestBody(text: text, configuration: configuration)
        return request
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

    private struct SpeechRequest: Encodable {
        let text: String
        let modelID: String

        enum CodingKeys: String, CodingKey {
            case text
            case modelID = "model_id"
        }
    }

    /// Body for POST /v1/text-to-dialogue/stream
    /// (https://elevenlabs.io/docs/api-reference/text-to-dialogue/stream).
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

private extension String {
    var nilIfEmpty: String? {
        isEmpty ? nil : self
    }
}
