//
//  PickySessionViewModel+SessionProjectionV2.swift
//  Picky
//

import Foundation

/// A recovery response is a localhost round trip. Five seconds is generous for
/// the daemon's session barrier while still repairing a lost request long
/// before a person notices the Pickle has stopped moving.
let sessionProjectionRecoveryDeadlineNanoseconds: UInt64 = 5_000_000_000

extension PickySessionListViewModel {
    /// Routes command-correlated recovery rejections to the per-session
    /// coordinator. Other command errors are ignored by the coordinator.
    func handleSessionProjectionRecoveryFailure(commandID: String?) {
        sessionProjectionRecoveryCoordinator?.receiveRecoveryFailure(commandID: commandID)
    }

    /// Fired by the recovery deadline armed below. A request ID that is no
    /// longer outstanding resolves to a no-op inside the coordinator, so the
    /// deadline never needs cancelling.
    func handleSessionProjectionRecoveryDeadline(sessionID: String, requestID: String) {
        sessionProjectionRecoveryCoordinator?.recoveryDeadlineElapsed(sessionID: sessionID, requestID: requestID)
    }

    /// Last-resort repair for a session whose projection can no longer be
    /// fixed by asking the daemon again.
    func reconnectStalledProjectionOwner(sessionID: String) {
        pickySessionLog("projection stalled, reconnecting owner session=\(sessionID)")
        lastError = L10n.t("hud.session.sync.reconnecting")
        projectionOwnerReconnector?.reconnectProjectionOwner(sessionID: sessionID)
    }

    static func makeSessionProjectionRecoveryCoordinator(for viewModel: PickySessionListViewModel) -> PickySessionRecoveryCoordinator {
        PickySessionRecoveryCoordinator(
            requestSnapshot: { [weak viewModel] sessionID, requestID in
                Task { @MainActor [weak viewModel] in
                    guard let viewModel else { return }
                    do {
                        try await viewModel.client.send(PickyCommandEnvelope(
                            id: requestID,
                            type: .getSessionProjectionSnapshot,
                            sessionId: sessionID,
                            requestId: requestID
                        ))
                    } catch {
                        viewModel.lastError = L10n.t("hud.session.sync.recoveryFailed", error.localizedDescription)
                        viewModel.handleSessionProjectionRecoveryFailure(commandID: requestID)
                        return
                    }
                    // Armed only after the frame is on the wire, so transport
                    // latency never counts against the daemon's answer.
                    try? await Task.sleep(nanoseconds: sessionProjectionRecoveryDeadlineNanoseconds)
                    viewModel.handleSessionProjectionRecoveryDeadline(sessionID: sessionID, requestID: requestID)
                }
            },
            applySnapshot: { [weak viewModel] snapshot, _, origin in viewModel?.applySessionProjectionSnapshot(snapshot, origin: origin) },
            applyTransaction: { [weak viewModel] transaction in viewModel?.applySessionProjectionTransaction(transaction) },
            onProjectionStalled: { [weak viewModel] sessionID in
                viewModel?.reconnectStalledProjectionOwner(sessionID: sessionID)
            }
        )
    }

