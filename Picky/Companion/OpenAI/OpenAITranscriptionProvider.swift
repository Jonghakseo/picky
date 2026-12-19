//
//  OpenAITranscriptionProvider.swift
//  Picky
//
//  OpenAI direct speech-to-text provider (api.openai.com/v1/audio/transcriptions).
//

import AVFoundation
import Foundation

final class OpenAITranscriptionProvider: BuddyTranscriptionProvider {
    static let defaultModelName = "gpt-4o-transcribe"
    private static let targetSampleRate = 16_000

    private static func defaultTranscriptionPrompt(keyterms: [String]) -> String {
        var seenKeyterms = Set<String>()
        let uniqueKeyterms = keyterms.compactMap { keyterm -> String? in
            let trimmed = keyterm.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty else { return nil }
            let normalized = trimmed.lowercased()
            guard !seenKeyterms.contains(normalized) else { return nil }
            seenKeyterms.insert(normalized)
            return trimmed
        }
        let vocabulary = uniqueKeyterms.prefix(40).joined(separator: ", ")

        let primary = LocaleManager.nonisolatedEffectiveLocale.identifier.lowercased()
        let isKorean = primary.hasPrefix("ko")
        if isKorean {
            let vocabularyLine = vocabulary.isEmpty ? "" : "\n주요 용어: \(vocabulary)."
            return """
            이 음성은 Picky macOS 앱을 조작하는 한국어/영어 혼합 명령입니다.
            "Picky"는 앱 이름이며 한국어로 말하면 "피키"라고 적습니다.
            "Pickle"은 Picky 안의 작업 세션 이름이며 한국어로 말하면 "피클"이라고 적습니다. "Pi"는 로컬 코딩 에이전트 이름입니다.
            제품명과 개발 용어는 그대로 보존하고, 말한 내용을 요약하지 말고 그대로 전사하세요.\(vocabularyLine)
            """
        } else {
            let vocabularyLine = vocabulary.isEmpty ? "" : "\nKey terms: \(vocabulary)."
            return """
            This audio is a voice command for the Picky macOS app, possibly mixing English and other languages.
            "Picky" is the app name.
            "Pickle" is a work session inside Picky, and "Pi" is the local coding agent name.
            Preserve product and developer terminology verbatim, and transcribe what is said without summarising.\(vocabularyLine)
            """
        }
    }

    static let defaultDisplayName = "OpenAI Speech to Text"

    let displayName: String
    let requiresSpeechRecognitionPermission = false

    var isConfigured: Bool { configuration.isConfigured }
    var unavailableExplanation: String? { configuration.missingConfigurationExplanation }

    private let configuration: OpenAIAudioConfiguration
    private let preferredLanguage: String?
    private let modelName: String
    private let vocabulary: PickyTranscriptionVocabulary?
    private let urlSession: URLSession
    private let onRequestSucceeded: (@Sendable () -> Void)?
    private let latencyLog: @Sendable (String) -> Void
    /// The service that actually answers. Groq and custom base URLs reuse this provider.
    let providerIdentity: OpenAICompatibleProviderIdentity

    /// `onRequestSucceeded` runs once per session when the transcription
    /// request went out and came back successfully, whatever the transcript.
    /// `providerIdentity` defaults to the one the base URL points at.
    init(
        configuration: OpenAIAudioConfiguration = .fromEnvironment(),
        preferredLanguage: String? = nil,
        modelName: String = OpenAITranscriptionProvider.defaultModelName,
        vocabulary: PickyTranscriptionVocabulary? = nil,
        displayName: String = OpenAITranscriptionProvider.defaultDisplayName,
        urlSession: URLSession = .shared,
        providerIdentity: OpenAICompatibleProviderIdentity? = nil,
        onRequestSucceeded: (@Sendable () -> Void)? = nil,
        latencyLog: @escaping @Sendable (String) -> Void = OpenAITranscriptionProvider.defaultLatencyLog
    ) {
        self.onRequestSucceeded = onRequestSucceeded
        self.latencyLog = latencyLog
        self.providerIdentity = providerIdentity ?? .forOpenAIBaseURL(configuration.baseURL)
        self.configuration = configuration
        self.vocabulary = vocabulary
        self.displayName = displayName
        self.preferredLanguage = preferredLanguage?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
        let trimmedModel = modelName.trimmingCharacters(in: .whitespacesAndNewlines)
        self.modelName = trimmedModel.isEmpty ? OpenAITranscriptionProvider.defaultModelName : trimmedModel
        self.urlSession = urlSession
    }

    static let defaultLatencyLog: @Sendable (String) -> Void = { message in
        PickyLog.notice(.latency, prefix: "⏱️ Picky latency —", message: message)
    }

