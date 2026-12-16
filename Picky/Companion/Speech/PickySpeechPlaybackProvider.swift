//
//  PickySpeechPlaybackProvider.swift
//  Picky
//
//  Shared abstraction for spoken response playback. The default implementation
//  keeps the existing local macOS speech path, while remote providers can plug
//  in later without changing CompanionManager's voice-state orchestration.
//

import AppKit
import Foundation

@MainActor
protocol PickySpeechPlaybackProvider: AnyObject {
    var displayName: String { get }
    var isSpeaking: Bool { get }
    /// Whether this provider can synthesize sentence-sized utterances quickly enough
    /// to start a streamed assistant response before its final reply arrives.
    var supportsIncrementalPlayback: Bool { get }

    @discardableResult
    func speak(_ utterance: String, onFinish: @escaping (Bool) -> Void) -> Bool
    func stopSpeaking()

    /// Optionally warm the audio for an utterance that is expected to be spoken
    /// soon (e.g. the next queued narration sentence), so its network/synthesis
    /// latency overlaps the currently playing sentence instead of adding a gap.
    /// Default is a no-op; providers with per-request remote synthesis override it.
    func prefetch(_ utterance: String)

    /// Called when the user starts talking, a few seconds before a spoken reply
    /// is likely. Providers with a costly first connection open it here.
    /// Default is a no-op.
    func prepareForUpcomingSpeech()

    /// Names the reply the next `speak` belongs to (its context id), or nil for
    /// an utterance that belongs to no reply. A provider that can change voice
    /// between utterances uses it to keep one reply in one voice. Default is a no-op.
    func setCurrentReply(_ replyID: String?)

    /// Diagnostics only (`picky-debug latency`): reports when the utterance the
    /// latest `speak` started finished synthesis or began to sound. A provider
    /// reports only for that utterance, never for a prefetch or a stopped one.
    /// Default is a no-op.
    func setPlaybackMilestoneHandler(_ handler: ((PickySpeechPlaybackMilestone) -> Void)?)
}

extension PickySpeechPlaybackProvider {
    var supportsIncrementalPlayback: Bool { false }
    func prefetch(_ utterance: String) {}
    func prepareForUpcomingSpeech() {}
    func setCurrentReply(_ replyID: String?) {}
    func setPlaybackMilestoneHandler(_ handler: ((PickySpeechPlaybackMilestone) -> Void)?) {}
}

/// Where an utterance's audio got to. `audioStarted` is the closest point each
/// provider can observe to the first sound: Edge's player started, the first
/// streamed PCM buffer was queued on the running output, or the system voice
/// is about to speak its first word.
struct PickySpeechPlaybackMilestone: Equatable {
    enum Kind: String {
        case synthesisFinished
        case audioStarted
    }

    let kind: Kind
    /// Short provider label for the trace, such as `edge` or `system`.
    let provider: String
}

