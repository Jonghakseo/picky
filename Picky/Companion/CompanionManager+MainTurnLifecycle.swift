//
//  CompanionManager+MainTurnLifecycle.swift
//  Picky
//
//  Main-turn settlement, cancellation, and voice-response lifecycle.
//  CompanionManager remains the sole mutable owner of all referenced state.
//

import Foundation

@MainActor
extension CompanionManager {
    /// If the cursor is in transient mode (user toggled "Show Picky" off),
    /// waits for any pointing animation to finish, then
    /// fades out the overlay after a 1-second pause. Cancelled automatically
    /// if the user starts another push-to-talk interaction.
    func scheduleTransientHideIfNeeded() {
        guard !isCursorPreferenceEnabled && overlayVisibility.isOverlayVisible else { return }
        guard !overlayVisibility.hasActiveTransientBlocker else { return }

        overlayVisibility.scheduleTransientHide(whilePointingAnimationActive: { [weak self] in
            self?.detectedElementScreenLocation != nil
        })
    }

    // Shared with CompanionManager+SpeechLifecycle.swift; state remains owned by CompanionManager.
    var shouldSuppressSpokenAudioForVoiceInput: Bool {
        isPushToTalkShortcutHeld || isVoiceInputAudioSuppressionActive || buddyDictationManager.isDictationInProgress
    }

    func updateVoiceInputAudioSuppression(isVoiceInputActive: Bool) {
        guard isVoiceInputActive else {
            isVoiceInputAudioSuppressionActive = false
            return
        }

        isVoiceInputAudioSuppressionActive = true
        // Audio suppression is purely an output-axis concern. The cursor
        // presentation is derived by PickyCursorVoiceStatePolicy, which
        // already ranks live voice input above any agent playback state.
        stopCurrentSpeech()
    }

    func interruptSpokenResponseForVoiceInput() {
        // Capture before this barge-in settles local state or begins a new
        // turn. The abort command must still precede the next submission, but
        // its eventual acknowledgment must not touch the turn that follows.
        let cancellation = makeMainTurnCancellation()
        stopCurrentSpeech()
        // Barge-in means the interrupted turn is over for the local
        // presentation the moment the user takes the microphone: settle it
        // synchronously instead of waiting for the daemon round trip.
        if cancellation.shouldSettleLocalState {
            settleMainTurnAfterCancellation()
        }
        // A late cancellation acknowledgment must not settle the next voice input.
        mainTurnGeneration &+= 1
        Task { [weak self] in
            _ = await self?.cancelMainTurn(cancellation, stopsLocalSpeech: false, source: .voiceBargeIn)
        }
        updateVoiceInputAudioSuppression(isVoiceInputActive: true)
        reduceVoiceInteraction(.abort)
    }

    /// Closes the main turn's reply from the cancel pill and lets its work continue: speech
    /// stops, the cursor bubble and drawings leave, and the rest of this turn's reply stays
    /// silent and off screen. The final answer remains in the main conversation.
    func dismissMainTurnReply() {
        let contextID = latestOverlayContextID
        PickyLog.notice(
            .sessionUI,
            prefix: "Picky cancellation",
            message: "event=mainTurnReplyDismissed contextID=\(contextID ?? "none") generation=\(mainTurnGeneration)"
        )
        interactionCoordinator.accept(
            .replyDismissed(contextID: contextID),
            correlation: PickyInteractionCorrelation(contextID: contextID, source: .system)
        )
        // System messages and unowned replies speak through the voice machine, not the reducer.
        stopCurrentSpeech()
        updateMainCancelPillPresentation()
    }

    var isMainTurnReplyDismissed: Bool {
        latestOverlayContextID.map(isReplyDismissed(contextID:)) ?? false
    }

    func isReplyDismissed(contextID: String) -> Bool {
        interactionCoordinator.projection.state.dismissedReplyContextIDs.contains(contextID)
    }

    /// Ends a voice wait whose reply was dismissed, the way a delivered reply would, minus the reply.
    func releaseAwaitingAgentResponseWithoutReply() {
        deferredFinishAwaitingAgentResponseTask?.cancel()
        deferredFinishAwaitingAgentResponseTask = nil
        deferredFinishAwaitingAgentResponseSessionID = nil
        responseStateTask?.cancel()
        responseStateTask = nil
        pendingAgentResponseStartedAt = nil
        activeMainTurnFollowUpSessionID = nil
        currentVoicePromptPreview = nil
        if voiceInteractionState.phase == .loading {
            reduceVoiceInteraction(.reset)
        } else {
            updateVoicePresentation()
        }
    }