    func startStreamingSession(
        hints: BuddyTranscriptionHints,
        onTranscriptUpdate: @escaping (String) -> Void,
        onFinalTranscriptReady: @escaping (String) -> Void,
        onError: @escaping (Error) -> Void
    ) async throws -> any BuddyStreamingTranscriptionSession {
        guard configuration.isConfigured else {
            throw OpenAIAudioProviderError.notConfigured(
                configuration.missingConfigurationExplanation ?? "OpenAI transcription provider is not configured."
            )
        }

        let transcriptionURL = configuration.audioURL(forPath: "audio/transcriptions")

        return OpenAITranscriptionSession(
            configuration: configuration,
            transcriptionURL: transcriptionURL,
            modelName: modelName,
            preferredLanguage: preferredLanguage,
            transcriptionPrompt: Self.defaultTranscriptionPrompt(
                keyterms: PickyTranscriptionVocabulary.keyterms(for: hints, vocabulary: vocabulary)
            ),
            urlSession: urlSession,
            targetSampleRate: Self.targetSampleRate,
            providerIdentity: providerIdentity,
            latencyLog: latencyLog,
            onRequestSucceeded: onRequestSucceeded,
            onTranscriptUpdate: onTranscriptUpdate,
            onFinalTranscriptReady: onFinalTranscriptReady,
            onError: onError
        )
    }
}

private final class OpenAITranscriptionSession: BuddyStreamingTranscriptionSession {
    let finalTranscriptFallbackDelaySeconds: TimeInterval = 12

    private let configuration: OpenAIAudioConfiguration
    private let transcriptionURL: URL
    private let modelName: String
    private let preferredLanguage: String?
    private let transcriptionPrompt: String?
    private let urlSession: URLSession
    private let targetSampleRate: Int
    private let providerIdentity: OpenAICompatibleProviderIdentity
    private let latencyLog: @Sendable (String) -> Void
    private let onRequestSucceeded: (@Sendable () -> Void)?
    private let onTranscriptUpdate: (String) -> Void
    private let onFinalTranscriptReady: (String) -> Void
    private let onError: (Error) -> Void

    private let lock = NSLock()
    private let audioConverter: BuddyPCM16AudioConverter
    private var pcm16AudioData = Data()
    private var hasRequestedFinalTranscript = false
    private var hasDeliveredFinalTranscript = false
    private var transcriptionTask: Task<Void, Never>?

    init(
        configuration: OpenAIAudioConfiguration,
        transcriptionURL: URL,
        modelName: String,
        preferredLanguage: String?,
        transcriptionPrompt: String?,
        urlSession: URLSession,
        targetSampleRate: Int,
        providerIdentity: OpenAICompatibleProviderIdentity,
        latencyLog: @escaping @Sendable (String) -> Void,
        onRequestSucceeded: (@Sendable () -> Void)?,
        onTranscriptUpdate: @escaping (String) -> Void,
        onFinalTranscriptReady: @escaping (String) -> Void,
        onError: @escaping (Error) -> Void
    ) {
        self.configuration = configuration
        self.transcriptionURL = transcriptionURL
        self.modelName = modelName
        self.preferredLanguage = preferredLanguage
        self.transcriptionPrompt = transcriptionPrompt?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
        self.urlSession = urlSession
        self.targetSampleRate = targetSampleRate
        self.providerIdentity = providerIdentity
        self.latencyLog = latencyLog
        self.onRequestSucceeded = onRequestSucceeded
        self.onTranscriptUpdate = onTranscriptUpdate
        self.onFinalTranscriptReady = onFinalTranscriptReady
        self.onError = onError
        self.audioConverter = BuddyPCM16AudioConverter(targetSampleRate: Double(targetSampleRate))
    }

    func appendAudioBuffer(_ audioBuffer: AVAudioPCMBuffer) {
        lock.lock()
        defer { lock.unlock() }

        guard !hasRequestedFinalTranscript else { return }
        guard let convertedAudioData = audioConverter.convertToPCM16Data(from: audioBuffer) else { return }
        pcm16AudioData.append(convertedAudioData)
    }