    private func applySessionProjectionSnapshot(
        _ snapshot: PickySessionProjectionSnapshot,
        origin: PickySessionRecoveryCoordinator.SnapshotOrigin
    ) {
        guard let storage = sessionProjectionStorage as? PickyRegistrySessionProjectionStorage else {
            lastError = L10n.t("hud.session.sync.storageUnavailable")
            return
        }
        let previous = sessionProjectionStorage.session(id: snapshot.sessionId)
        archiveCoordinator.noteDaemonArchiveRecord(sessionID: snapshot.sessionId, archived: snapshot.projection.archived)
        applyArchiveIntentUpdate(
            PickySessionProjectionArchiveIntentPolicy.snapshotUpdate(
                archived: snapshot.projection.archived,
                origin: origin,
                pendingLocalIntent: pendingArchiveIntentBySessionID[snapshot.sessionId],
                locallyArchived: archiveStore.manuallyArchivedSessionIDs.contains(snapshot.sessionId)
            ),
            sessionID: snapshot.sessionId
        )
        let shouldArchive = archiveStore.manuallyArchivedSessionIDs.contains(snapshot.sessionId)
        guard let card = storage.applyProjectionSnapshot(snapshot, archived: shouldArchive) else {
            lastError = L10n.t("hud.session.sync.invalidSnapshot")
            return
        }
        composerDraftController.reconcileOptimisticMessages(
            sessionID: card.id, messages: card.messages,
            queuedInputs: card.queuedSteers + card.queuedFollowUps
        )
        rewindUndo.conversationChanged(sessionID: card.id, messages: card.messages)
        // Every snapshot carries the daemon's unread mark, bootstrap included.
        syncUnreadMark(for: card, archived: shouldArchive)
        if origin == .recovery {
            applyLiveProjectionTransitionEffects(
                previous: previous,
                incoming: card,
                shouldArchive: shouldArchive
            )
        }
        // Match v1 bootstrap/upsert behavior: start git metadata work before
        // the card first renders, and seed notifications for cold snapshots.
        prefetchContextLineMetadata(for: card, archived: shouldArchive)
        if previous == nil {
            // Cold snapshots seed terminal dedupe even when the card is archived.
            markNotificationDeliveredIfNeeded(for: card)
        } else if !shouldArchive {
            deliverNotificationIfNeeded(for: card)
        }
        // A snapshot only ever adds or replaces one session, so it cannot
        // prove that the selected session is gone. Membership is settled once,
        // in `applySessionProjectionBootstrapCompletion`.
        syncSelectionAfterSessionListChange(
            skippingRedundantPublishedAssignments: true,
            deferringUnknownSessionDemotion: true
        )
        // The other three targets are process-transient and every setter
        // already requires the session to be in `sessions`, so they can never
        // name a session that has not arrived yet.
        syncScreenContextTargetAfterSessionListChange()
        sessionProjectionTransitions.publish(snapshot: snapshot, applied: card)
    }

    /// Starts the context line's git and PR loads before an active card first
    /// renders, so switching to it paints them at once. An archived card shows
    /// no context line (opening one restores it first, and the line loads its
    /// own), so its folder is not asked about: at a restart those folders were
    /// a third of the git work (docs/multi-platform-plan.md 7.5).
    private func prefetchContextLineMetadata(for card: SessionCard, archived: Bool) {
        guard !archived else { return }
        PickyGitRepositoryStatus.prefetchIfNeeded(cwd: card.cwd)
        PickyGitHubPullRequestStatus.prefetchIfNeeded(
            cwd: card.cwd,
            artifactURLs: card.artifacts.compactMap(\.url)
        )
    }

    /// Invoked from the router's snapshot callback rather than from
    /// source-free projection application, so only a snapshot that belongs to
    /// the current bootstrap ends the initial loading state.
    func handleSessionProjectionSnapshotReceived() {
        disarmInitialSnapshotWatchdog()
        isLoadingInitialSessionSnapshot = false
    }
    private func applySessionProjectionTransaction(_ transaction: PickySessionProjectionTransaction) {
        guard let storage = sessionProjectionStorage as? PickyRegistrySessionProjectionStorage else {
            lastError = L10n.t("hud.session.sync.storageUnavailable")
            return
        }
        if storage.applyAsyncTaskDetailTransaction(transaction) { return }
        let previous = sessionProjectionStorage.session(id: transaction.sessionId)
        let invalidatesSlashCommandCache = transactionChangesSlashCommandMetadata(transaction, storage: storage)
        let wasActive = storage.registry.activeSessionIDs.contains(transaction.sessionId)
        synchronizeArchiveIntent(for: transaction)
        let shouldArchive = archiveStore.manuallyArchivedSessionIDs.contains(transaction.sessionId)
        guard let card = storage.applyProjectionTransaction(transaction, archived: shouldArchive) else {
            lastError = L10n.t("hud.session.sync.missingInitialState")
            return
        }
        composerDraftController.reconcileOptimisticMessages(
            sessionID: card.id, messages: card.messages,
            queuedInputs: card.queuedSteers + card.queuedFollowUps
        )
        rewindUndo.conversationChanged(sessionID: card.id, messages: card.messages)
        let isActive = storage.registry.activeSessionIDs.contains(transaction.sessionId)
        if wasActive != isActive {
            syncSelectionAfterSessionListChange()
            syncScreenContextTargetAfterSessionListChange()
        }
        // V2 no longer routes through `upsert`, so retain its cache warming
        // side effect without making card materialization globally observable.
        prefetchContextLineMetadata(for: card, archived: shouldArchive)
        if shouldInvalidateSlashCommandCache(previous: previous, incoming: card)
            || invalidatesSlashCommandCache
            || transactionContainsPiSessionPathLog(transaction) {
            invalidateSlashCommandCache(sessionID: card.id)
        }
        applyLiveProjectionTransitionEffects(
            previous: previous,
            incoming: card,
            shouldArchive: shouldArchive
        )
        if !shouldArchive {
            deliverNotificationIfNeeded(for: card)
        }
        sessionProjectionTransitions.publish(transaction: transaction, applied: card)
    }

