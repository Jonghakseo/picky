//
//  AppleSpeechTranscriptionProvider.swift
//  Picky
//
//  Local fallback transcription provider backed by Apple's Speech framework.
//

import AVFoundation
import Foundation
import Speech

struct AppleSpeechTranscriptionProviderError: LocalizedError {
    let message: String

    var errorDescription: String? {
        message
    }
}

final class AppleSpeechTranscriptionProvider: BuddyTranscriptionProvider {
    let displayName = "Apple Speech"
    let requiresSpeechRecognitionPermission = true
    let isConfigured = true
    let unavailableExplanation: String? = nil

    func startStreamingSession(
        hints: BuddyTranscriptionHints,
        onTranscriptUpdate: @escaping (String) -> Void,
        onFinalTranscriptReady: @escaping (String) -> Void,
        onError: @escaping (Error) -> Void
    ) async throws -> any BuddyStreamingTranscriptionSession {
        guard let speechRecognizer = Self.makeBestAvailableSpeechRecognizer() else {
            throw AppleSpeechTranscriptionProviderError(message: "dictation is not available on this mac.")
        }

        return try AppleSpeechTranscriptionSession(
            speechRecognizer: speechRecognizer,
            onTranscriptUpdate: onTranscriptUpdate,
            onFinalTranscriptReady: onFinalTranscriptReady,
            onError: onError
        )
    }

    nonisolated static func preferredLocaleIdentifiers(
        environment: [String: String] = ProcessInfo.processInfo.environment,
        currentLocaleIdentifier: String = Locale.autoupdatingCurrent.identifier
    ) -> [String] {
        let candidates = [
            environment["PICKY_SPEECH_LOCALE"],
            "ko-KR",
            currentLocaleIdentifier,
            "en-US"
        ]

        var seen = Set<String>()
        return candidates
            .compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
            .filter { seen.insert($0).inserted }
    }

    /// Whether a session would require on-device recognition on this Mac,
    /// which is the path macOS refuses while Dictation is off.
    nonisolated static func requiresOnDeviceRecognition() -> Bool {
        makeBestAvailableSpeechRecognizer()?.supportsOnDeviceRecognition ?? false
    }

    private nonisolated static func makeBestAvailableSpeechRecognizer() -> SFSpeechRecognizer? {
        for localeIdentifier in preferredLocaleIdentifiers() {
            let preferredLocale = Locale(identifier: localeIdentifier)
            if let speechRecognizer = SFSpeechRecognizer(locale: preferredLocale) {
                print("🎙️ Apple Speech locale: \(preferredLocale.identifier)")
                return speechRecognizer
            }
        }

        return SFSpeechRecognizer()
    }
}

struct AppleSpeechRecognitionState {
    private var latestCompleteResult = ""

    /// `SFSpeechRecognitionResult.bestTranscription` is the recognizer's
    /// complete hypothesis for the current request. Partial callbacks revise
    /// that hypothesis, so they replace the previous value instead of being
    /// concatenated with it. Keeping only the last nonempty result also gives
    /// the finalization error fallback a usable transcript.
    mutating func update(with recognizedText: String) -> String {
        let completeResult = recognizedText.trimmingCharacters(in: .whitespacesAndNewlines)
        if !completeResult.isEmpty {
            latestCompleteResult = completeResult
        }
        return latestCompleteResult
    }
}

private final class AppleSpeechTranscriptionSession: NSObject, BuddyStreamingTranscriptionSession {
    let finalTranscriptFallbackDelaySeconds: TimeInterval = 1.8

    private let recognitionRequest: SFSpeechAudioBufferRecognitionRequest
    private var recognitionTask: SFSpeechRecognitionTask?
    private let onTranscriptUpdate: (String) -> Void
    private let onFinalTranscriptReady: (String) -> Void
    private let onError: (Error) -> Void
    private let dictationAvailability: AppleSpeechDictationAvailability

    private var recognitionState = AppleSpeechRecognitionState()
    private var latestRecognizedText = ""
    private var hasRequestedFinalTranscript = false
    private var hasDeliveredFinalTranscript = false

    init(
        speechRecognizer: SFSpeechRecognizer,
        onTranscriptUpdate: @escaping (String) -> Void,
        onFinalTranscriptReady: @escaping (String) -> Void,
        onError: @escaping (Error) -> Void,
        dictationAvailability: AppleSpeechDictationAvailability = AppleSpeechDictationAvailability()
    ) throws {
        self.recognitionRequest = SFSpeechAudioBufferRecognitionRequest()
        self.onTranscriptUpdate = onTranscriptUpdate
        self.onFinalTranscriptReady = onFinalTranscriptReady
        self.onError = onError
        self.dictationAvailability = dictationAvailability

        super.init()

        recognitionRequest.shouldReportPartialResults = true
        recognitionRequest.taskHint = .dictation
        recognitionRequest.addsPunctuation = true

        if speechRecognizer.supportsOnDeviceRecognition {
            recognitionRequest.requiresOnDeviceRecognition = true
        }

        recognitionTask = speechRecognizer.recognitionTask(with: recognitionRequest) { [weak self] result, error in
            self?.handleRecognitionEvent(result: result, error: error)
        }
    }

    func appendAudioBuffer(_ audioBuffer: AVAudioPCMBuffer) {
        guard !hasRequestedFinalTranscript else { return }
        recognitionRequest.append(audioBuffer)
    }

    func requestFinalTranscript() {
        guard !hasRequestedFinalTranscript else { return }
        hasRequestedFinalTranscript = true
        recognitionRequest.endAudio()
    }

    func cancel() {
        recognitionTask?.cancel()
        recognitionTask = nil
    }

    private func handleRecognitionEvent(
        result: SFSpeechRecognitionResult?,
        error: Error?
    ) {
        if let result {
            latestRecognizedText = recognitionState.update(with: result.bestTranscription.formattedString)
            onTranscriptUpdate(latestRecognizedText)

            if result.isFinal {
                deliverFinalTranscriptIfNeeded(latestRecognizedText)
                return
            }
        }

        guard let error else { return }

        if hasRequestedFinalTranscript && !latestRecognizedText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            deliverFinalTranscriptIfNeeded(latestRecognizedText)
        } else {
            onError(classifiedError(error))
        }
    }

    /// Logs the recognizer's own domain and code, then hands on the error the
    /// user can act on: Dictation turned off becomes its dedicated error.
    private func classifiedError(_ error: Error) -> Error {
        let nsError = error as NSError
        PickyLog.notice(
            .latency,
            prefix: "⏱️ Picky latency —",
            message: "event=sttRequestFailed provider=apple domain=\(nsError.domain) code=\(nsError.code) onDevice=\(recognitionRequest.requiresOnDeviceRecognition)"
        )
        guard let disabled = AppleSpeechDictationDisabledError(classifying: error) else { return error }
        dictationAvailability.recordDictationDisabledFailure()
        return disabled
    }

    private func deliverFinalTranscriptIfNeeded(_ transcriptText: String) {
        guard !hasDeliveredFinalTranscript else { return }
        hasDeliveredFinalTranscript = true
        if !transcriptText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            dictationAvailability.recordSuccessfulTranscript()
        }
        onFinalTranscriptReady(transcriptText)
    }

    deinit {
        cancel()
    }
}