    func requestFinalTranscript() {
        let audioData: Data

        lock.lock()
        guard !hasRequestedFinalTranscript else {
            lock.unlock()
            return
        }
        hasRequestedFinalTranscript = true
        audioData = pcm16AudioData
        lock.unlock()

        guard !audioData.isEmpty else {
            deliverErrorIfNeeded(OpenAIAudioProviderError.noAudioCaptured)
            return
        }
        guard BuddyTranscriptionSilenceGuard.containsSpeechLevelAudio(audioData, sampleRate: targetSampleRate) else {
            latencyLog("event=sttRequestSkipped provider=\(providerIdentity.logName) reason=noSpeechLevelAudio audioBytes=\(audioData.count)")
            deliverFinalTranscriptIfNeeded("", onFinalTranscriptReady: onFinalTranscriptReady)
            return
        }

        let wavData = BuddyWAVFileBuilder.buildWAVData(
            fromPCM16MonoAudio: audioData,
            sampleRate: targetSampleRate
        )
        let requestStartedAt = Date()
        let audioByteCount = wavData.count
        let providerIdentity = providerIdentity
        let latencyLog = latencyLog
        latencyLog("event=sttRequestStarted provider=\(providerIdentity.logName) audioBytes=\(audioByteCount)")

        transcriptionTask = Task { [configuration, transcriptionURL, modelName, preferredLanguage, transcriptionPrompt, urlSession, providerIdentity, latencyLog, onRequestSucceeded, onFinalTranscriptReady, requestStartedAt, audioByteCount] in
            do {
                let transcript = try await Self.transcribe(
                    wavData: wavData,
                    configuration: configuration,
                    transcriptionURL: transcriptionURL,
                    modelName: modelName,
                    preferredLanguage: preferredLanguage,
                    transcriptionPrompt: transcriptionPrompt,
                    urlSession: urlSession,
                    provider: providerIdentity
                )
                let requestMilliseconds = Int(Date().timeIntervalSince(requestStartedAt) * 1_000)
                latencyLog("event=sttRequestFinished provider=\(providerIdentity.logName) ms=\(requestMilliseconds) audioBytes=\(audioByteCount) chars=\(transcript.count)")
                onRequestSucceeded?()
                guard !Task.isCancelled else { return }
                self.deliverFinalTranscriptIfNeeded(
                    BuddyTranscriptionSilenceGuard.removingSilenceHallucination(from: transcript, provider: providerIdentity.logName),
                    onFinalTranscriptReady: onFinalTranscriptReady
                )
            } catch {
                let requestMilliseconds = Int(Date().timeIntervalSince(requestStartedAt) * 1_000)
                latencyLog("event=sttRequestFailed provider=\(providerIdentity.logName) ms=\(requestMilliseconds) audioBytes=\(audioByteCount) \(Self.failureLogFields(for: error))")
                guard !Task.isCancelled else { return }
                self.deliverErrorIfNeeded(error)
            }
        }
    }

    func cancel() {
        transcriptionTask?.cancel()
        transcriptionTask = nil
    }

