//
//  BuddyDictationManager.swift
//  Picky
//
//  Shared push-to-talk dictation manager for the help chat and brainstorm buddy.
//  Captures microphone audio with AVAudioEngine, routes it into the active
//  transcription provider, and hands the final draft back to the active input bar.
//

import AppKit
import AVFoundation
import Combine
import Foundation
import Speech

enum PickyVoiceInputError: LocalizedError {
    case installTapFailed(reason: String)

    var errorDescription: String? {
        switch self {
        case .installTapFailed(let reason):
            "Microphone tap installation failed: \(reason)"
        }
    }
}

private enum BuddyDictationStartSource {
    case microphoneButton
    case keyboardShortcut
}

private struct BuddyDictationDraftCallbacks {
    let updateDraftText: (String) -> Void
    let submitDraftText: (String) -> Void
}

enum BuddyDictationSessionEvent: Equatable {
    case failed(inputID: UUID?, message: String)
    case discarded(inputID: UUID?)

    var inputID: UUID? {
        switch self {
        case .failed(let inputID, _), .discarded(let inputID): inputID
        }
    }
}

@MainActor
final class BuddyDictationManager: NSObject, ObservableObject {
    private static let defaultFinalTranscriptFallbackDelaySeconds: TimeInterval = 2.4
    nonisolated static let minimumSubmittedRecordingDurationSeconds: TimeInterval = 1.0
    private static let recordedAudioPowerHistoryLength = 44
    private static let recordedAudioPowerHistoryBaselineLevel: CGFloat = 0.02
    private static let recordedAudioPowerHistorySampleIntervalSeconds: TimeInterval = 0.07

    @Published private(set) var isRecordingFromMicrophoneButton = false
    @Published private(set) var isRecordingFromKeyboardShortcut = false
    @Published private(set) var isKeyboardShortcutSessionActiveOrFinalizing = false
    @Published private(set) var isFinalizingTranscript = false
    @Published private(set) var isPreparingToRecord = false
    @Published private(set) var currentAudioPowerLevel: CGFloat = 0
    @Published private(set) var recordedAudioPowerHistory = Array(
        repeating: BuddyDictationManager.recordedAudioPowerHistoryBaselineLevel,
        count: BuddyDictationManager.recordedAudioPowerHistoryLength
    )
    @Published private(set) var microphoneButtonRecordingStartedAt: Date?
    @Published private(set) var transcriptionProviderDisplayName = ""
    @Published private(set) var isTranscriptionProviderConfigured = false
    @Published var lastErrorMessage: String?
    @Published private(set) var currentPermissionProblem: BuddyDictationPermissionProblem?
    let sessionEventPublisher = PassthroughSubject<BuddyDictationSessionEvent, Never>()

    var isDictationInProgress: Bool {
        isPreparingToRecord || isRecordingFromMicrophoneButton || isRecordingFromKeyboardShortcut || isFinalizingTranscript
    }

    var isActivelyRecordingAudio: Bool {
        isRecordingFromMicrophoneButton || isRecordingFromKeyboardShortcut
    }

    var isMicrophoneButtonActivelyRecordingAudio: Bool {
        isRecordingFromMicrophoneButton
    }

    var isMicrophoneButtonSessionBusy: Bool {
        activeStartSource == .microphoneButton
            && (isPreparingToRecord || isRecordingFromMicrophoneButton || isFinalizingTranscript)
    }

    /// App composition supplies the same gate used by desktop text input.
    /// Nil keeps non-app callers and isolated tests independent of onboarding.
    var requestReadinessGate: (() -> Bool)?
    var requiresSpeechRecognitionPermission: Bool { transcriptionProvider.requiresSpeechRecognitionPermission }

    var needsInitialPermissionPrompt: Bool {
        guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return false }

        if transcriptionProvider.requiresSpeechRecognitionPermission {
            return AVCaptureDevice.authorizationStatus(for: .audio) == .notDetermined
                || SFSpeechRecognizer.authorizationStatus() == .notDetermined
        }

