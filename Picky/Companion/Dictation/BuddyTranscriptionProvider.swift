//
//  BuddyTranscriptionProvider.swift
//  Picky
//
//  Shared protocol surface for voice transcription backends.
//

import AVFoundation
import Foundation

protocol BuddyStreamingTranscriptionSession: AnyObject {
    var finalTranscriptFallbackDelaySeconds: TimeInterval { get }
    func appendAudioBuffer(_ audioBuffer: AVAudioPCMBuffer)
    func requestFinalTranscript()
    func cancel()
}

/// Spelling hints for one transcription session. The main-agent name is kept
/// apart from the screen-derived terms so the "include screen terms" toggle can
/// only ever switch off what was read from the screen.
struct BuddyTranscriptionHints: Equatable {
    var mainAgentDisplayName: String
    var contextTerms: [String]

    init(
        mainAgentDisplayName: String = PickyMainAgentNamePolicy.defaultName,
        contextTerms: [String] = []
    ) {
        self.mainAgentDisplayName = mainAgentDisplayName
        self.contextTerms = contextTerms
    }
}

protocol BuddyTranscriptionProvider {
    var displayName: String { get }
    var requiresSpeechRecognitionPermission: Bool { get }
    var isConfigured: Bool { get }
    var unavailableExplanation: String? { get }

    func startStreamingSession(
        hints: BuddyTranscriptionHints,
        onTranscriptUpdate: @escaping (String) -> Void,
        onFinalTranscriptReady: @escaping (String) -> Void,
        onError: @escaping (Error) -> Void
    ) async throws -> any BuddyStreamingTranscriptionSession
}

enum BuddyTranscriptionProviderFactory {
    static func makeDefaultProvider(
        settings: PickySettings = PickySettingsStore().load(),
        environment: [String: String] = ProcessInfo.processInfo.environment,
        secretStore: PickySecretStoring = PickySecretStore.shared
    ) -> any BuddyTranscriptionProvider {
        let requestedProvider = providerName(from: settings.sttProvider)
        let vocabulary = PickyTranscriptionVocabulary(settings: settings)

        if requestedProvider == "groq" {
            let language = settings.groqSTTLanguage.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
            let modelName = GroqTranscriptionDefaults.modelName(from: settings)
            let provider = GroqTranscriptionProvider(
                preferredLanguage: language,
                modelName: modelName,
                vocabulary: vocabulary,
                apiKeyProvider: { groqAPIKey(secretStore: secretStore, environment: environment) }
            )
            print("🎙️ Transcription: using provider \(provider.displayName), model: \(modelName), language: \(language ?? "auto")")
            return provider
        }

        if requestedProvider == "openai" {
            let language = settings.openAISTTPreferredLanguage.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
                ?? AzureOpenAIKeychainStore.value(for: "OPENAI_STT_LANGUAGE", environment: environment)
            let modelName = settings.openAISTTModel.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
                ?? AzureOpenAIKeychainStore.value(for: "OPENAI_STT_MODEL", environment: environment)
                ?? OpenAITranscriptionProvider.defaultModelName
            let provider = OpenAITranscriptionProvider(
                configuration: makeOpenAISTTConfiguration(settings: settings, environment: environment, secretStore: secretStore),
                preferredLanguage: language,
                modelName: modelName,
                vocabulary: vocabulary
            )
            print("🎙️ Transcription: using provider \(provider.displayName), model: \(modelName), language: \(language ?? "auto")")
            return provider
        }

        if requestedProvider == "elevenlabs" || requestedProvider == "eleven-labs" {
            let language = settings.elevenLabsSTTLanguage.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
                ?? AzureOpenAIKeychainStore.value(for: "ELEVENLABS_STT_LANGUAGE", environment: environment)
            let modelID = settings.elevenLabsSTTModel.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
                ?? AzureOpenAIKeychainStore.value(for: "ELEVENLABS_STT_MODEL", environment: environment)
                ?? ElevenLabsTranscriptionProvider.defaultModelID
            let apiKey = secretStore.secret(for: .elevenLabsSTTAPIKey)
                ?? (environment.isEmpty ? nil : AzureOpenAIKeychainStore.value(for: "ELEVENLABS_API_KEY", environment: environment))
            let provider = ElevenLabsTranscriptionProvider(
                configuration: ElevenLabsTranscriptionConfiguration(apiKey: apiKey),
                modelID: modelID,
                preferredLanguage: language
            )
            print("🎙️ Transcription: using provider \(provider.displayName), model: \(modelID), language: \(language ?? "auto")")
            return provider
        }

        if requestedProvider == "azure" || requestedProvider == "azure-openai" {
            let language = settings.azureSTTPreferredLanguage.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
            let provider = AzureOpenAITranscriptionProvider(
                configuration: .fromTranscriptionEndpointURL(
                    settings.azureOpenAIEndpoint,
                    apiKey: secretStore.secret(for: .azureOpenAIAPIKey)
                ),
                preferredLanguage: language,
                vocabulary: vocabulary
            )
            print("🎙️ Transcription: using provider \(provider.displayName), language: \(language ?? "auto")")
            return provider
        }

        let provider = AppleSpeechTranscriptionProvider()
        print("🎙️ Transcription: using local provider \(provider.displayName)")
        return provider
    }