    fileprivate static func transcribe(
        wavData: Data,
        configuration: OpenAIAudioConfiguration,
        transcriptionURL: URL,
        modelName: String,
        preferredLanguage: String?,
        transcriptionPrompt: String?,
        urlSession: URLSession,
        provider: OpenAICompatibleProviderIdentity
    ) async throws -> String {
        let boundary = "PickyOpenAIBoundary-\(UUID().uuidString)"
        var multipartBody = OpenAIMultipartFormData(boundary: boundary)
        multipartBody = multipartBody.addingField(name: "model", value: modelName)
        if let preferredLanguage = preferredLanguage?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty {
            multipartBody = multipartBody.addingField(name: "language", value: preferredLanguage)
        }
        if let transcriptionPrompt = transcriptionPrompt?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty {
            multipartBody = multipartBody.addingField(name: "prompt", value: transcriptionPrompt)
        }
        let bodyData = multipartBody
            .addingFile(
                fieldName: "file",
                filename: "picky-voice.wav",
                contentType: "audio/wav",
                data: wavData
            )
            .data

        var request = URLRequest(url: transcriptionURL, timeoutInterval: configuration.requestTimeout)
        request.httpMethod = "POST"
        request.setValue("Bearer \(try configuration.configuredAPIKey())", forHTTPHeaderField: "Authorization")
        request.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        request.httpBody = bodyData

        let (data, response) = try await urlSession.data(for: request)
        try validateHTTPResponse(response, data: data, provider: provider)

        let decodedResponse = try JSONDecoder().decode(TranscriptionResponse.self, from: data)
        return decodedResponse.text.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private static func validateHTTPResponse(
        _ response: URLResponse,
        data: Data,
        provider: OpenAICompatibleProviderIdentity
    ) throws {
        guard let httpResponse = response as? HTTPURLResponse else { return }
        guard (200..<300).contains(httpResponse.statusCode) else {
            let body = String(data: data, encoding: .utf8) ?? ""
            if httpResponse.statusCode == 429 {
                throw OpenAIAudioProviderError.rateLimited(
                    provider: provider.displayName,
                    limit: OpenAICompatibleRateLimit.parse(response: httpResponse, body: body, provider: provider)
                )
            }
            throw OpenAIAudioProviderError.httpError(
                statusCode: httpResponse.statusCode,
                body: body,
                provider: provider.displayName
            )
        }
    }

    /// `sttRequestFailed` fields: the HTTP status, and for a 429 which limit and when to retry.
    /// The response body is never logged.
    private static func failureLogFields(for error: Error) -> String {
        switch error {
        case OpenAIAudioProviderError.rateLimited(_, let limit):
            return "status=429 \(limit.logFields)"
        case OpenAIAudioProviderError.httpError(let statusCode, _, _):
            return "status=\(statusCode)"
        case let urlError as URLError:
            return "status=none error=urlError(\(urlError.code.rawValue))"
        default:
            return "status=none error=\(String(describing: type(of: error)))"
        }
    }

    private func deliverFinalTranscriptIfNeeded(
        _ transcript: String,
        onFinalTranscriptReady: (String) -> Void
    ) {
        lock.lock()
        guard !hasDeliveredFinalTranscript else {
            lock.unlock()
            return
        }
        hasDeliveredFinalTranscript = true
        lock.unlock()

        onTranscriptUpdate(transcript)
        onFinalTranscriptReady(transcript)
    }

    private func deliverErrorIfNeeded(_ error: Error) {
        lock.lock()
        let shouldDeliver = !hasDeliveredFinalTranscript
        lock.unlock()

        guard shouldDeliver else { return }
        onError(error)
    }

    deinit {
        cancel()
    }

    private struct TranscriptionResponse: Decodable {
        let text: String
    }
}

/// Outcome of the Settings "check connection" request.
enum PickySTTConnectionCheckResult: Equatable {
    case connected(milliseconds: Int)
    case invalidKey
    case rateLimited
    case failed(statusCode: Int?)
}

extension OpenAITranscriptionProvider {
    /// Sends one second of silence to the transcription endpoint. Any 2xx
    /// response proves that the key, base URL and model are accepted; the
    /// transcript itself is ignored.
    static func checkConnection(
        configuration: OpenAIAudioConfiguration,
        modelName: String,
        urlSession: URLSession = .shared
    ) async -> PickySTTConnectionCheckResult {
        guard configuration.isConfigured else { return .invalidKey }
        let silence = Data(count: targetSampleRate * 2)
        let wavData = BuddyWAVFileBuilder.buildWAVData(fromPCM16MonoAudio: silence, sampleRate: targetSampleRate)
        let startedAt = Date()
        do {
            _ = try await OpenAITranscriptionSession.transcribe(
                wavData: wavData,
                configuration: configuration,
                transcriptionURL: configuration.audioURL(forPath: "audio/transcriptions"),
                modelName: modelName,
                preferredLanguage: nil,
                transcriptionPrompt: nil,
                urlSession: urlSession,
                provider: .forOpenAIBaseURL(configuration.baseURL)
            )
            return .connected(milliseconds: Int(Date().timeIntervalSince(startedAt) * 1_000))
        } catch OpenAIAudioProviderError.rateLimited {
            return .rateLimited
        } catch OpenAIAudioProviderError.httpError(let statusCode, _, _) {
            switch statusCode {
            case 401, 403: return .invalidKey
            case 429: return .rateLimited
            default: return .failed(statusCode: statusCode)
            }
        } catch {
            return .failed(statusCode: nil)
        }
    }
}

private struct OpenAIMultipartFormData {
    let boundary: String
    private(set) var data = Data()

    func addingField(name: String, value: String) -> OpenAIMultipartFormData {
        var copy = self
        copy.append("--\(boundary)\r\n")
        copy.append("Content-Disposition: form-data; name=\"\(name)\"\r\n\r\n")
        copy.append(value)
        copy.append("\r\n")
        return copy
    }

    func addingFile(fieldName: String, filename: String, contentType: String, data fileData: Data) -> OpenAIMultipartFormData {
        var copy = self
        copy.append("--\(boundary)\r\n")
        copy.append("Content-Disposition: form-data; name=\"\(fieldName)\"; filename=\"\(filename)\"\r\n")
        copy.append("Content-Type: \(contentType)\r\n\r\n")
        copy.data.append(fileData)
        copy.append("\r\n")
        copy.append("--\(boundary)--\r\n")
        return copy
    }

    private mutating func append(_ string: String) {
        data.append(string.data(using: .utf8)!)
    }
}

private extension String {
    var nilIfEmpty: String? {
        isEmpty ? nil : self
    }
}