    private func transactionContainsPiSessionPathLog(_ transaction: PickySessionProjectionTransaction) -> Bool {
        transaction.mutations.contains { mutation in
            guard case .logAppend(let line) = mutation else { return false }
            return SessionCard.piSessionFilePath(fromLogLine: line) != nil
        }
    }

    /// `materializedSessionCard()` intentionally gives a log-derived Pi path
    /// precedence over metadata. Inspect the patch against registry metadata
    /// directly so that presentation fallback cannot hide a path or cwd change
    /// from the slash-command cache.
    private func transactionChangesSlashCommandMetadata(
        _ transaction: PickySessionProjectionTransaction,
        storage: PickyRegistrySessionProjectionStorage
    ) -> Bool {
        guard case .loaded(let metadata) = storage.registry
            .existingSessionStore(sessionID: transaction.sessionId)?
            .metaStore.metadataState
        else { return false }
        var cwd = metadata.cwd
        var piSessionFilePath = metadata.piSessionFilePath
        var changed = false
        for mutation in transaction.mutations {
            guard case .metaPatch(let patch) = mutation else { continue }
            switch patch.cwd {
            case .unchanged: break
            case .clear:
                changed = changed || cwd != nil
                cwd = nil
            case .set(let replacement):
                changed = changed || cwd != replacement
                cwd = replacement
            }
            switch patch.piSessionFilePath {
            case .unchanged: break
            case .clear:
                changed = changed || piSessionFilePath != nil
                piSessionFilePath = nil
            case .set(let replacement):
                changed = changed || piSessionFilePath != replacement
                piSessionFilePath = replacement
            }
        }
        return changed
    }

    private func applyLiveProjectionTransitionEffects(
        previous: SessionCard?,
        incoming card: SessionCard,
        shouldArchive: Bool
    ) {
        reconcileTodoProgressExpansion(sessionID: card.id, previousState: previous?.todoState, currentState: card.todoState)
        reconcileSubagentInvocationExpansion(
            sessionID: card.id,
            messages: card.messages,
            previousRuns: previous?.subagentRuns ?? [],
            currentRuns: card.subagentRuns
        )
        syncUnreadMark(for: card, archived: shouldArchive)
        if shouldArchive {
            releaseArchivedTerminalChildIfCommitted(card)
            return
        }
        releasedArchivedChildSessionIDs.remove(card.id)
        requestDoneFlashIfNeeded(previousStatus: previous?.status, incoming: card)
    }

    private func synchronizeArchiveIntent(for transaction: PickySessionProjectionTransaction) {
        for mutation in transaction.mutations {
            guard case .metaPatch(let patch) = mutation,
                  case .set(let archived) = patch.archived
            else { continue }
            archiveCoordinator.noteDaemonArchiveRecord(sessionID: transaction.sessionId, archived: archived)
            applyArchiveIntentUpdate(
                PickySessionProjectionArchiveIntentPolicy.transactionUpdate(
                    archived: archived,
                    pendingLocalIntent: pendingArchiveIntentBySessionID[transaction.sessionId]
                ),
                sessionID: transaction.sessionId
            )
        }
    }

    private func applyArchiveIntentUpdate(
        _ update: PickySessionProjectionArchiveIntentUpdate,
        sessionID: String
    ) {
        switch update {
        case .preserve:
            return
        case .set(let archived), .setAndResolvePending(let archived):
            if case .setAndResolvePending = update {
                clearPendingArchiveIntent(sessionID: sessionID)
            }
            if archived { archiveStore.manuallyArchivedSessionIDs.insert(sessionID) }
            else { archiveStore.manuallyArchivedSessionIDs.remove(sessionID); archiveCoordinator.sessionRestored(sessionID: sessionID, client: client) }
            archiveStore.archivedSessionIDs = archiveStore.manuallyArchivedSessionIDs
        }
    }
}
