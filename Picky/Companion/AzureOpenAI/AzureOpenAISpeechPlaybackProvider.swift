//
//  AzureOpenAISpeechPlaybackProvider.swift
//  Picky
//
//  Azure OpenAI text-to-speech provider. This file only implements the
//  pluggable provider; it is intentionally not selected by the default factory.
//

import Foundation

@MainActor
final class AzureOpenAISpeechPlaybackProvider: PickySpeechPlaybackProvider {
    nonisolated static let defaultAPIVersion = "2025-04-01-preview"
    /// Same raw 24kHz 16-bit mono PCM as OpenAI's Speech API.
    static let streamingResponseFormat = "pcm"
    static let streamingSampleRate: Double = 24_000

    let displayName = "Azure OpenAI Text to Speech"
    // Each narration sentence is its own request (with the next one prefetched),
    // so speech starts with the first sentence instead of after the whole reply.
    let supportsIncrementalPlayback = true

    var isSpeaking: Bool {
        playback.isSpeaking
    }

    private let configuration: AzureOpenAIAudioConfiguration
    private let voice: String
    private let instructions: String?
    private let modelName: String?
    private let playback: PickyStreamingSpeechPlayback

    init(
        configuration: AzureOpenAIAudioConfiguration = .fromEnvironment(
            deploymentEnvironmentKey: "AZURE_OPENAI_TTS_DEPLOYMENT_NAME",
            defaultAPIVersion: AzureOpenAISpeechPlaybackProvider.defaultAPIVersion
        ),
        urlSession: URLSession = .shared,
        voice: String = "alloy",
        instructions: String? = nil,
        modelName: String? = nil,
        makePlayer: (() -> any PickyPCMStreamPlaying)? = nil
    ) {
        self.configuration = configuration
        self.voice = voice
        self.instructions = instructions?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
        self.modelName = modelName?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
        self.playback = PickyStreamingSpeechPlayback(
            providerLabel: "Azure",
            sampleRate: Self.streamingSampleRate,
            urlSession: urlSession,
            makePlayer: makePlayer,
            httpError: { AzureOpenAIAudioProviderError.httpError(statusCode: $0, body: $1) }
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
            print("🔊 Azure TTS not configured: \(configuration.missingConfigurationExplanation ?? "unknown missing configuration")")
            return false
        }
        guard configuration.deploymentURL(forAudioPath: "audio/speech") != nil else {
            stopSpeaking()
            print("🔊 Azure TTS invalid endpoint for deployment: \(configuration.deploymentName ?? "<nil>")")
            return false
        }

        print("🔊 Azure TTS request — deployment: \(configuration.deploymentName ?? "<nil>"), model: \(requestModel), voice: \(voice), format: \(Self.streamingResponseFormat), chars: \(trimmedUtterance.count)")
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

    private var requestModel: String {
        modelName ?? configuration.deploymentName ?? "tts-1"
    }

    func makeRequest(input: String) throws -> URLRequest {
        guard let speechURL = configuration.deploymentURL(forAudioPath: "audio/speech") else {
            throw AzureOpenAIAudioProviderError.invalidEndpoint("audio/speech")
        }
        var request = URLRequest(url: speechURL, timeoutInterval: configuration.requestTimeout)
        request.httpMethod = "POST"
        request.setValue(try configuration.configuredAPIKey(), forHTTPHeaderField: "api-key")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(
            SpeechRequest(
                model: requestModel,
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