enum PickySpeechPlaybackProviderFactory {
    @MainActor
    static func makeDefaultProvider(
        settings: PickySettings = PickySettingsStore().load(),
        environment: [String: String] = ProcessInfo.processInfo.environment,
        secretStore: PickySecretStoring = PickySecretStore.shared
    ) -> any PickySpeechPlaybackProvider {
        guard settings.ttsEnabled else {
            let provider = PickyMutedSpeechPlaybackProvider()
            print("🔇 TTS: spoken replies disabled")
            return provider
        }

        let requestedProvider = providerName(from: settings.ttsProvider)

        if requestedProvider == "openai" {
            let provider = OpenAISpeechPlaybackProvider(
                configuration: makeOpenAITTSConfiguration(settings: settings, environment: environment, secretStore: secretStore),
                voice: openAITTSVoice(settings: settings, environment: environment),
                instructions: AzureOpenAIKeychainStore.value(for: "OPENAI_TTS_INSTRUCTIONS", environment: environment),
                modelName: openAITTSModel(settings: settings, environment: environment)
            )
            let fallback = PickyFallbackSpeechPlaybackProvider(
                primary: gatedWhileMuted(provider, settings: settings),
                fallback: PickySystemSpeechPlaybackProvider()
            )
            print("🔊 TTS: using provider \(fallback.displayName)")
            return fallback
        }

        if requestedProvider == "azure" || requestedProvider == "azure-openai" {
            let provider = AzureOpenAISpeechPlaybackProvider(
                configuration: makeAzureOpenAITTSConfiguration(settings: settings, environment: environment, secretStore: secretStore),
                voice: azureOpenAITTSVoice(settings: settings, environment: environment),
                instructions: AzureOpenAIKeychainStore.value(for: "AZURE_OPENAI_TTS_INSTRUCTIONS", environment: environment),
                modelName: AzureOpenAIKeychainStore.value(for: "AZURE_OPENAI_TTS_MODEL", environment: environment)
            )
            let fallback = PickyFallbackSpeechPlaybackProvider(
                primary: gatedWhileMuted(provider, settings: settings),
                fallback: PickySystemSpeechPlaybackProvider()
            )
            print("🔊 TTS: using provider \(fallback.displayName)")
            return fallback
        }

        if requestedProvider == "elevenlabs" || requestedProvider == "eleven-labs" {
            let provider = ElevenLabsSpeechPlaybackProvider(
                configuration: makeElevenLabsTTSConfiguration(settings: settings, environment: environment, secretStore: secretStore)
            )
            let fallback = PickyFallbackSpeechPlaybackProvider(
                primary: gatedWhileMuted(provider, settings: settings),
                fallback: PickySystemSpeechPlaybackProvider()
            )
            print("🔊 TTS: using provider \(fallback.displayName)")
            return fallback
        }

        if requestedProvider == "edge" {
            let provider = EdgeTTSSpeechPlaybackProvider(voice: settings.edgeTTSVoice)
            let fallback = PickyFallbackSpeechPlaybackProvider(
                primary: provider,
                fallback: PickySystemSpeechPlaybackProvider()
            )
            print("🔊 TTS: using provider \(fallback.displayName)")
            return fallback
        }

        let provider = PickySystemSpeechPlaybackProvider()
        print("🔊 TTS: using local provider \(provider.displayName)")
        return provider
    }

    /// Paid synthesis is skipped while the Mac is muted, when the user opted in.
    private static func gatedWhileMuted(
        _ provider: any PickySpeechPlaybackProvider,
        settings: PickySettings
    ) -> any PickySpeechPlaybackProvider {
        guard settings.ttsSkipWhileMuted else { return provider }
        return PickyOutputSilenceGatedSpeechPlaybackProvider(paid: provider)
    }

    static func makeAzureOpenAITTSConfiguration(
        settings: PickySettings,
        environment: [String: String],
        secretStore: PickySecretStoring = PickySecretStore.shared
    ) -> AzureOpenAIAudioConfiguration {
        let configuredTTSEndpoint = trimmedNonEmpty(settings.azureOpenAITTSEndpoint)
        let configuredTTSAPIKey = secretStore.secret(for: .azureOpenAITTSAPIKey)
        let fallbackAPIKey = configuredTTSAPIKey
            ?? secretStore.secret(for: .azureOpenAIAPIKey)
            ?? AzureOpenAIKeychainStore.value(for: "AZURE_OPENAI_API_KEY", environment: environment)
        let fallbackDeploymentName = AzureOpenAIKeychainStore.value(for: "AZURE_OPENAI_TTS_DEPLOYMENT_NAME", environment: environment)
            ?? AzureOpenAIKeychainStore.value(for: "AZURE_OPENAI_DEPLOYMENT_NAME", environment: environment)

        if configuredTTSEndpoint != nil || configuredTTSAPIKey != nil {
            return .fromSpeechEndpointURL(
                configuredTTSEndpoint,
                apiKey: fallbackAPIKey,
                fallbackDeploymentName: fallbackDeploymentName,
                defaultAPIVersion: AzureOpenAISpeechPlaybackProvider.defaultAPIVersion
            )
        }

        return .fromEnvironment(
            deploymentEnvironmentKey: "AZURE_OPENAI_TTS_DEPLOYMENT_NAME",
            defaultAPIVersion: AzureOpenAISpeechPlaybackProvider.defaultAPIVersion,
            environment: environment
        )
    }

    static func azureOpenAITTSVoice(
        settings: PickySettings,
        environment: [String: String]
    ) -> String {
        trimmedNonEmpty(settings.azureOpenAITTSVoice)
            ?? AzureOpenAIKeychainStore.value(for: "AZURE_OPENAI_TTS_VOICE", environment: environment)
            ?? AzureOpenAIKeychainStore.value(for: "PICKY_TTS_VOICE", environment: environment)
            ?? "nova"
    }