    /// Resolves the direct OpenAI STT settings without constructing a provider,
    /// keeping the precedence contract observable without HTTP or audio setup.
    static func makeOpenAISTTConfiguration(
        settings: PickySettings,
        environment: [String: String],
        secretStore: PickySecretStoring = PickySecretStore.shared
    ) -> OpenAIAudioConfiguration {
        let apiKey = secretStore.secret(for: .openAISTTAPIKey)
            ?? AzureOpenAIKeychainStore.value(for: "OPENAI_API_KEY", environment: environment)
        let baseURL = OpenAIAudioConfiguration.parseBaseURLOverride(settings.openAISTTBaseURL)
            ?? OpenAIAudioConfiguration.parseBaseURLOverride(
                AzureOpenAIKeychainStore.value(for: "OPENAI_STT_BASE_URL", environment: environment)
            )
            ?? OpenAIAudioConfiguration.parseBaseURLOverride(
                AzureOpenAIKeychainStore.value(for: "OPENAI_BASE_URL", environment: environment)
            )
            ?? OpenAIAudioConfiguration.defaultBaseURL
        return OpenAIAudioConfiguration(apiKey: apiKey, baseURL: baseURL)
    }

    /// Groq exposes Whisper through an OpenAI-compatible API, so it reuses the
    /// OpenAI provider with a fixed base URL and its own key.
    /// The Settings key (Keychain) wins; `GROQ_API_KEY` is the fallback.
    static func groqAPIKey(secretStore: PickySecretStoring, environment: [String: String]) -> String? {
        secretStore.secret(for: .groqSTTAPIKey)
            ?? (environment.isEmpty ? nil : AzureOpenAIKeychainStore.value(for: "GROQ_API_KEY", environment: environment))
    }

    private static func providerName(from selection: PickyVoiceProviderSelection) -> String? {
        switch selection {
        case .local:
            return "local"
        case .groq:
            return "groq"
        case .openai:
            return "openai"
        case .azure:
            return "azure"
        case .elevenLabs:
            return "elevenlabs"
        case .edge:
            // Edge is playback-only. A stale/corrupt STT setting safely keeps
            // the established local transcription path.
            return "local"
        }
    }
}

private extension String {
    var nilIfEmpty: String? {
        isEmpty ? nil : self
    }
}

enum GroqTranscriptionDefaults {
    static let baseURL = URL(string: "https://api.groq.com/openai")!
    static let displayName = "Groq Speech to Text"
    /// Highest-accuracy Groq Whisper model; the free tier limits are the same
    /// for both Groq Whisper models, so accuracy is the default.
    static let accurateModelName = "whisper-large-v3"
    static let fastModelName = "whisper-large-v3-turbo"
    static let consoleKeysURL = URL(string: "https://console.groq.com/keys")!

    static func modelName(from settings: PickySettings) -> String {
        settings.groqSTTModel.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty ?? accurateModelName
    }
}

/// Groq Whisper through the OpenAI-compatible transcription API. The key is
/// read from Keychain on every use, so saving a new key in Settings applies
/// to the next dictation without rebuilding the voice stack.
final class GroqTranscriptionProvider: BuddyTranscriptionProvider {
    let displayName = GroqTranscriptionDefaults.displayName
    let requiresSpeechRecognitionPermission = false

