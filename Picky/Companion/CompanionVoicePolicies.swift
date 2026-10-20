//
//  CompanionVoicePolicies.swift
//  Picky
//
//  Pure voice presentation and provider-reload policies.
//

import Foundation

enum CompanionVoiceState {
    case idle
    case listening
    case processing
    case responding
}

enum CompanionVoicePromptBubbleState: Equatable {
    private static let recognizedPromptPreviewCharacterLimit = 280

    case hidden
    case recognizing
    case recognized(String)

    var isVisible: Bool {
        if case .recognized = self { return true }
        return false
    }

    var displayText: String {
        switch self {
        case .hidden, .recognizing:
            return ""
        case .recognized(let prompt):
            return Self.truncatedPreviewText(for: prompt)
        }
    }

    private static func truncatedPreviewText(for prompt: String) -> String {
        guard prompt.count > recognizedPromptPreviewCharacterLimit else { return prompt }

        let previewEndIndex = prompt.index(prompt.startIndex, offsetBy: recognizedPromptPreviewCharacterLimit)
        return String(prompt[..<previewEndIndex])
            .trimmingCharacters(in: .whitespacesAndNewlines) + "…"
    }
}

struct CompanionVoicePresentationState: Equatable {
    let voiceState: CompanionVoiceState
    let promptBubbleState: CompanionVoicePromptBubbleState
}

/// Single derivation of the cursor's voice state.
///
/// The cursor color must come from one pure function, not from scattered
/// writes: every axis that can claim the cursor is resolved here with one
/// fixed priority — live capture > speech playback > waiting > idle.
/// Because `listening` is anchored on the raw capture flags (physical PTT
/// key, active recording), late asynchronous cleanup of a previous turn can
/// never downgrade an actively captured cursor, no matter how it interleaves.
enum PickyCursorVoiceStatePolicy {
    struct Inputs {
        /// Projection of `PickyVoiceInteractionMachine` (voice-owned turns).
        var machineState: CompanionVoiceState
        /// PTT key held, keyboard-shortcut recording, or mic-button recording.
        var isCapturingVoiceInput: Bool
        /// STT is finalizing a transcript or the recorder is preparing.
        var isFinalizingTranscript: Bool
        /// A voice-owned agent response is in flight (`pendingAgentResponseStartedAt`).
        var hasPendingAgentResponse: Bool
        /// Canonical interaction reducer output is `.speaking`.
        var isCoordinatorSpeaking: Bool
        /// Canonical Quick Input / CLI turn is waiting with cursor presentation.
        var isWaitingForCursorResponse: Bool
    }

    static func resolve(_ inputs: Inputs) -> CompanionVoiceState {
        if inputs.isCapturingVoiceInput || inputs.machineState == .listening {
            return .listening
        }
        if inputs.machineState == .responding || inputs.isCoordinatorSpeaking {
            return .responding
        }
        if inputs.machineState == .processing
            || inputs.isFinalizingTranscript
            || inputs.hasPendingAgentResponse
            || inputs.isWaitingForCursorResponse {
            return .processing
        }
        return .idle
    }
}

/// The subset of persisted settings that changes the live STT/TTS providers.
/// Settings saves are global, so unrelated edits (for example the main model)
/// must not rebuild the voice stack or interrupt an active cursor reply.
struct PickyVoiceProviderSettings: Equatable {
    let sttProvider: PickyVoiceProviderSelection
    let ttsProvider: PickyVoiceProviderSelection
    let ttsEnabled: Bool
    let edgeTTSVoice: String
    let azureOpenAIEndpoint: String
    let azureOpenAIAPIKey: String
    let azureOpenAITTSEndpoint: String
    let azureOpenAITTSAPIKey: String
    let azureOpenAITTSVoice: String
    let azureSTTPreferredLanguage: String
    let openAITTSAPIKey: String
    let openAITTSVoice: String
    let openAITTSModel: String
    let openAISTTAPIKey: String
    let openAISTTModel: String
    let openAISTTPreferredLanguage: String
    let openAITTSBaseURL: String
    let openAISTTBaseURL: String
    let elevenLabsTTSAPIKey: String
    let elevenLabsTTSVoiceID: String
    let elevenLabsTTSModel: String
    let elevenLabsTTSOutputFormat: String
    let elevenLabsTTSBaseURL: String
    let elevenLabsSTTAPIKey: String
    let elevenLabsSTTModel: String
    let elevenLabsSTTLanguage: String
    let groqSTTModel: String
    let groqSTTLanguage: String
    let sttVocabulary: String
    let sttIncludesContextTerms: Bool