    static func makeOpenAITTSConfiguration(
        settings: PickySettings,
        environment: [String: String],
        secretStore: PickySecretStoring = PickySecretStore.shared
    ) -> OpenAIAudioConfiguration {
        let apiKey = secretStore.secret(for: .openAITTSAPIKey)
            ?? secretStore.secret(for: .openAISTTAPIKey)
            ?? AzureOpenAIKeychainStore.value(for: "OPENAI_API_KEY", environment: environment)
        let baseURL = OpenAIAudioConfiguration.parseBaseURLOverride(settings.openAITTSBaseURL)
            ?? OpenAIAudioConfiguration.parseBaseURLOverride(
                AzureOpenAIKeychainStore.value(for: "OPENAI_TTS_BASE_URL", environment: environment)
            )
            ?? OpenAIAudioConfiguration.parseBaseURLOverride(
                AzureOpenAIKeychainStore.value(for: "OPENAI_BASE_URL", environment: environment)
            )
            ?? OpenAIAudioConfiguration.defaultBaseURL
        return OpenAIAudioConfiguration(apiKey: apiKey, baseURL: baseURL)
    }

    static func openAITTSVoice(
        settings: PickySettings,
        environment: [String: String]
    ) -> String {
        trimmedNonEmpty(settings.openAITTSVoice)
            ?? AzureOpenAIKeychainStore.value(for: "OPENAI_TTS_VOICE", environment: environment)
            ?? OpenAISpeechPlaybackProvider.defaultVoice
    }

    static func openAITTSModel(
        settings: PickySettings,
        environment: [String: String]
    ) -> String {
        trimmedNonEmpty(settings.openAITTSModel)
            ?? AzureOpenAIKeychainStore.value(for: "OPENAI_TTS_MODEL", environment: environment)
            ?? OpenAISpeechPlaybackProvider.defaultModelName
    }

    static func makeElevenLabsTTSConfiguration(
        settings: PickySettings,
        environment: [String: String],
        secretStore: PickySecretStoring = PickySecretStore.shared
    ) -> ElevenLabsSpeechConfiguration {
        let baseURLString = trimmedNonEmpty(settings.elevenLabsTTSBaseURL)
            ?? AzureOpenAIKeychainStore.value(for: "ELEVENLABS_BASE_URL", environment: environment)
        let baseURL = baseURLString.flatMap(URL.init(string:)) ?? URL(string: "https://api.elevenlabs.io")!

        return ElevenLabsSpeechConfiguration(
            apiKey: secretStore.secret(for: .elevenLabsTTSAPIKey)
                ?? secretStore.secret(for: .elevenLabsSTTAPIKey)
                ?? AzureOpenAIKeychainStore.value(for: "ELEVENLABS_API_KEY", environment: environment),
            voiceID: trimmedNonEmpty(settings.elevenLabsTTSVoiceID)
                ?? AzureOpenAIKeychainStore.value(for: "ELEVENLABS_VOICE_ID", environment: environment)
                ?? ElevenLabsSpeechConfiguration.defaultVoiceID,
            modelID: trimmedNonEmpty(settings.elevenLabsTTSModel)
                ?? AzureOpenAIKeychainStore.value(for: "ELEVENLABS_MODEL_ID", environment: environment)
                ?? ElevenLabsSpeechConfiguration.defaultModelID,
            outputFormat: trimmedNonEmpty(settings.elevenLabsTTSOutputFormat)
                ?? AzureOpenAIKeychainStore.value(for: "ELEVENLABS_OUTPUT_FORMAT", environment: environment)
                ?? "mp3_44100_128",
            baseURL: baseURL
        )
    }

    private static func trimmedNonEmpty(_ value: String) -> String? {
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }

    private static func providerName(from selection: PickyVoiceProviderSelection) -> String? {
        switch selection {
        case .local:
            return "local"
        case .openai:
            return "openai"
        case .azure:
            return "azure"
        case .elevenLabs:
            return "elevenlabs"
        case .edge:
            return "edge"
        case .groq:
            // Groq is transcription-only; a stale TTS value keeps local playback.
            return "local"
        }
    }
}