    /// Stops the main turn and any pending Pickle delivery. A successfully
    /// handed-off Pickle runs independently.
    @discardableResult
    func cancelMainTurn(source: PickyMainTurnCancellationSource = .stopButton) async -> Bool {
        await cancelMainTurn(makeMainTurnCancellation(), stopsLocalSpeech: true, source: source)
    }

    private func makeMainTurnCancellation() -> MainTurnCancellation {
        let hasPendingAgentResponse = pendingAgentResponseStartedAt != nil
        let shouldSettleLocalState = PickyMainCancelPillPolicy.isMainTurnInFlight(
            hasPendingAgentResponse: hasPendingAgentResponse,
            voiceState: voiceState,
            isWaitingForCursorResponse: isWaitingForCursorResponse,
            hasLiveActivities: !mainActivity.liveActivities.isEmpty,
            hasActiveFollowUpTurn: activeMainTurnFollowUpSessionID != nil
        )
        let shouldAbortFollowUpPickle = PickyMainCancelPillPolicy.shouldAbortFollowUpPickle(
            hasPendingAgentResponse: hasPendingAgentResponse,
            voiceState: voiceState
        )
        return MainTurnCancellation(
            shouldSettleLocalState: shouldSettleLocalState,
            followUpSessionID: PickyMainCancelPillPolicy.followUpAbortTarget(
                activeMainTurnFollowUpSessionID: activeMainTurnFollowUpSessionID,
                voiceFollowUpSessionID: voiceFollowUpSessionIDForCurrentUtterance,
                shouldAbortVoiceFollowUpPickle: shouldAbortFollowUpPickle
            ),
            generation: mainTurnGeneration,
            armedPickleDispatchToken: activeArmedPickleDispatch?.token
        )
    }

    private func cancelMainTurn(
        _ cancellation: MainTurnCancellation,
        stopsLocalSpeech: Bool,
        source: PickyMainTurnCancellationSource
    ) async -> Bool {
        PickyLog.notice(
            .sessionUI,
            prefix: "Picky cancellation",
            message: "event=mainTurnCancellationRequested source=\(source.rawValue) followUpSessionID=\(cancellation.followUpSessionID ?? "none") generation=\(cancellation.generation)"
        )
        guideMode.mainTurnCancelled()
        // Stop narration now; keep cancellation retryable until agentd accepts.
        if stopsLocalSpeech {
            stopCurrentSpeech()
        }
        let mainAbortCommand = PickyCommandEnvelope(type: .abortMainAgent)
        let followUpAbortCommand = cancellation.followUpSessionID.map {
            PickyCommandEnvelope(type: .abort, sessionId: $0)
        }
        let cancellationCommandIDs = [mainAbortCommand.id, followUpAbortCommand?.id].compactMap { $0 }
        pendingMainTurnCancellationCommandIDs.formUnion(cancellationCommandIDs)
        defer {
            pendingMainTurnCancellationCommandIDs.subtract(cancellationCommandIDs)
            completedMainTurnCancellationCommandIDs.formUnion(cancellationCommandIDs)
            updateMainCancelPillPresentation()
        }

        do {
            async let mainAbortRejection = agentClient.sendAwaitingError(mainAbortCommand, timeout: 1.0)
            async let followUpAbortRejection: PickyErrorEvent? = {
                guard let followUpAbortCommand else { return nil }
                return try await agentClient.sendAwaitingError(followUpAbortCommand, timeout: 1.0)
            }()
            let (mainRejection, followUpRejection) = try await (mainAbortRejection, followUpAbortRejection)
            if let mainRejection {
                print("⚠️ Failed to abort Picky main turn: \(mainRejection.message)")
                return false
            }
            if let followUpRejection {
                print("⚠️ Failed to abort Pickle session: \(followUpRejection.message)")
                return false
            }
        } catch {
            print("⚠️ Failed to abort Picky main turn: \(error)")
            return false
        }

        // Never settle a newer PTT or typed turn with this cancellation result.
        guard mainTurnGeneration == cancellation.generation else { return false }
        onboarding?.cancelRequest(message: L10n.t("onboarding.request.cancelled"))
        if let armedPickleDispatchToken = cancellation.armedPickleDispatchToken,
           activeArmedPickleDispatch?.token == armedPickleDispatchToken {
            activeArmedPickleDispatch = nil
        }
        if cancellation.shouldSettleLocalState {
            settleMainTurnAfterCancellation()
        }
        return true
    }

