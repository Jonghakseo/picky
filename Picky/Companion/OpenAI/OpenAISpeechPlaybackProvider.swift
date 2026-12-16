//
//  OpenAISpeechPlaybackProvider.swift
//  Picky
//
//  OpenAI direct text-to-speech provider (api.openai.com/v1/audio/speech).
//

import Foundation

@MainActor
final class OpenAISpeechPlaybackProvider: PickySpeechPlaybackProvider {
    static let defaultModelName = "gpt-4o-mini-tts"
    static let defaultVoice = "alloy"
    /// Raw 24kHz 16-bit little-endian mono PCM, the format OpenAI recommends for
    /// the fastest streamed response
    /// (https://developers.openai.com/api/docs/guides/text-to-speech).
    static let streamingResponseFormat = "pcm"
    static let streamingSampleRate: Double = 24_000

    let displayName = "OpenAI Text to Speech"
    // Each narration sentence is its own request (with the next one prefetched),
    // so speech starts with the first sentence instead of after the whole reply.
    let supportsIncrementalPlayback = true

    var isSpeaking: Bool {
        playback.isSpeaking
    }

    private let configuration: OpenAIAudioConfiguration
    // voice/modelName are internal (not private) so tests can assert
    // empty-input normalization to the defaults.
    let voice: String
    private let instructions: String?
    let modelName: String
    private let playback: PickyStreamingSpeechPlayback

    init(
        configuration: OpenAIAudioConfiguration = .fromEnvironment(),
        urlSession: URLSession = .shared,
        voice: String = OpenAISpeechPlaybackProvider.defaultVoice,
        instructions: String? = nil,
        modelName: String = OpenAISpeechPlaybackProvider.defaultModelName,
        makePlayer: (() -> any PickyPCMStreamPlaying)? = nil
    ) {
        self.configuration = configuration
        let trimmedVoice = voice.trimmingCharacters(in: .whitespacesAndNewlines)
        self.voice = trimmedVoice.isEmpty ? OpenAISpeechPlaybackProvider.defaultVoice : trimmedVoice
        self.instructions = instructions?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
        let trimmedModel = modelName.trimmingCharacters(in: .whitespacesAndNewlines)
        self.modelName = trimmedModel.isEmpty ? OpenAISpeechPlaybackProvider.defaultModelName : trimmedModel
        self.playback = PickyStreamingSpeechPlayback(
            providerLabel: "OpenAI",
            sampleRate: Self.streamingSampleRate,
            urlSession: urlSession,
            makePlayer: makePlayer,
            httpError: { OpenAIAudioProviderError.httpError(statusCode: $0, body: $1) }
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
            print("🔊 OpenAI TTS not configured: \(configuration.missingConfigurationExplanation ?? "unknown missing configuration")")
            return false
        }

        print("🔊 OpenAI TTS request — model: \(modelName), voice: \(voice), format: \(Self.streamingResponseFormat), chars: \(trimmedUtterance.count)")
        return playback.speak(
            key: trimmedUtterance,
            request: { try self.makeRequest(input: trimmedUtterance) },
            onFinish: onFinish
        )
    }

    func prefetch(_ utterance: String) {
        let input = utterance.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !input.isEmpty, configuration.isConfigured else { return }
        playback.prefetch(key: input) { try self.makeRequest(input: input) }
    }

    func stopSpeaking() {
        playback.stop()
    }

    func setPlaybackMilestoneHandler(_ handler: ((PickySpeechPlaybackMilestone) -> Void)?) {
        playback.milestoneHandler = handler
    }

    func makeRequest(input: String) throws -> URLRequest {
        var request = URLRequest(url: configuration.audioURL(forPath: "audio/speech"), timeoutInterval: configuration.requestTimeout)
        request.httpMethod = "POST"
        request.setValue("Bearer \(try configuration.configuredAPIKey())", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(
            SpeechRequest(
                model: modelName,
                input: input,
                voice: voice,
                responseFormat: Self.streamingResponseFormat,
                instructions: instructions
            )
        )
        return request
    }

    private struct SpeechRequest: Encodable {
        let model: String
        let input: String
        let voice: String
        let responseFormat: String
        let instructions: String?

        enum CodingKeys: String, CodingKey {
            case model
            case input
            case voice
            case responseFormat = "response_format"
            case instructions
        }
    }
}

private extension String {
    var nilIfEmpty: String? {
        isEmpty ? nil : self
    }
}