@MainActor
final class PickyMutedSpeechPlaybackProvider: PickySpeechPlaybackProvider {
    static let minimumDisplayDuration: TimeInterval = 2.5
    static let maximumDisplayDuration: TimeInterval = 6.0
    private static let charactersPerSecond: Double = 10.0

    let displayName = "Off"
    private(set) var isSpeaking = false

    private var finishTask: Task<Void, Never>?

    @discardableResult
    func speak(_ utterance: String, onFinish: @escaping (Bool) -> Void) -> Bool {
        stopSpeaking()
        isSpeaking = true

        let displayDuration = Self.displayDuration(for: utterance)
        finishTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(displayDuration * 1_000_000_000))
            guard !Task.isCancelled else { return }
            await MainActor.run { [weak self] in
                guard let self, self.isSpeaking else { return }
                self.isSpeaking = false
                self.finishTask = nil
                onFinish(true)
            }
        }
        return true
    }

    func stopSpeaking() {
        finishTask?.cancel()
        finishTask = nil
        isSpeaking = false
    }

    static func displayDuration(for utterance: String) -> TimeInterval {
        let visibleCharacterCount = utterance.trimmingCharacters(in: .whitespacesAndNewlines).count
        guard visibleCharacterCount > 0 else { return minimumDisplayDuration }
        let estimated = Double(visibleCharacterCount) / charactersPerSecond
        return min(max(estimated, minimumDisplayDuration), maximumDisplayDuration)
    }
}

@MainActor
final class PickyFallbackSpeechPlaybackProvider: PickySpeechPlaybackProvider {
    let displayName: String

    var isSpeaking: Bool {
        // Report only real provider playback/request activity. `activeSpeechID`
        // is an internal callback guard; treating it as speaking means the
        // manager's polling safety net can never recover when a provider drops
        // its finish callback after playback has already stopped, leaving the
        // cursor response bubble stuck in `.responding`.
        primary.isSpeaking || fallback.isSpeaking
    }

    /// Incremental playback survives failover only when both the primary and the
    /// fallback can stream sentence-sized utterances. Without forwarding this, an
    /// incremental primary (e.g. Edge/System) collapses to the protocol default
    /// `false`, and CompanionManager routes narration through the non-incremental
    /// final-reply path — desyncing visual narration from spoken audio.
    var supportsIncrementalPlayback: Bool {
        primary.supportsIncrementalPlayback && fallback.supportsIncrementalPlayback
    }

    /// Warm both providers so the sentence's audio is ready regardless of which one
    /// ends up playing after a possible primary failover. No-op on providers that
    /// do not implement prefetch.
    func prefetch(_ utterance: String) {
        // A reply that already moved to the fallback voice will not use the primary's audio.
        if !isCurrentReplyOnFallback { primary.prefetch(utterance) }
        fallback.prefetch(utterance)
    }

    /// The primary and the fallback sound like different people (an Edge voice
    /// and the macOS voice). Once the primary fails inside a reply, the rest of
    /// that reply stays on the fallback, so the listener hears one voice change
    /// at most and never a switch back mid-reply. The next reply tries the
    /// primary again.
    func setCurrentReply(_ replyID: String?) {
        currentReplyID = replyID
        if fallbackReplyID != replyID { fallbackReplyID = nil }
    }

    private var isCurrentReplyOnFallback: Bool {
        guard let currentReplyID else { return false }
        return fallbackReplyID == currentReplyID
    }

    func prepareForUpcomingSpeech() {
        primary.prepareForUpcomingSpeech()
        fallback.prepareForUpcomingSpeech()
    }

    func setPlaybackMilestoneHandler(_ handler: ((PickySpeechPlaybackMilestone) -> Void)?) {
        primary.setPlaybackMilestoneHandler(handler)
        fallback.setPlaybackMilestoneHandler(handler)
    }

    // Internal (not private) so factory routing tests can assert the wiring.
    let primary: any PickySpeechPlaybackProvider
    let fallback: any PickySpeechPlaybackProvider
    private var activeSpeechID: UUID?
    private var currentReplyID: String?
    /// The reply whose remaining sentences go straight to the fallback.
    private var fallbackReplyID: String?

    init(primary: any PickySpeechPlaybackProvider, fallback: any PickySpeechPlaybackProvider) {
        self.primary = primary
        self.fallback = fallback
        self.displayName = "\(primary.displayName) + \(fallback.displayName) fallback"
    }