        return AVCaptureDevice.authorizationStatus(for: .audio) == .notDetermined
    }

    private var transcriptionProvider: any BuddyTranscriptionProvider
    private lazy var audioEngine = AVAudioEngine()
    /// NotificationCenter token for the AVAudioEngine configuration-change
    /// observer. AVFAudio fires this when CoreAudio swaps the input device
    /// or sample rate out from under us (e.g. AirPods A2DP -> HFP). The
    /// observer rebuilds the tap so dictation keeps capturing instead of
    /// silently dropping audio after a route change.
    private var audioEngineConfigurationChangeObserver: NSObjectProtocol?
    private var activeTranscriptionSession: (any BuddyStreamingTranscriptionSession)?
    /// Single serial consumer for streaming transcript events. Provider
    /// callbacks `yield` into this stream from whatever thread they fire on
    /// (the continuation is thread-safe), and one MainActor task applies the
    /// updates in order — replacing the `Task {}` that was spawned per partial
    /// result.
    private var transcriptEventContinuation: AsyncStream<TranscriptStreamEvent>.Continuation?
    private var transcriptConsumerTask: Task<Void, Never>?
    private var activeStartSource: BuddyDictationStartSource?
    private var activeInputID: UUID?
    private var draftCallbacks: BuddyDictationDraftCallbacks?
    private var draftTextBeforeCurrentDictation = ""
    private var latestRecognizedText = ""
    private var shouldAutomaticallySubmitFinalDraft = false
    private var hasFinishedCurrentDictationSession = false
    private var finalizeFallbackWorkItem: DispatchWorkItem?
    private var pendingStartRequestIdentifier = UUID()
    private var activeStartRequestIdentifier: UUID?
    private var activeRecordingStartedAt: Date?
    private var contextualKeyterms: [String] = []
    /// Snapshot read when a new STT session starts. Renaming never touches a
    /// session that is already recording; the next one picks the new name up.
    private var mainAgentDisplayName = PickyMainAgentNamePolicy.defaultName
    private var mainAgentIdentityCancellable: AnyCancellable?
    private var lastRecordedAudioPowerSampleDate = Date.distantPast
    private var activePermissionRequestTask: Task<Bool, Never>?
    private let startPreparation: @MainActor () async -> Void
    /// Timestamp of the last completed permission request, used to debounce
    /// rapid follow-up requests that arrive before macOS updates its cache.
    private var lastPermissionRequestCompletedAt: Date?

    override convenience init() {
        self.init(transcriptionProvider: nil)
    }

    init(
        transcriptionProvider: (any BuddyTranscriptionProvider)?,
        startPreparation: @escaping @MainActor () async -> Void = {}
    ) {
        let resolvedTranscriptionProvider = transcriptionProvider ?? BuddyTranscriptionProviderFactory.makeDefaultProvider()
        self.transcriptionProvider = resolvedTranscriptionProvider
        self.transcriptionProviderDisplayName = resolvedTranscriptionProvider.displayName
        self.isTranscriptionProviderConfigured = resolvedTranscriptionProvider.isConfigured
        self.startPreparation = startPreparation
        super.init()
        if PickyRuntimeEnvironment.allowsUserEnvironmentEffects {
            observeAudioEngineConfigurationChanges()
        }
    }

    deinit {
        if let observer = audioEngineConfigurationChangeObserver {
            NotificationCenter.default.removeObserver(observer)
        }
    }

    func updateContextualKeyterms(_ contextualKeyterms: [String]) {
        self.contextualKeyterms = contextualKeyterms
    }

    func bindMainAgentIdentity(_ identity: PickyMainAgentIdentityStore) {
        mainAgentIdentityCancellable = identity.$displayName.removeDuplicates().sink { [weak self] name in
            self?.updateMainAgentDisplayName(name)
        }
    }

    /// Deliberately does not cancel dictation or rebuild the provider.
    func updateMainAgentDisplayName(_ name: String) {
        mainAgentDisplayName = PickyMainAgentNamePolicy.displayName(name)
    }

    func updateTranscriptionProvider(_ provider: any BuddyTranscriptionProvider) {
        if isDictationInProgress {
            cancelCurrentDictation()
        }
        transcriptionProvider = provider
        transcriptionProviderDisplayName = provider.displayName
        isTranscriptionProviderConfigured = provider.isConfigured
        currentPermissionProblem = nil
        lastErrorMessage = nil
        print("🎙️ BuddyDictationManager: switched transcription provider to \(provider.displayName)")
    }

    /// Click-to-toggle dictation. The final transcript is handed back through
    /// `updateDraftText` and never auto-submitted. `inputID` correlates the
    /// session's `failed`/`discarded` events with their owner.
    func startPersistentDictationFromMicrophoneButton(
        inputID: UUID? = nil,
        currentDraftText: String,
        updateDraftText: @escaping (String) -> Void,
        submitDraftText: @escaping (String) -> Void
    ) async {
        await startPushToTalk(
            startSource: .microphoneButton,
            inputID: inputID,
            currentDraftText: currentDraftText,
            updateDraftText: updateDraftText,
            submitDraftText: submitDraftText,
            shouldAutomaticallySubmitFinalDraftOnStop: false
        )
    }

    func startPushToTalkFromKeyboardShortcut(
        inputID: UUID,
        currentDraftText: String,
        updateDraftText: @escaping (String) -> Void,
        submitDraftText: @escaping (String) -> Void
    ) async {
        await startPushToTalk(
            startSource: .keyboardShortcut,
            inputID: inputID,
            currentDraftText: currentDraftText,
            updateDraftText: updateDraftText,
            submitDraftText: submitDraftText,
            shouldAutomaticallySubmitFinalDraftOnStop: currentDraftText
                .trimmingCharacters(in: .whitespacesAndNewlines)
                .isEmpty
        )
    }

    func stopPersistentDictationFromMicrophoneButton() {
        stopPushToTalk(expectedStartSource: .microphoneButton)
    }

    func stopPushToTalkFromKeyboardShortcut() {
        stopPushToTalk(expectedStartSource: .keyboardShortcut)
    }

    func cancelCurrentDictation(
        preserveDraftText: Bool = true,
        notifiesDiscard: Bool = true
    ) {
        pendingStartRequestIdentifier = UUID()

        guard isDictationInProgress else { return }
        let discardedInputID = activeInputID

        finalizeFallbackWorkItem?.cancel()
        finalizeFallbackWorkItem = nil

        if preserveDraftText {
            let currentDraftText = composeDraftText(withTranscribedText: latestRecognizedText)
            draftCallbacks?.updateDraftText(currentDraftText)
        }

        stopAudioEngineAndRemoveInputTap()
        activeTranscriptionSession?.cancel()

        resetSessionState()
        if notifiesDiscard {
            reportSessionDiscarded(inputID: discardedInputID)
        }
    }

    func requestInitialPushToTalkPermissionsIfNeeded() async {
        guard needsInitialPermissionPrompt else { return }
        guard !isDictationInProgress else { return }

        lastErrorMessage = nil
        currentPermissionProblem = nil
        isPreparingToRecord = true

        NSApplication.shared.activate(ignoringOtherApps: true)

        do {
            try await Task.sleep(for: .milliseconds(200))
        } catch {
            // If the task is cancelled while we are waiting for macOS to bring
            // the app forward, we can safely continue into the permission check.
        }

        let hasPermissions = await requestMicrophoneAndSpeechPermissionsWithoutDuplicatePrompts()
        isPreparingToRecord = false

        if hasPermissions {
            lastErrorMessage = nil
        } else if let message = lastErrorMessage {
            reportSessionError(message, inputID: nil)
        }
    }

    private func startPushToTalk(
        startSource: BuddyDictationStartSource,
        inputID: UUID?,
        currentDraftText: String,
        updateDraftText: @escaping (String) -> Void,
        submitDraftText: @escaping (String) -> Void,
        shouldAutomaticallySubmitFinalDraftOnStop: Bool
    ) async {
        guard !isDictationInProgress else { return }
        guard requestReadinessGate?() != false else {
            reportSessionDiscarded(inputID: inputID)
            return
        }
        let startRequestIdentifier = UUID()
        activeInputID = inputID
        activeStartRequestIdentifier = startRequestIdentifier
        pendingStartRequestIdentifier = startRequestIdentifier

        print("🎙️ BuddyDictationManager: start requested (\(startSource))")
        await startPreparation()

        if needsInitialPermissionPrompt {
            print("🎙️ BuddyDictationManager: requesting initial permissions")
            NSApplication.shared.activate(ignoringOtherApps: true)

            do {
                try await Task.sleep(for: .milliseconds(200))
            } catch {
                // Cancellation is reconciled against request ownership below.
            }
        }

        guard ownsStartRequest(startRequestIdentifier) else {
            reportSessionDiscarded(inputID: inputID)
            return
        }

        lastErrorMessage = nil
        currentPermissionProblem = nil
        isPreparingToRecord = true

        guard await requestMicrophoneAndSpeechPermissionsWithoutDuplicatePrompts() else {
            print("🎙️ BuddyDictationManager: permissions missing or denied")
            let message = lastErrorMessage ?? "voice input permission is required."
            _ = resetSessionState(ifOwnedBy: startRequestIdentifier)
            reportSessionError(message, inputID: inputID)
            return
        }
        guard !Task.isCancelled else {
            print("🎙️ BuddyDictationManager: start cancelled (shortcut released during permission check)")
            _ = resetSessionState(ifOwnedBy: startRequestIdentifier)
            reportSessionDiscarded(inputID: inputID)
            return
        }
        guard pendingStartRequestIdentifier == startRequestIdentifier,
              ownsStartRequest(startRequestIdentifier) else {
            print("🎙️ BuddyDictationManager: start request superseded")
            _ = resetSessionState(ifOwnedBy: startRequestIdentifier)
            reportSessionDiscarded(inputID: inputID)
            return
        }

        draftTextBeforeCurrentDictation = currentDraftText
        latestRecognizedText = ""
        draftCallbacks = BuddyDictationDraftCallbacks(
            updateDraftText: updateDraftText,
            submitDraftText: submitDraftText
        )
        activeStartSource = startSource
        shouldAutomaticallySubmitFinalDraft = shouldAutomaticallySubmitFinalDraftOnStop
        hasFinishedCurrentDictationSession = false
        isFinalizingTranscript = false
        isRecordingFromMicrophoneButton = startSource == .microphoneButton
        isRecordingFromKeyboardShortcut = startSource == .keyboardShortcut
        isKeyboardShortcutSessionActiveOrFinalizing = startSource == .keyboardShortcut
        currentAudioPowerLevel = 0
        recordedAudioPowerHistory = Array(
            repeating: Self.recordedAudioPowerHistoryBaselineLevel,
            count: Self.recordedAudioPowerHistoryLength
        )
        microphoneButtonRecordingStartedAt = nil
        activeRecordingStartedAt = nil
        lastRecordedAudioPowerSampleDate = .distantPast

        guard !Task.isCancelled, ownsStartRequest(startRequestIdentifier) else {
            print("🎙️ BuddyDictationManager: start cancelled (shortcut released before recording began)")
            _ = resetSessionState(ifOwnedBy: startRequestIdentifier)
            reportSessionDiscarded(inputID: inputID)
            return
        }

        do {
            try await startRecognitionSession(
                inputID: inputID,
                startRequestIdentifier: startRequestIdentifier
            )
            guard !Task.isCancelled,
                  pendingStartRequestIdentifier == startRequestIdentifier,
                  ownsStartRequest(startRequestIdentifier) else {
                print("🎙️ BuddyDictationManager: start cancelled (shortcut released during session start)")
                tearDownRecognitionSession(ifOwnedBy: startRequestIdentifier)
                reportSessionDiscarded(inputID: inputID)
                return
            }
            let recordingStartedAt = Date()
            activeRecordingStartedAt = recordingStartedAt
            if startSource == .microphoneButton {
                microphoneButtonRecordingStartedAt = recordingStartedAt
            }
            isPreparingToRecord = false
            PickyLog.notice(
                .latency,
                prefix: "⏱️ Picky latency —",
                message: "event=recordingStarted source=\(startSource)"
            )
            print("🎙️ BuddyDictationManager: recognition session started")
        } catch {
            guard ownsStartRequest(startRequestIdentifier) else {
                reportSessionDiscarded(inputID: inputID)
                return
            }
            isPreparingToRecord = false
            let message = userFacingErrorMessage(
                from: error,
                fallback: "couldn't start voice input. try again."
            )
            reportSessionError(message, inputID: inputID)
            print("❌ BuddyDictationManager: failed to start recognition session (\(transcriptionProvider.displayName)): \(error)")
            _ = resetSessionState(ifOwnedBy: startRequestIdentifier)
        }
    }

    private func stopPushToTalk(expectedStartSource: BuddyDictationStartSource) {
        pendingStartRequestIdentifier = UUID()

        guard activeStartSource == expectedStartSource else {
            isPreparingToRecord = false
            return
        }
        guard !isFinalizingTranscript else { return }

        print("🎙️ BuddyDictationManager: stop requested (\(expectedStartSource))")

        let stoppedAt = Date()
        let recordingDurationMilliseconds = Int((activeRecordingStartedAt.map { stoppedAt.timeIntervalSince($0) } ?? 0) * 1_000)
        PickyLog.notice(
            .latency,
            prefix: "⏱️ Picky latency —",
            message: "event=recordingStopRequested source=\(expectedStartSource) recordingMs=\(recordingDurationMilliseconds)"
        )
        if Self.shouldIgnoreRecording(startedAt: activeRecordingStartedAt, stoppedAt: stoppedAt) {
            let duration = activeRecordingStartedAt.map { stoppedAt.timeIntervalSince($0) } ?? 0
            ignoreCurrentShortRecording(duration: duration)
            return
        }

        isRecordingFromMicrophoneButton = false
        isRecordingFromKeyboardShortcut = false
        isFinalizingTranscript = true

        let finalTranscriptFallbackDelaySeconds = activeTranscriptionSession?.finalTranscriptFallbackDelaySeconds
            ?? Self.defaultFinalTranscriptFallbackDelaySeconds

        stopAudioEngineAndRemoveInputTap()
        activeTranscriptionSession?.requestFinalTranscript()

        finalizeFallbackWorkItem?.cancel()
        let shouldSubmitFinalDraftWhenFallbackTriggers = shouldAutomaticallySubmitFinalDraft
        let fallbackWorkItem = DispatchWorkItem { [weak self] in
            Task { @MainActor in
                self?.finishCurrentDictationSessionIfNeeded(
                    shouldSubmitFinalDraft: shouldSubmitFinalDraftWhenFallbackTriggers
                )
            }
        }
        finalizeFallbackWorkItem = fallbackWorkItem
        DispatchQueue.main.asyncAfter(
            deadline: .now() + finalTranscriptFallbackDelaySeconds,
            execute: fallbackWorkItem
        )
    }

    nonisolated static func shouldIgnoreRecording(startedAt: Date?, stoppedAt: Date) -> Bool {
        guard let startedAt else { return true }
        return stoppedAt.timeIntervalSince(startedAt) < minimumSubmittedRecordingDurationSeconds
    }

    private func ignoreCurrentShortRecording(duration: TimeInterval) {
        let discardedInputID = activeInputID
        print("🎙️ BuddyDictationManager: ignoring short voice input (\(String(format: "%.2f", duration))s)")
        finalizeFallbackWorkItem?.cancel()
        finalizeFallbackWorkItem = nil
        stopAudioEngineAndRemoveInputTap()
        activeTranscriptionSession?.cancel()
        lastErrorMessage = nil
        resetSessionState()
        reportSessionDiscarded(inputID: discardedInputID)
    }

    private enum TranscriptStreamEvent: Sendable {
        case partial(String)
        case final(String)
    }

    private func startRecognitionSession(
        inputID: UUID?,
        startRequestIdentifier: UUID
    ) async throws {
        // Unit tests drive dictation state transitions without opening the real
        // AVAudioEngine input tap (which would otherwise trigger the microphone
        // system prompt). The recording-state publishers set by the caller stay
        // intact so voice tests still observe the expected transitions.
        guard !PickyRuntimeEnvironment.isRunningUnitTests else { return }
        guard ownsStartRequest(startRequestIdentifier) else { throw CancellationError() }

        activeTranscriptionSession?.cancel()
        activeTranscriptionSession = nil

        print("🎙️ BuddyDictationManager: opening transcription provider \(transcriptionProvider.displayName)")

        teardownTranscriptConsumer()
        let (events, continuation) = AsyncStream<TranscriptStreamEvent>.makeStream()
        transcriptEventContinuation = continuation
        transcriptConsumerTask = Task { @MainActor [weak self] in
            for await event in events {
                guard !Task.isCancelled else { break }
                guard let self, self.ownsStartRequest(startRequestIdentifier) else { break }
                switch event {
                case .partial(let transcriptText):
                    self.latestRecognizedText = transcriptText
                case .final(let transcriptText):
                    self.latestRecognizedText = transcriptText
                    if self.isFinalizingTranscript {
                        self.finishCurrentDictationSessionIfNeeded(
                            shouldSubmitFinalDraft: self.shouldAutomaticallySubmitFinalDraft
                        )
                    }
                }
            }
        }

        let activeTranscriptionSession = try await transcriptionProvider.startStreamingSession(
            hints: buildTranscriptionHints(),
            onTranscriptUpdate: { transcriptText in
                continuation.yield(.partial(transcriptText))
            },
            onFinalTranscriptReady: { transcriptText in
                continuation.yield(.final(transcriptText))
            },
            onError: { [weak self] error in
                Task { @MainActor in
                    self?.handleRecognitionError(
                        error,
                        inputID: inputID,
                        startRequestIdentifier: startRequestIdentifier
                    )
                }
            }
        )

        guard ownsStartRequest(startRequestIdentifier) else {
            activeTranscriptionSession.cancel()
            continuation.finish()
            throw CancellationError()
        }
        self.activeTranscriptionSession = activeTranscriptionSession
        print("🎙️ BuddyDictationManager: provider ready, starting audio engine")

        try installInputTapAndStartAudioEngine()
    }

    private func stopAudioEngineAndRemoveInputTap() {
        guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return }
        audioEngine.stop()
        audioEngine.inputNode.removeTap(onBus: 0)
    }

    /// Installs the input tap and starts the audio engine.
    ///
    /// Three defensive layers guard against AVFAudio failures when the input
    /// hardware (e.g. AirPods HFP at 24 kHz) doesn't match the engine's cached
    /// client format (48 kHz):
    ///   1. `prepare()` runs BEFORE we touch the input node so AVAudioEngine
    ///      has negotiated with the HAL.
    ///   2. `installTap` is called with `format: nil`, which tells
    ///      AVAudioEngine to use the bus's native format. The previous
    ///      revision passed `inputNode.outputFormat(forBus: 0)` here based on
    ///      the assumption that `prepare()` reconciles the cached client
    ///      format with the HAL, but in practice (macOS 15.6, observed in
    ///      `AVAEInternal.h:71 InstallTapOnNode: format.sampleRate ==
    ///      inputHWFormat.sampleRate`) the snapshot can still disagree with
    ///      the live HW format and the assertion silently rejects the tap —
    ///      no NSException, no buffers, just an empty recording.
    ///   3. `installTap` is wrapped in `PickyTrapObjCException` so any Obj-C
    ///      exception (race with a concurrent route change) surfaces as a
    ///      Swift error rather than terminating the app.
    private func installInputTapAndStartAudioEngine() throws {
        let inputNode = audioEngine.inputNode
        inputNode.removeTap(onBus: 0)

        audioEngine.prepare()
        let inputFormat = inputNode.inputFormat(forBus: 0)
        guard inputFormat.sampleRate > 0, inputFormat.channelCount > 0 else {
            throw PickyVoiceInputError.installTapFailed(
                reason: "Input node reported an invalid format after prepare (sampleRate=\(inputFormat.sampleRate), channels=\(inputFormat.channelCount))."
            )
        }

        var trapError: NSError?
        let installed = PickyTrapObjCException({
            inputNode.installTap(onBus: 0, bufferSize: 1024, format: nil) { [weak self] buffer, _ in
                self?.activeTranscriptionSession?.appendAudioBuffer(buffer)
                self?.updateAudioPowerLevel(from: buffer)
            }
        }, &trapError)
        if !installed {
            let reason = trapError?.localizedDescription ?? "installTap raised an unknown NSException"
            print("❌ BuddyDictationManager: installTap failed: \(reason)")
            throw PickyVoiceInputError.installTapFailed(reason: reason)
        }

        try audioEngine.start()
    }

    private func observeAudioEngineConfigurationChanges() {
        audioEngineConfigurationChangeObserver = NotificationCenter.default.addObserver(
            forName: .AVAudioEngineConfigurationChange,
            object: audioEngine,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.handleAudioEngineConfigurationChange()
            }
        }
    }

    private func handleAudioEngineConfigurationChange() {
        // AVAudioEngine auto-stops on configuration change. If a dictation
        // session is in progress, transparently rebuild the tap so the user
        // doesn't notice the route swap mid-utterance. If the session is idle,
        // there's nothing to repair.
        guard isActivelyRecordingAudio else { return }
        print("🎙️ BuddyDictationManager: AVAudioEngine configuration changed; rebuilding input tap")
        audioEngine.inputNode.removeTap(onBus: 0)
        audioEngine.stop()
        do {
            try installInputTapAndStartAudioEngine()
        } catch {
            print("❌ BuddyDictationManager: failed to rebuild input tap after configuration change: \(error.localizedDescription)")
            let inputID = activeInputID
            let message = userFacingErrorMessage(from: error, fallback: "couldn't recover from audio device change.")
            reportSessionError(message, inputID: inputID)
            cancelCurrentDictation(preserveDraftText: false, notifiesDiscard: false)
        }
    }

    private func handleRecognitionError(
        _ error: Error,
        inputID: UUID?,
        startRequestIdentifier: UUID
    ) {
        guard ownsStartRequest(startRequestIdentifier), activeInputID == inputID else { return }
        if hasFinishedCurrentDictationSession {
            return
        }

        if isFinalizingTranscript && !latestRecognizedText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            finishCurrentDictationSessionIfNeeded(
                shouldSubmitFinalDraft: shouldAutomaticallySubmitFinalDraft
            )
        } else {
            print("❌ Buddy dictation error (\(transcriptionProvider.displayName)): \(error)")
            let message = userFacingErrorMessage(
                from: error,
                fallback: "couldn't transcribe that. try again."
            )
            reportSessionError(message, inputID: inputID)
            cancelCurrentDictation(preserveDraftText: false, notifiesDiscard: false)
        }
    }

    private func finishCurrentDictationSessionIfNeeded(shouldSubmitFinalDraft: Bool) {
        guard !hasFinishedCurrentDictationSession else { return }
        hasFinishedCurrentDictationSession = true

        finalizeFallbackWorkItem?.cancel()
        finalizeFallbackWorkItem = nil

        let finalDraftText = composeDraftText(withTranscribedText: latestRecognizedText)
        let finalTranscriptText = latestRecognizedText.trimmingCharacters(in: .whitespacesAndNewlines)
        let currentDraftCallbacks = draftCallbacks
        let completedInputID = activeInputID
        let completedStartSource = activeStartSource

        if !shouldSubmitFinalDraft && !finalDraftText.isEmpty {
            currentDraftCallbacks?.updateDraftText(finalDraftText)
        }

        stopAudioEngineAndRemoveInputTap()
        activeTranscriptionSession?.cancel()

        resetSessionState()

        guard shouldSubmitFinalDraft else {
            // A microphone-button session that heard nothing must not end
            // silently; its owner shows the empty-result notice.
            if completedStartSource == .microphoneButton, finalTranscriptText.isEmpty {
                reportSessionDiscarded(inputID: completedInputID)
            }
            return
        }
        guard !finalTranscriptText.isEmpty else {
            reportSessionError(Self.noSpeechDetectedMessage, inputID: completedInputID)
            return
        }

        currentDraftCallbacks?.submitDraftText(finalDraftText)
    }

    private func composeDraftText(withTranscribedText transcribedText: String) -> String {
        let trimmedTranscriptText = transcribedText.trimmingCharacters(in: .whitespacesAndNewlines)

        guard !trimmedTranscriptText.isEmpty else {
            return draftTextBeforeCurrentDictation
        }

        let trimmedExistingDraftText = draftTextBeforeCurrentDictation
            .trimmingCharacters(in: .whitespacesAndNewlines)

        guard !trimmedExistingDraftText.isEmpty else {
            return trimmedTranscriptText
        }

        if draftTextBeforeCurrentDictation.hasSuffix(" ") || draftTextBeforeCurrentDictation.hasSuffix("\n") {
            return draftTextBeforeCurrentDictation + trimmedTranscriptText
        }

        return draftTextBeforeCurrentDictation + " " + trimmedTranscriptText
    }

    private func teardownTranscriptConsumer() {
        transcriptEventContinuation?.finish()
        transcriptEventContinuation = nil
        transcriptConsumerTask?.cancel()
        transcriptConsumerTask = nil
    }

    private func ownsStartRequest(_ identifier: UUID) -> Bool {
        activeStartRequestIdentifier == identifier
    }

    @discardableResult
    private func resetSessionState(ifOwnedBy identifier: UUID) -> Bool {
        guard ownsStartRequest(identifier) else { return false }
        resetSessionState()
        return true
    }

    private func tearDownRecognitionSession(ifOwnedBy identifier: UUID) {
        guard ownsStartRequest(identifier) else { return }
        stopAudioEngineAndRemoveInputTap()
        activeTranscriptionSession?.cancel()
        resetSessionState()
    }

    func reportSessionError(_ message: String, inputID: UUID?) {
        lastErrorMessage = message
        sessionEventPublisher.send(.failed(inputID: inputID, message: message))
    }

    private func reportSessionDiscarded(inputID: UUID?) {
        sessionEventPublisher.send(.discarded(inputID: inputID))
    }

    private func resetSessionState() {
        pendingStartRequestIdentifier = UUID()
        teardownTranscriptConsumer()
        activeTranscriptionSession = nil
        draftCallbacks = nil
        activeStartSource = nil
        activeInputID = nil
        activeStartRequestIdentifier = nil
        draftTextBeforeCurrentDictation = ""
        latestRecognizedText = ""
        shouldAutomaticallySubmitFinalDraft = false
        hasFinishedCurrentDictationSession = false
        isPreparingToRecord = false
        isRecordingFromMicrophoneButton = false
        isRecordingFromKeyboardShortcut = false
        isKeyboardShortcutSessionActiveOrFinalizing = false
        isFinalizingTranscript = false
        currentAudioPowerLevel = 0
        recordedAudioPowerHistory = Array(
            repeating: Self.recordedAudioPowerHistoryBaselineLevel,
            count: Self.recordedAudioPowerHistoryLength
        )
        microphoneButtonRecordingStartedAt = nil
        activeRecordingStartedAt = nil
        lastRecordedAudioPowerSampleDate = .distantPast
    }

    /// Hints the next STT session will start with.
    private func buildTranscriptionHints() -> BuddyTranscriptionHints {
        BuddyTranscriptionHints(
            mainAgentDisplayName: mainAgentDisplayName,
            contextTerms: buildContextTerms()
        )
    }

    private func buildContextTerms() -> [String] {
        let baseKeyterms = [
            "Picky",
            "Pi",
            "Codex",
            "SwiftUI",
            "Xcode",
            "Vercel",
            "Next.js",
            "localhost"
        ]

        let combinedKeyterms = baseKeyterms + contextualKeyterms
        var uniqueNormalizedKeyterms = Set<String>()
        var orderedKeyterms: [String] = []

        for keyterm in combinedKeyterms {
            let trimmedKeyterm = keyterm.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmedKeyterm.isEmpty else { continue }

            let normalizedKeyterm = trimmedKeyterm.lowercased()
            if uniqueNormalizedKeyterms.contains(normalizedKeyterm) {
                continue
            }

            uniqueNormalizedKeyterms.insert(normalizedKeyterm)
            orderedKeyterms.append(trimmedKeyterm)
        }

        return orderedKeyterms
    }

    private func updateAudioPowerLevel(from audioBuffer: AVAudioPCMBuffer) {
        guard let channelData = audioBuffer.floatChannelData else { return }

        let channelSamples = channelData[0]
        let frameCount = Int(audioBuffer.frameLength)
        guard frameCount > 0 else { return }

        var summedSquares: Float = 0
        for sampleIndex in 0..<frameCount {
            let sample = channelSamples[sampleIndex]
            summedSquares += sample * sample
        }

        let rootMeanSquare = sqrt(summedSquares / Float(frameCount))
        let boostedLevel = min(max(rootMeanSquare * 10.2, 0), 1)

        DispatchQueue.main.async { [weak self] in
            guard let self else { return }

            let smoothedAudioPowerLevel = max(
                CGFloat(boostedLevel),
                self.currentAudioPowerLevel * 0.72
            )
            self.currentAudioPowerLevel = smoothedAudioPowerLevel

            let now = Date()
            if now.timeIntervalSince(self.lastRecordedAudioPowerSampleDate)
                >= Self.recordedAudioPowerHistorySampleIntervalSeconds {
                self.lastRecordedAudioPowerSampleDate = now
                self.appendRecordedAudioPowerSample(
                    max(CGFloat(boostedLevel), Self.recordedAudioPowerHistoryBaselineLevel)
                )
            }
        }
    }

    private func appendRecordedAudioPowerSample(_ audioPowerSample: CGFloat) {
        var updatedRecordedAudioPowerHistory = recordedAudioPowerHistory
        updatedRecordedAudioPowerHistory.append(audioPowerSample)

        if updatedRecordedAudioPowerHistory.count > Self.recordedAudioPowerHistoryLength {
            updatedRecordedAudioPowerHistory.removeFirst(
                updatedRecordedAudioPowerHistory.count - Self.recordedAudioPowerHistoryLength
            )
        }

        recordedAudioPowerHistory = updatedRecordedAudioPowerHistory
    }

    private func requestMicrophoneAndSpeechPermissionsIfNeeded() async -> Bool {
        let hasMicrophonePermission = await requestMicrophonePermissionIfNeeded()
        guard hasMicrophonePermission else {
            lastErrorMessage = "microphone permission is required for push to talk."
            return false
        }

        guard transcriptionProvider.requiresSpeechRecognitionPermission else {
            return true
        }

        let hasSpeechRecognitionPermission = await requestSpeechRecognitionPermissionIfNeeded()
        guard hasSpeechRecognitionPermission else {
            lastErrorMessage = "speech recognition permission is required for push to talk."
            return false
        }

        return true
    }

    /// macOS can show the microphone/speech sheet again if we accidentally fan out
    /// multiple permission requests before the first one finishes. We keep exactly
    /// one in-flight request task so rapid repeat presses all await the same result.
    ///
    /// After the task completes, we skip re-requesting for a short cooldown period
    /// so macOS has time to update its authorization cache. This prevents the
    /// permission dialog from popping up again on rapid follow-up presses.
    private func requestMicrophoneAndSpeechPermissionsWithoutDuplicatePrompts() async -> Bool {
        // Unit tests exercise the voice state machine without a real microphone.
        // Skip the system permission prompts here, matching the permission-probe
        // guards elsewhere in the app (e.g. CompanionManager.requestScreenContentPermission).
        guard !PickyRuntimeEnvironment.isRunningUnitTests else { return true }

        // If a permission request is already in-flight, reuse it.
        if let activePermissionRequestTask {
            return await activePermissionRequestTask.value
        }

        // If we just finished a permission request very recently, skip re-requesting.
        // macOS can briefly report .notDetermined even after the user tapped Allow,
        // so we trust the cached result for a short window.
        if let lastPermissionRequestCompletedAt,
           Date().timeIntervalSince(lastPermissionRequestCompletedAt) < 1.0 {
            return AVCaptureDevice.authorizationStatus(for: .audio) != .denied
                && AVCaptureDevice.authorizationStatus(for: .audio) != .restricted
        }

        let permissionRequestTask = Task { @MainActor in
            await self.requestMicrophoneAndSpeechPermissionsIfNeeded()
        }

        activePermissionRequestTask = permissionRequestTask

        let hasPermissions = await permissionRequestTask.value
        activePermissionRequestTask = nil
        lastPermissionRequestCompletedAt = Date()
        return hasPermissions
    }

    private func requestMicrophonePermissionIfNeeded() async -> Bool {
        switch AVCaptureDevice.authorizationStatus(for: .audio) {
        case .authorized:
            currentPermissionProblem = nil
            return true
        case .notDetermined:
            do {
                let isGranted = try await PickySystemPermissionGateway.shared.requestMicrophoneAccess()
                currentPermissionProblem = isGranted ? nil : .microphoneAccessDenied
                return isGranted
            } catch {
                currentPermissionProblem = .microphoneAccessDenied
                return false
            }
        case .denied, .restricted:
            currentPermissionProblem = .microphoneAccessDenied
            return false
        @unknown default:
            currentPermissionProblem = .microphoneAccessDenied
            return false
        }
    }

    private func requestSpeechRecognitionPermissionIfNeeded() async -> Bool {
        switch SFSpeechRecognizer.authorizationStatus() {
        case .authorized:
            currentPermissionProblem = nil
            return true
        case .notDetermined:
            do {
                let authorizationStatus = try await PickySystemPermissionGateway.shared.requestSpeechRecognitionAuthorization()
                let isGranted = authorizationStatus == .authorized
                currentPermissionProblem = isGranted ? nil : .speechRecognitionDenied
                return isGranted
            } catch {
                currentPermissionProblem = .speechRecognitionDenied
                return false
            }
        case .denied, .restricted:
            currentPermissionProblem = .speechRecognitionDenied
            return false
        @unknown default:
            currentPermissionProblem = .speechRecognitionDenied
            return false
        }
    }

    func openRelevantPrivacySettings() {
        let settingsURLString: String

        switch currentPermissionProblem {
        case .microphoneAccessDenied:
            settingsURLString = "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone"
        case .speechRecognitionDenied:
            settingsURLString = "x-apple.systempreferences:com.apple.preference.security?Privacy_SpeechRecognition"
        case nil:
            settingsURLString = "x-apple.systempreferences:com.apple.preference.security"
        }

        guard let settingsURL = URL(string: settingsURLString) else { return }
        NSWorkspace.shared.open(settingsURL)
    }

    /// Computed (not stored) so the lookup happens every time at the user's
    /// current locale — a static let would freeze the language at first
    /// access, which breaks runtime language switching.
    private static var noSpeechDetectedMessage: String { L10n.t("dictation.noSpeech") }

    private func userFacingErrorMessage(from error: Error, fallback: String) -> String {
        if isNoSpeechDetectedError(error) {
            return Self.noSpeechDetectedMessage
        }

        if let localizedError = error as? LocalizedError,
           let errorDescription = localizedError.errorDescription?
            .trimmingCharacters(in: .whitespacesAndNewlines),
           !errorDescription.isEmpty {
            return errorDescription
        }

        let errorDescription = error.localizedDescription.trimmingCharacters(in: .whitespacesAndNewlines)
        if !errorDescription.isEmpty,
           errorDescription != "The operation couldn’t be completed." {
            return errorDescription
        }

        return fallback
    }

    private func isNoSpeechDetectedError(_ error: Error) -> Bool {
        let nsError = error as NSError
        if nsError.domain == "kAFAssistantErrorDomain" && nsError.code == 1110 {
            return true
        }
        return error.localizedDescription.localizedCaseInsensitiveContains("No speech detected")
    }
}