    private func settleMainTurnAfterCancellation() {
        deferredFinishAwaitingAgentResponseTask?.cancel()
        deferredFinishAwaitingAgentResponseTask = nil
        deferredFinishAwaitingAgentResponseSessionID = nil
        responseStateTask?.cancel()
        responseStateTask = nil
        pendingAgentResponseStartedAt = nil
        // User-initiated cancellation: drop the chips immediately (and any
        // pending linger) — there is no settled response to linger beside.
        mainActivity.clearImmediately()
        activeMainTurnFollowUpSessionID = nil
        currentVoicePromptPreview = nil
        // This is the same abort reduction used by the voice interruption path.
        // It clears the voice projection even though agentd's abort command has
        // no matching mainTurnSettled event.
        reduceVoiceInteraction(.abort)
        // Typed Quick Input uses the interaction coordinator rather than the
        // voice machine. Reset its waiting output as well so the cursor cannot
        // remain in the processing projection after a successful abort.
        interactionCoordinator.accept(
            .mainAgentSessionReset,
            correlation: PickyInteractionCorrelation(source: .system)
        )
    }

    func beginAwaitingAgentResponse(recognizedTranscript: String? = nil) {
        beginMainTurnGeneration()
        activeMainTurnFollowUpSessionID = voiceFollowUpSessionIDForCurrentUtterance
        deferredFinishAwaitingAgentResponseTask?.cancel()
        deferredFinishAwaitingAgentResponseTask = nil
        deferredFinishAwaitingAgentResponseSessionID = nil
        if !buddyDictationManager.isDictationInProgress {
            updateVoiceInputAudioSuppression(isVoiceInputActive: false)
        }
        stopCurrentSpeech()
        let trimmedTranscript = recognizedTranscript?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        currentVoicePromptPreview = trimmedTranscript.isEmpty ? nil : trimmedTranscript
        let startedAt = Date()
        pendingAgentResponseStartedAt = startedAt
        latestAgentSessionSummary = L10n.t("agent.summary.preparingResponse")
        reduceVoiceInteraction(.loadingStarted(
            inputID: interactionVoiceInputID,
            transcript: trimmedTranscript,
            targetSessionID: voiceFollowUpSessionIDForCurrentUtterance,
            now: startedAt,
            promptBubbleVisibility: .visible
        ))
        scheduleRecognizedTranscriptAutoHide(trimmedTranscript: trimmedTranscript)
    }