    @discardableResult
    func speak(_ utterance: String, onFinish: @escaping (Bool) -> Void) -> Bool {
        // Only halt the fallback here. The primary provider cancels its own prior
        // playback inside speak() while first reclaiming this sentence's prefetched
        // audio; calling primary.stopSpeaking() up front would clear that warmed
        // cache and force a full re-synthesis, defeating incremental prefetch.
        fallback.stopSpeaking()

        let speechID = UUID()
        activeSpeechID = speechID

        let replyID = currentReplyID
        guard !isCurrentReplyOnFallback else {
            return startFallback(speechID: speechID, utterance: utterance, onFinish: onFinish)
        }

        let startedPrimary = primary.speak(utterance) { [weak self] didFinish in
            Task { @MainActor [weak self] in
                self?.handlePrimaryFinished(
                    speechID: speechID,
                    utterance: utterance,
                    replyID: replyID,
                    didFinish: didFinish,
                    onFinish: onFinish
                )
            }
        }

        guard startedPrimary else {
            fallbackReplyID = replyID
            return startFallback(speechID: speechID, utterance: utterance, onFinish: onFinish)
        }
        return true
    }

    func stopSpeaking() {
        activeSpeechID = nil
        primary.stopSpeaking()
        fallback.stopSpeaking()
    }

    private func handlePrimaryFinished(
        speechID: UUID,
        utterance: String,
        replyID: String?,
        didFinish: Bool,
        onFinish: @escaping (Bool) -> Void
    ) {
        guard activeSpeechID == speechID else { return }
        guard !didFinish else {
            activeSpeechID = nil
            onFinish(true)
            return
        }

        fallbackReplyID = replyID
        print("🔊 TTS primary failed — falling back to \(fallback.displayName)")
        _ = startFallback(speechID: speechID, utterance: utterance, onFinish: onFinish)
    }

    @discardableResult
    private func startFallback(
        speechID: UUID,
        utterance: String,
        onFinish: @escaping (Bool) -> Void
    ) -> Bool {
        guard activeSpeechID == speechID else { return false }
        primary.stopSpeaking()

        let startedFallback = fallback.speak(utterance) { [weak self] didFinish in
            Task { @MainActor [weak self] in
                guard self?.activeSpeechID == speechID else { return }
                self?.activeSpeechID = nil
                onFinish(didFinish)
            }
        }

        guard startedFallback else {
            activeSpeechID = nil
            onFinish(false)
            return false
        }
        return true
    }
}

// NSSpeechSynthesizer is deprecated but stays: AVSpeechSynthesizer does not follow the system voice
// (tried and reverted in 906269fa). Its deprecation warnings are silenced on the declarations that use it.
@diagnose(DeprecatedDeclaration, as: ignored)
@MainActor
protocol PickyNSSpeechSynthesizing: AnyObject {
    var delegate: NSSpeechSynthesizerDelegate? { get set }
    var isSpeaking: Bool { get }

    @discardableResult
    func startSpeaking(_ string: String) -> Bool
    func stopSpeaking()
}

@diagnose(DeprecatedDeclaration, as: ignored)
extension NSSpeechSynthesizer: PickyNSSpeechSynthesizing {}

@diagnose(DeprecatedDeclaration, as: ignored)
@MainActor
private final class PickySilentNSSpeechSynthesizer: PickyNSSpeechSynthesizing {
    var delegate: NSSpeechSynthesizerDelegate?
    private(set) var isSpeaking = false

    @discardableResult
    func startSpeaking(_ string: String) -> Bool {
        isSpeaking = true
        return true
    }

    func stopSpeaking() {
        isSpeaking = false
    }
}

@diagnose(DeprecatedDeclaration, as: ignored)
private final class PickyNSSpeechSynthesizerDelegate: NSObject, NSSpeechSynthesizerDelegate {
    private let onFinish: @MainActor (Bool) -> Void
    private let onWillSpeakWord: @MainActor () -> Void

    init(onWillSpeakWord: @escaping @MainActor () -> Void = {}, onFinish: @escaping @MainActor (Bool) -> Void) {
        self.onWillSpeakWord = onWillSpeakWord
        self.onFinish = onFinish
    }

    func speechSynthesizer(_ sender: NSSpeechSynthesizer, willSpeakWord characterRange: NSRange, of string: String) {
        Task { @MainActor [onWillSpeakWord] in
            onWillSpeakWord()
        }
    }