    private let preferredLanguage: String?
    private let modelName: String
    private let vocabulary: PickyTranscriptionVocabulary?
    private let apiKeyProvider: () -> String?
    private let urlSession: URLSession
    private let audioBudget: PickyGroqAudioBudget
    private let latencyLog: @Sendable (String) -> Void

    init(
        preferredLanguage: String?,
        modelName: String,
        vocabulary: PickyTranscriptionVocabulary?,
        apiKeyProvider: @escaping () -> String?,
        urlSession: URLSession = .shared,
        audioBudget: PickyGroqAudioBudget = .shared,
        latencyLog: @escaping @Sendable (String) -> Void = OpenAITranscriptionProvider.defaultLatencyLog
    ) {
        self.latencyLog = latencyLog
        self.preferredLanguage = preferredLanguage
        self.modelName = modelName
        self.vocabulary = vocabulary
        self.apiKeyProvider = apiKeyProvider
        self.urlSession = urlSession
        self.audioBudget = audioBudget
    }

    var configuration: OpenAIAudioConfiguration {
        OpenAIAudioConfiguration(apiKey: apiKeyProvider(), baseURL: GroqTranscriptionDefaults.baseURL)
    }

    var isConfigured: Bool { configuration.isConfigured }
    var unavailableExplanation: String? { isConfigured ? nil : "Groq speech recognition is missing: api key." }

    func startStreamingSession(
        hints: BuddyTranscriptionHints,
        onTranscriptUpdate: @escaping (String) -> Void,
        onFinalTranscriptReady: @escaping (String) -> Void,
        onError: @escaping (Error) -> Void
    ) async throws -> any BuddyStreamingTranscriptionSession {
        // Groq's limits are shared with meeting transcription, which keeps its own tally of what Picky sent
        // (plan 3.2). A request that succeeded counts; one that failed or was never sent (silence) does not.
        let meter = GroqDictationAudioMeter(budget: audioBudget)
        let session = try await OpenAITranscriptionProvider(
            configuration: configuration,
            preferredLanguage: preferredLanguage,
            modelName: modelName,
            vocabulary: vocabulary,
            displayName: displayName,
            urlSession: urlSession,
            providerIdentity: .groq,
            onRequestSucceeded: { meter.recordSuccessfulRequest() },
            latencyLog: latencyLog
        ).startStreamingSession(
            hints: hints,
            onTranscriptUpdate: onTranscriptUpdate,
            onFinalTranscriptReady: onFinalTranscriptReady,
            onError: onError
        )
        return GroqMeteredTranscriptionSession(wrapping: session, meter: meter)
    }
}

/// Counts the audio a dictation session hands to Groq.
final class GroqDictationAudioMeter: @unchecked Sendable {
    private let budget: PickyGroqAudioBudget
    private let lock = NSLock()
    private var seconds: TimeInterval = 0

    init(budget: PickyGroqAudioBudget) {
        self.budget = budget
    }

    func add(seconds added: TimeInterval) {
        lock.lock()
        seconds += added
        lock.unlock()
    }

    func recordSuccessfulRequest() {
        lock.lock()
        let sent = seconds
        lock.unlock()
        guard sent > 0 else { return }
        budget.record(seconds: PickyGroqAudioBudget.billedSeconds(forAudioSeconds: sent), kind: .dictation)
    }
}

private final class GroqMeteredTranscriptionSession: BuddyStreamingTranscriptionSession {
    private let wrapped: any BuddyStreamingTranscriptionSession
    private let meter: GroqDictationAudioMeter

    init(wrapping wrapped: any BuddyStreamingTranscriptionSession, meter: GroqDictationAudioMeter) {
        self.wrapped = wrapped
        self.meter = meter
    }

    var finalTranscriptFallbackDelaySeconds: TimeInterval { wrapped.finalTranscriptFallbackDelaySeconds }

    func appendAudioBuffer(_ audioBuffer: AVAudioPCMBuffer) {
        let sampleRate = audioBuffer.format.sampleRate
        if sampleRate > 0 { meter.add(seconds: Double(audioBuffer.frameLength) / sampleRate) }
        wrapped.appendAudioBuffer(audioBuffer)
    }

    func requestFinalTranscript() { wrapped.requestFinalTranscript() }
    func cancel() { wrapped.cancel() }
}