    private func scheduleRecognizedTranscriptAutoHide(trimmedTranscript: String) {
        voicePromptBubbleAutoHideTask?.cancel()
        voicePromptBubbleAutoHideTask = nil
        guard !trimmedTranscript.isEmpty else { return }

        let visibleDuration = Self.recognizedTranscriptVisibleDuration
        voicePromptBubbleAutoHideTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(visibleDuration * 1_000_000_000))
            guard !Task.isCancelled else { return }
            await MainActor.run { [weak self] in
                guard let self else { return }
                // Only retract the bubble if it's still showing the same
                // recognized transcript. If the agent already responded, or a
                // new utterance replaced it, the didSet on voicePromptBubbleState
                // already cancelled this task — but guard defensively anyway.
                guard case .recognized = self.voicePromptBubbleState else { return }
                self.reduceVoiceInteraction(.promptBubbleAutoHide)
                self.currentVoicePromptPreview = nil
            }
        }
    }

    /// Releases cursor state tied to a session that just transitioned to a terminal
    /// status. The normal completion path runs through `quickReply` -> `finishAwaitingAgentResponse`,
    /// but HUD aborts (and runtime cancel/fail) reach the client only as a projection
    /// status change to `.cancelled` / `.failed` — no `quickReply` ever lands. Without this hook the
    /// cursor stays at `.processing` (yellow) forever because both channels that drive it
    /// (`pendingAgentResponseStartedAt` + interaction state `.waitingForAgent`) never clear.
    ///
    /// The publisher only reports a first terminal arrival, so duplicate terminal
    /// frames never reach this. It stays side-effect-light when nothing matches:
    ///   - voice-follow-up tracking is only released when the terminated session is the
    ///     one the cursor is actively waiting on;
    ///   - the interaction-coordinator dispatch is harmless when the reducer never
    ///     observed an `agentSubmissionAccepted` for this sessionID.
    func releaseCursorForTerminatedSession(sessionID: String, status: PickySessionStatus) {
        if activeMainTurnFollowUpSessionID == sessionID {
            activeMainTurnFollowUpSessionID = nil
        }
        releaseDeferredAcceptedReceiptIfNeeded(sessionID: sessionID)
        // Only release the voice-input "awaiting agent" timing when the cursor is
        // actually waiting on THIS session. Otherwise we'd race-clear a fresh voice
        // turn that started against a different (still-running) Pickle, or an in-flight
        // spoken reply for an unrelated completed session.
        if voiceFollowUpSessionIDForCurrentUtterance == sessionID {
            deferredFinishAwaitingAgentResponseTask?.cancel()
            deferredFinishAwaitingAgentResponseTask = nil
            deferredFinishAwaitingAgentResponseSessionID = nil
            responseStateTask?.cancel()
            responseStateTask = nil
            pendingAgentResponseStartedAt = nil
            currentVoicePromptPreview = nil
            setVoiceFollowUpSessionIDForCurrentUtterance(nil, caller: "session-terminated-\(status.rawValue)")
            // Re-run the voice presentation pipeline. With pendingAgentResponseStartedAt
            // cleared and no dictation in progress, this falls through to the
            // `reduceVoiceInteraction(.reset)` branch which moves voiceState out of
            // `.processing` (the yellow cursor) back to `.idle`. Without this nudge the
            // PickyVoiceInteractionMachine stays parked in `.loading` and voiceState
            // never updates because nothing else drives a projection refresh.
            updateVoicePresentation()
        }
        // Dispatch the synthetic terminal event into the interaction reducer so any
        // `.waitingForAgent` output that the reducer recorded against this session
        // (CLI / quickInput / voice with cursor presentation) flips back to `.idle`.
        // The reducer is idempotent: unknown sessionIDs become `.staleEvent` records.
        interactionCoordinator.accept(
            .sessionTerminated(sessionID: sessionID),
            correlation: PickyInteractionCorrelation(sessionID: sessionID, source: .agent)
        )
    }

    private func releaseDeferredAcceptedReceiptIfNeeded(sessionID: String) {
        guard deferredFinishAwaitingAgentResponseSessionID == sessionID else { return }
        deferredFinishAwaitingAgentResponseTask?.cancel()
        deferredFinishAwaitingAgentResponseTask = nil
        deferredFinishAwaitingAgentResponseSessionID = nil
        pendingAgentResponseStartedAt = nil
        currentVoicePromptPreview = nil
        if voiceInteractionState.phase == .loading {
            reduceVoiceInteraction(.reset)
        } else {
            updateVoicePresentation()
        }
    }

    func finishAwaitingAgentResponse(
        visibleText: String,
        spokenText: String?,
        enforceMinimumProcessingDuration: Bool = false,
        deferredSessionID: String? = nil
    ) {
        if enforceMinimumProcessingDuration,
           let pendingAgentResponseStartedAt,
           Date().timeIntervalSince(pendingAgentResponseStartedAt) < Self.minimumVoiceProcessingDisplayDuration {
            let remainingDelay = Self.minimumVoiceProcessingDisplayDuration - Date().timeIntervalSince(pendingAgentResponseStartedAt)
            deferredFinishAwaitingAgentResponseTask?.cancel()
            deferredFinishAwaitingAgentResponseSessionID = deferredSessionID
            deferredFinishAwaitingAgentResponseTask = Task { [weak self] in
                try? await Task.sleep(nanoseconds: UInt64(max(remainingDelay, 0) * 1_000_000_000))
                guard !Task.isCancelled else { return }
                await MainActor.run { [weak self] in
                    self?.finishAwaitingAgentResponse(visibleText: visibleText, spokenText: spokenText)
                }
            }
            return
        }

        deferredFinishAwaitingAgentResponseTask?.cancel()
        deferredFinishAwaitingAgentResponseTask = nil
        deferredFinishAwaitingAgentResponseSessionID = nil
        responseStateTask?.cancel()
        responseStateTask = nil
        pendingAgentResponseStartedAt = nil
        activeMainTurnFollowUpSessionID = nil
        latestAgentSessionSummary = visibleText
        currentVoicePromptPreview = nil
        let textToSpeak = spokenText?.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let textToSpeak, !textToSpeak.isEmpty else {
            reduceVoiceInteraction(.textReply(text: visibleText))
            if !shouldSuppressSpokenAudioForVoiceInput {
                scheduleTransientHideIfNeeded()
            }
            return
        }
        guard !shouldSuppressSpokenAudioForVoiceInput else {
            stopCurrentSpeech()
            reduceVoiceInteraction(.textReply(text: visibleText))
            return
        }
        speakSystemMessage(textToSpeak)
    }

}