    func speechSynthesizer(_ sender: NSSpeechSynthesizer, didFinishSpeaking finishedSpeaking: Bool) {
        PickyLog.notice(.speech, prefix: "🔊 Picky speech —", message: "system provider delegate didFinish finished=\(finishedSpeaking) synthesizerSpeaking=\(sender.isSpeaking)")
        Task { @MainActor [onFinish] in
            onFinish(finishedSpeaking)
        }
    }
}

enum PickySpeechPlaybackPreparation {
    /// Short pre-roll for macOS system speech. Keep the pause outside the text
    /// stream: embedded commands such as `[[slnc N]]` create speech markers,
    /// and those markers can trigger invalid-range errors in Apple's TTS stack.
    static let prerollSilenceMilliseconds = 500
    static let prerollSilenceSeconds = TimeInterval(prerollSilenceMilliseconds) / 1_000

    static func prepareForPlayback(_ utterance: String) -> String {
        utterance
    }
}

@MainActor
final class PickySystemSpeechPlaybackProvider: PickySpeechPlaybackProvider {
    let displayName = "macOS Speech"
    let supportsIncrementalPlayback = true

    private(set) var isSpeaking = false

    private let speechSynthesizer: any PickyNSSpeechSynthesizing
    private let prerollDelay: TimeInterval
    private let suppressAudioOutput: Bool
    private let suppressedPlaybackDuration: TimeInterval
    private var speechSynthesizerDelegate: PickyNSSpeechSynthesizerDelegate?
    private var activeSpeechID: UUID?
    private var onFinish: ((Bool) -> Void)?
    private var prerollTask: Task<Void, Never>?
    private var milestoneHandler: ((PickySpeechPlaybackMilestone) -> Void)?
    private var audioStartedSpeechID: UUID?

    @diagnose(DeprecatedDeclaration, as: ignored)
    init(
        speechSynthesizer: (any PickyNSSpeechSynthesizing)? = nil,
        prerollDelay: TimeInterval = PickySpeechPlaybackPreparation.prerollSilenceSeconds,
        suppressAudioOutput: Bool? = nil,
        suppressedPlaybackDuration: TimeInterval = 0.01
    ) {
        let isRunningUnitTests = PickyRuntimeEnvironment.isRunningUnitTests
        let resolvedSpeechSynthesizer: any PickyNSSpeechSynthesizing = speechSynthesizer
            ?? (isRunningUnitTests ? PickySilentNSSpeechSynthesizer() : NSSpeechSynthesizer())

        self.speechSynthesizer = resolvedSpeechSynthesizer
        self.prerollDelay = max(0, prerollDelay)
        self.suppressAudioOutput = suppressAudioOutput
            ?? (isRunningUnitTests && (speechSynthesizer == nil || resolvedSpeechSynthesizer is NSSpeechSynthesizer))
        self.suppressedPlaybackDuration = max(0, suppressedPlaybackDuration)
    }