    /// API keys come from the Keychain, so saving one there changes the
    /// snapshot and rebuilds the voice stack.
    init(_ settings: PickySettings, secretStore: PickySecretStoring = PickySecretStore.shared) {
        sttProvider = settings.sttProvider
        ttsProvider = settings.ttsProvider
        ttsEnabled = settings.ttsEnabled
        edgeTTSVoice = settings.edgeTTSVoice
        azureOpenAIEndpoint = settings.azureOpenAIEndpoint
        azureOpenAIAPIKey = secretStore.secret(for: .azureOpenAIAPIKey) ?? ""
        azureOpenAITTSEndpoint = settings.azureOpenAITTSEndpoint
        azureOpenAITTSAPIKey = secretStore.secret(for: .azureOpenAITTSAPIKey) ?? ""
        azureOpenAITTSVoice = settings.azureOpenAITTSVoice
        azureSTTPreferredLanguage = settings.azureSTTPreferredLanguage
        openAITTSAPIKey = secretStore.secret(for: .openAITTSAPIKey) ?? ""
        openAITTSVoice = settings.openAITTSVoice
        openAITTSModel = settings.openAITTSModel
        openAISTTAPIKey = secretStore.secret(for: .openAISTTAPIKey) ?? ""
        openAISTTModel = settings.openAISTTModel
        openAISTTPreferredLanguage = settings.openAISTTPreferredLanguage
        openAITTSBaseURL = settings.openAITTSBaseURL
        openAISTTBaseURL = settings.openAISTTBaseURL
        elevenLabsTTSAPIKey = secretStore.secret(for: .elevenLabsTTSAPIKey) ?? ""
        elevenLabsTTSVoiceID = settings.elevenLabsTTSVoiceID
        elevenLabsTTSModel = settings.elevenLabsTTSModel
        elevenLabsTTSOutputFormat = settings.elevenLabsTTSOutputFormat
        elevenLabsTTSBaseURL = settings.elevenLabsTTSBaseURL
        elevenLabsSTTAPIKey = secretStore.secret(for: .elevenLabsSTTAPIKey) ?? ""
        elevenLabsSTTModel = settings.elevenLabsSTTModel
        elevenLabsSTTLanguage = settings.elevenLabsSTTLanguage
        groqSTTModel = settings.groqSTTModel
        groqSTTLanguage = settings.groqSTTLanguage
        sttVocabulary = settings.sttVocabulary
        sttIncludesContextTerms = settings.sttIncludesContextTerms
    }
}

enum CompanionVoicePresentationReducer {
    static func reduce(
        currentVoiceState: CompanionVoiceState,
        isKeyboardRecording: Bool,
        isMicrophoneRecording: Bool,
        isFinalizingTranscript: Bool,
        isPreparingToRecord: Bool,
        isShortcutHeld: Bool,
        isAwaitingAgentResponse: Bool,
        recognizedPrompt: String?
    ) -> CompanionVoicePresentationState {
        let trimmedPrompt = recognizedPrompt?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let promptBubbleState: CompanionVoicePromptBubbleState
        if isFinalizingTranscript {
            promptBubbleState = trimmedPrompt.isEmpty ? .hidden : .recognized(trimmedPrompt)
        } else if isAwaitingAgentResponse {
            promptBubbleState = trimmedPrompt.isEmpty ? .hidden : .recognized(trimmedPrompt)
        } else {
            promptBubbleState = .hidden
        }

        if currentVoiceState == .responding {
            return CompanionVoicePresentationState(voiceState: .responding, promptBubbleState: .hidden)
        }
        if isShortcutHeld || isKeyboardRecording || isMicrophoneRecording {
            return CompanionVoicePresentationState(voiceState: .listening, promptBubbleState: promptBubbleState)
        }
        if isFinalizingTranscript || isPreparingToRecord {
            return CompanionVoicePresentationState(voiceState: .processing, promptBubbleState: promptBubbleState)
        }
        if isAwaitingAgentResponse {
            return CompanionVoicePresentationState(voiceState: .processing, promptBubbleState: promptBubbleState)
        }
        return CompanionVoicePresentationState(voiceState: .idle, promptBubbleState: .hidden)
    }
}

/// Drops a spoken quick reply that repeats the previous one within a second.
///
/// The daemon can deliver the same final reply twice (for example a replayed
/// event after a reconnect), and TTS would read it out twice. Every check
/// records the reply, so a steady stream of repeats stays suppressed until a
/// different reply or a gap longer than `window` breaks it.
struct PickyQuickReplyTTSDeduplicator {
    static let window: TimeInterval = 1.0

    private var lastKey: String?
    private var lastAt: Date?

    mutating func isDuplicate(
        contextID: String,
        replyKind: PickyQuickReplyKind,
        sessionID: String?,
        text: String,
        now: Date = Date()
    ) -> Bool {
        let key = [contextID, replyKind.rawValue, sessionID ?? "", text].joined(separator: "\u{1f}")
        defer {
            lastKey = key
            lastAt = now
        }
        guard lastKey == key, let previous = lastAt else { return false }
        return now.timeIntervalSince(previous) <= Self.window
    }
}