    @discardableResult
    func speak(_ utterance: String, onFinish: @escaping (Bool) -> Void) -> Bool {
        let trimmedUtterance = utterance.trimmingCharacters(in: .whitespacesAndNewlines)
        PickyLog.notice(.speech, prefix: "🔊 Picky speech —", message: "system provider speak requested chars=\(utterance.count) trimmedChars=\(trimmedUtterance.count) existingSpeaking=\(isSpeaking) engineSpeaking=\(speechSynthesizer.isSpeaking)")
        stopSpeaking()
        guard !trimmedUtterance.isEmpty else {
            PickyLog.notice(.speech, prefix: "🔊 Picky speech —", message: "system provider refused empty utterance")
            return false
        }

        let speechID = UUID()
        let preparedUtterance = PickySpeechPlaybackPreparation.prepareForPlayback(trimmedUtterance)

        let delegate = PickyNSSpeechSynthesizerDelegate(onWillSpeakWord: { [weak self] in
            self?.noteFirstWord(speechID: speechID)
        }, onFinish: { [weak self] didFinish in
            self?.handleDelegateFinish(speechID: speechID, didFinish: didFinish)
        })
        speechSynthesizer.delegate = delegate
        speechSynthesizerDelegate = delegate
        activeSpeechID = speechID
        self.onFinish = onFinish
        isSpeaking = true

        guard prerollDelay > 0 else {
            return startPreparedSpeech(speechID: speechID, utterance: preparedUtterance, originalCharacterCount: trimmedUtterance.count)
        }

        PickyLog.notice(.speech, prefix: "🔊 Picky speech —", message: "system provider preroll scheduled speechID=\(speechID) delayMs=\(Int(prerollDelay * 1000)) chars=\(trimmedUtterance.count)")
        let delay = prerollDelay
        prerollTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000))
            guard !Task.isCancelled else { return }
            await MainActor.run { [weak self] in
                guard let self, self.activeSpeechID == speechID else { return }
                self.prerollTask = nil
                _ = self.startPreparedSpeech(speechID: speechID, utterance: preparedUtterance, originalCharacterCount: trimmedUtterance.count)
            }
        }
        return true
    }

    @discardableResult
    private func startPreparedSpeech(speechID: UUID, utterance: String, originalCharacterCount: Int) -> Bool {
        if suppressAudioOutput {
            PickyLog.notice(.speech, prefix: "🔇 Picky speech —", message: "system provider suppressed audio during unit tests speechID=\(speechID) chars=\(originalCharacterCount)")
            let duration = suppressedPlaybackDuration
            prerollTask = Task { [weak self] in
                try? await Task.sleep(nanoseconds: UInt64(duration * 1_000_000_000))
                guard !Task.isCancelled else { return }
                await MainActor.run { [weak self] in
                    guard let self, self.activeSpeechID == speechID else { return }
                    self.prerollTask = nil
                    self.handleDelegateFinish(speechID: speechID, didFinish: true)
                }
            }
            return true
        }

        let started = speechSynthesizer.startSpeaking(utterance)
        PickyLog.notice(.speech, prefix: "🔊 Picky speech —", message: "system provider start result=\(started) speechID=\(speechID) chars=\(originalCharacterCount) preparedChars=\(utterance.count) speakingAfterStart=\(speechSynthesizer.isSpeaking)")

        guard started else {
            let finish = onFinish
            clearActiveSpeech()
            finish?(false)
            return false
        }
        return true
    }

    func stopSpeaking() {
        PickyLog.notice(.speech, prefix: "🔊 Picky speech —", message: "system provider stop requested active=\(activeSpeechID?.uuidString ?? "none") speakingBefore=\(isSpeaking) engineSpeakingBefore=\(speechSynthesizer.isSpeaking) hasDelegate=\(speechSynthesizerDelegate != nil)")
        prerollTask?.cancel()
        prerollTask = nil
        speechSynthesizer.delegate = nil
        speechSynthesizer.stopSpeaking()
        clearActiveSpeech()
        PickyLog.notice(.speech, prefix: "🔊 Picky speech —", message: "system provider stop completed speakingAfter=\(isSpeaking) engineSpeakingAfter=\(speechSynthesizer.isSpeaking)")
    }

    func setPlaybackMilestoneHandler(_ handler: ((PickySpeechPlaybackMilestone) -> Void)?) {
        milestoneHandler = handler
    }

    /// The system voice has no "started" callback; its first word is the first sound.
    private func noteFirstWord(speechID: UUID) {
        guard activeSpeechID == speechID, audioStartedSpeechID != speechID else { return }
        audioStartedSpeechID = speechID
        milestoneHandler?(PickySpeechPlaybackMilestone(kind: .audioStarted, provider: "system"))
    }

    func handleDelegateFinish(speechID: UUID, didFinish: Bool) {
        guard activeSpeechID == speechID else {
            PickyLog.notice(.speech, prefix: "🔊 Picky speech —", message: "system provider ignored stale delegate finish=\(didFinish) staleSpeechID=\(speechID) active=\(activeSpeechID?.uuidString ?? "none")")
            return
        }
        PickyLog.notice(.speech, prefix: "🔊 Picky speech —", message: "system provider finish closure didFinish=\(didFinish) speechID=\(speechID) currentSpeaking=\(isSpeaking) engineSpeaking=\(speechSynthesizer.isSpeaking)")
        let finish = onFinish
        clearActiveSpeech()
        finish?(didFinish)
    }

    private func clearActiveSpeech() {
        isSpeaking = false
        prerollTask?.cancel()
        prerollTask = nil
        speechSynthesizer.delegate = nil
        speechSynthesizerDelegate = nil
        activeSpeechID = nil
        onFinish = nil
    }
}
