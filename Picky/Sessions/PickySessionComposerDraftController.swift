//
//  PickySessionComposerDraftController.swift
//  Picky
//
//  Owns composer draft persistence, attachment draft persistence, and pending
//  draft requests for the session list facade. The ViewModel remains the
//  ObservableObject and selection side-effect owner.
//

import Combine
import Foundation

struct PickyComposerDraftRequest: Equatable, Identifiable {
    let id: String
    /// `nil` when the request only brings a notice and the editor stays as it is.
    let text: String?
    /// Set when the request also replaces the composer's attachments.
    var attachmentPaths: [String]? = nil
    /// Shown under the composer once the request is applied.
    var notice: String? = nil
    /// Replaces `notice` with a way to fix the refusal when the composer can offer one.
    var recovery: PickyComposerRecovery? = nil
}

/// A refused send the composer can offer to fix in place.
enum PickyComposerRecovery: Equatable {
    /// The Pickle's working folder no longer exists, so its runtime cannot start.
    case missingWorkingDirectory
}

enum PickyQueuedInputRestoreAvailability: Equatable {
    case unavailable
    case available
    case blockedByScreenContext(attachedImagesCount: Int)

    static func resolve(
        visibleQueue: PickyVisibleQueue,
        kind: PickyQueueClearKind = .all
    ) -> Self {
        let items = visibleQueue.items(for: kind)
        guard !items.isEmpty else { return .unavailable }
        let attachedImagesCount = items.reduce(0) { partialResult, item in
            partialResult + max(0, item.attachedImagesCount ?? 0)
        }
        return attachedImagesCount > 0
            ? .blockedByScreenContext(attachedImagesCount: attachedImagesCount)
            : .available
    }
}

enum PickyQueuedInputRestoreError: LocalizedError, Equatable {
    case blockedByScreenContext(attachedImagesCount: Int)

    var errorDescription: String? {
        switch self {
        case .blockedByScreenContext(let attachedImagesCount):
            L10n.t("hud.queue.restore.blockedByScreenContext.error", Int64(attachedImagesCount))
        }
    }
}

enum PickyQueuedInputDraftPolicy {
    static func queuedInputText(
        visibleQueue: PickyVisibleQueue,
        kind: PickyQueueClearKind = .all
    ) -> String? {
        let merged = visibleQueue.items(for: kind)
            .map(\.userFacingText)
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
            .joined(separator: "\n\n")
        return merged.isEmpty ? nil : merged
    }

    static func draftRestoringQueuedInputs(
        draft: String,
        visibleQueue: PickyVisibleQueue,
        kind: PickyQueueClearKind = .all
    ) -> String? {
        guard let queuedText = queuedInputText(visibleQueue: visibleQueue, kind: kind) else { return nil }
        return draft.isEmpty ? queuedText : "\(draft)\n\n\(queuedText)"
    }
}

/// A composer message shown in the thread before agentd has journaled it.
struct PickyComposerOptimisticMessage: Equatable, Identifiable {
    /// Where the send will land. A follow-up sent during a turn waits in the
    /// scheduled panel, so its placeholder goes there too; showing it in the
    /// thread first made it jump to the panel once agentd queued it.
    enum Placement: Equatable {
        case thread
        case scheduledFollowUp

        static func forSend(
            kind: PickyConversationComposerSubmitKind,
            status: PickySessionStatus,
            hasAnyMessage: Bool
        ) -> Self {
            guard kind == .followUp else { return .thread }
            switch status {
            case .running, .queued: return .scheduledFollowUp
            // A fresh Pickle waits with no messages and runs the first send at once.
            case .waiting_for_input: return hasAnyMessage ? .scheduledFollowUp : .thread
            case .completed, .blocked, .cancelled, .failed: return .thread
            }
        }
    }

    let id: UUID
    let text: String
    let createdAt: Date
    var placement: Placement = .thread
    var isAccepted = false
}

/// Which optimistic messages the thread still shows. One disappears as soon as
/// agentd renders the same text itself, either as a journaled user message or as
/// a queued input, so the dimmed bubble hands over without a duplicate.
enum PickyComposerOptimisticMessageVisibility {
    /// agentd stamps its message after the send left, on the same machine clock.
    static let clockTolerance: TimeInterval = 1

    static func visible(
        _ messages: [PickyComposerOptimisticMessage],
        committedUserMessages: [PickySubmittedUserMessage],
        queuedInputs: [PickyQueueItem]
    ) -> [PickyComposerOptimisticMessage] {
        messages.filter { optimistic in
            let text = PickyQueuedInputText.normalized(optimistic.text)
            let earliest = optimistic.createdAt.addingTimeInterval(-clockTolerance)
            let journaled = committedUserMessages.contains {
                $0.createdAt >= earliest && PickyQueuedInputText.normalized($0.text) == text
            }
            let queued = queuedInputs.contains {
                $0.enqueuedAt >= earliest && PickyQueuedInputText.normalized($0.userFacingText) == text
            }
            return !journaled && !queued
        }
    }
}

@MainActor
final class PickySessionComposerDraftController {
    enum RequestKind: String {
        case append
        case replace
        case restore
    }

    /// See `PickySessionDockLayoutController.deinit` for why every `@MainActor`
    /// class an XCTest suite releases inline opts out of the synthesized
    /// isolated deinit (swiftlang/swift#87316, #88036).
    nonisolated deinit {}

    private let draftStore: PickyComposerDraftStoring
    private let attachmentStore: PickyComposerAttachmentDraftStoring
    private let fileExists: (String) -> Bool
    private let makeRequestID: (RequestKind) -> String
    private let draftPersistDelay: Duration

    /// Typed drafts awaiting a coalesced store write. Reads consult this first,
    /// so deferring the write never changes what callers observe. The store is
    /// UserDefaults-backed and each write re-encodes every session's draft, so
    /// writing per keystroke is both wasteful and a re-render trigger for any
    /// view watching the defaults domain.
    private var pendingDrafts: [String: String] = [:]
    private var draftFlushTask: Task<Void, Never>?

    @Published private(set) var requestsBySessionID: [String: PickyComposerDraftRequest] = [:]
    /// Sessions whose composer send is waiting for the daemon's verdict. It lives
    /// here, not in the composer, because the composer is rebuilt whenever the
    /// user switches Pickles or reopens the HUD, and the lock must survive that.
    @Published private(set) var submissionsInFlight: Set<String> = []
    /// Sent messages the thread shows dimmed until agentd renders them.
    @Published private(set) var optimisticMessagesBySessionID: [String: [PickyComposerOptimisticMessage]] = [:]
    /// The message each Pickle's next send replies to (a bubble's Reply). Kept here so it survives the composer being
    /// rebuilt; in memory only, so a relaunch drops it.
    @Published private(set) var repliesBySessionID: [String: PickyReplyReference] = [:]
    /// The waiting message each Pickle's composer is editing. The persisted draft is the edit's until it ends, so what the
    /// edit set aside is kept here for the next composer of that Pickle, and in the store in case the process dies.
    @Published private(set) var scheduledEditsBySessionID: [String: PickyScheduledMessageEdit] = [:] {
        didSet { draftStore.scheduledEdits = scheduledEditsBySessionID }
    }
    private var sessionsSavedForQuit: Set<String> = []
    /// After the ack, how long a message agentd never rendered in the thread (a
    /// follow-up queued to the scheduled surface) stays before it is cleared.
    private let acceptedOptimisticLinger: Duration
    private let now: () -> Date

    init(
        draftStore: PickyComposerDraftStoring,
        attachmentStore: PickyComposerAttachmentDraftStoring,
        fileExists: @escaping (String) -> Bool = { FileManager.default.fileExists(atPath: $0) },
        makeRequestID: @escaping (RequestKind) -> String = { kind in "draft-\(kind.rawValue)-\(UUID().uuidString)" },
        draftPersistDelay: Duration = .milliseconds(500),
        acceptedOptimisticLinger: Duration = .seconds(5),
        now: @escaping () -> Date = Date.init
    ) {
        self.acceptedOptimisticLinger = acceptedOptimisticLinger
        self.now = now
        self.draftStore = draftStore
        self.attachmentStore = attachmentStore
        self.fileExists = fileExists
        self.makeRequestID = makeRequestID
        self.draftPersistDelay = draftPersistDelay
        // Left by a process that died during an edit.
        endScheduledEdits(draftStore.scheduledEdits)
    }

    func request(for sessionID: String) -> PickyComposerDraftRequest? {
        requestsBySessionID[sessionID]
    }

    func requestPublisher(for sessionID: String) -> AnyPublisher<PickyComposerDraftRequest?, Never> {
        $requestsBySessionID
            .map { $0[sessionID] }
            .removeDuplicates()
            .eraseToAnyPublisher()
    }

    func reply(for sessionID: String) -> PickyReplyReference? {
        repliesBySessionID[sessionID]
    }

    func replyPublisher(for sessionID: String) -> AnyPublisher<PickyReplyReference?, Never> {
        $repliesBySessionID.map { $0[sessionID] }.removeDuplicates().eraseToAnyPublisher()
    }

    func setReply(_ reply: PickyReplyReference?, sessionID: String) {
        repliesBySessionID[sessionID] = reply
    }

    func scheduledEditPublisher(for sessionID: String) -> AnyPublisher<PickyScheduledMessageEdit?, Never> {
        $scheduledEditsBySessionID.map { $0[sessionID] }.removeDuplicates().eraseToAnyPublisher()
    }

    func setScheduledEdit(_ edit: PickyScheduledMessageEdit?, sessionID: String) {
        scheduledEditsBySessionID[sessionID] = edit
    }

    /// Call before the process exits.
    func saveForQuit() {
        // Composers closing after this still show the edit, so what they report is no longer saved.
        sessionsSavedForQuit = Set(scheduledEditsBySessionID.keys)
        endScheduledEdits(scheduledEditsBySessionID)
        flushPendingDrafts()
    }

    /// Edits of waiting messages do not outlive the process. Saves for each what ending it would leave in the composer.
    private func endScheduledEdits(_ edits: [String: PickyScheduledMessageEdit]) {
        guard !edits.isEmpty else { return }
        for (sessionID, edit) in edits {
            let edited = PickyComposerContent(text: persistedDraft(for: sessionID), attachmentPaths: persistedAttachmentPaths(for: sessionID))
            store(edit.unsent(of: edited)?.ahead(of: edit.restored) ?? edit.restored, sessionID: sessionID)
        }
        scheduledEditsBySessionID = [:]
    }

    func replaceContent(_ content: PickyComposerContent?, notice: String, sessionID: String) {
        requestsBySessionID[sessionID] = PickyComposerDraftRequest(
            id: makeRequestID(.restore),
            text: content?.text,
            attachmentPaths: content?.attachmentPaths,
            notice: notice
        )
        if let content { store(content, sessionID: sessionID) }
    }

    func store(_ content: PickyComposerContent, sessionID: String) {
        writeDraftNow(content.text, sessionID: sessionID)
        attachmentStore.setAttachmentPaths(content.attachmentPaths, for: sessionID)
    }

    func consumeRequest(sessionID: String, requestID: String) {
        guard requestsBySessionID[sessionID]?.id == requestID else { return }
        requestsBySessionID[sessionID] = nil
    }

    func persistedDraft(for sessionID: String) -> String {
        pendingDrafts[sessionID] ?? draftStore.draft(for: sessionID) ?? ""
    }

    /// Coalesces keystroke-rate updates into one store write after typing
    /// pauses. Call `saveForQuit()` before the process exits.
    func updateDraft(_ draft: String, sessionID: String) {
        guard !sessionsSavedForQuit.contains(sessionID) else { return }
        pendingDrafts[sessionID] = draft
        draftFlushTask?.cancel()
        let delay = draftPersistDelay
        draftFlushTask = Task { [weak self] in
            try? await Task.sleep(for: delay)
            guard !Task.isCancelled else { return }
            self?.flushPendingDrafts()
        }
    }

    func flushPendingDrafts() {
        draftFlushTask?.cancel()
        draftFlushTask = nil
        let pending = pendingDrafts
        pendingDrafts = [:]
        for (sessionID, draft) in pending {
            draftStore.setDraft(draft, for: sessionID)
        }
    }

    /// Direct writes supersede a pending typed draft; dropping it prevents a
    /// later flush from resurrecting stale text over the explicit value.
    private func writeDraftNow(_ draft: String?, sessionID: String) {
        pendingDrafts[sessionID] = nil
        draftStore.setDraft(draft, for: sessionID)
    }

    func persistedAttachmentPaths(for sessionID: String) -> [String] {
        // A pasted `picky://` link is kept as an attachment too and has no file to check.
        attachmentStore.attachmentPaths(for: sessionID).filter { PickyComposerReference(link: $0) != nil || fileExists($0) }
    }

    func updateAttachmentPaths(_ paths: [String], sessionID: String) {
        guard !sessionsSavedForQuit.contains(sessionID) else { return }
        attachmentStore.setAttachmentPaths(paths, for: sessionID)
    }

    func clearDraft(sessionID: String) {
        requestsBySessionID[sessionID] = nil
        writeDraftNow(nil, sessionID: sessionID)
        attachmentStore.setAttachmentPaths([], for: sessionID)
    }

    @discardableResult
    func appendText(_ text: String, sessionID: String) -> Bool {
        let incoming = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !incoming.isEmpty else { return false }
        let existing = persistedDraft(for: sessionID)
        let merged: String
        if existing.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            merged = incoming
        } else {
            merged = existing + "\n\n" + incoming
        }
        requestsBySessionID[sessionID] = PickyComposerDraftRequest(id: makeRequestID(.append), text: merged)
        writeDraftNow(merged, sessionID: sessionID)
        return true
    }

    @discardableResult
    func replaceText(_ text: String, sessionID: String) -> Bool {
        let incoming = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !incoming.isEmpty else { return false }
        requestsBySessionID[sessionID] = PickyComposerDraftRequest(id: makeRequestID(.replace), text: incoming)
        writeDraftNow(incoming, sessionID: sessionID)
        return true
    }

    /// Takes text that `appendText` added back out of the draft, keeping whatever the user wrote before it.
    /// Does nothing when the draft no longer ends with that text (the user edited it since).
    @discardableResult
    func removeTrailingText(_ text: String, sessionID: String) -> Bool {
        let removing = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let existing = persistedDraft(for: sessionID)
        let trimmed = existing.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !removing.isEmpty, trimmed.hasSuffix(removing) else { return false }
        let remaining = String(trimmed.dropLast(removing.count)).trimmingCharacters(in: .whitespacesAndNewlines)
        requestsBySessionID[sessionID] = PickyComposerDraftRequest(id: makeRequestID(.replace), text: remaining)
        writeDraftNow(remaining.isEmpty ? nil : remaining, sessionID: sessionID)
        return true
    }

    /// Takes the session's slot for one send. Returns false while another send for
    /// the same session is still waiting, so repeated Returns cannot resend.
    func beginSubmission(sessionID: String) -> Bool {
        submissionsInFlight.insert(sessionID).inserted
    }

    func endSubmission(sessionID: String) {
        submissionsInFlight.remove(sessionID)
    }

    func isSubmissionInFlight(sessionID: String) -> Bool {
        submissionsInFlight.contains(sessionID)
    }

    @discardableResult
    func showOptimisticMessage(
        text: String,
        sessionID: String,
        placement: PickyComposerOptimisticMessage.Placement = .thread
    ) -> UUID {
        let message = PickyComposerOptimisticMessage(id: UUID(), text: text, createdAt: now(), placement: placement)
        optimisticMessagesBySessionID[sessionID, default: []].append(message)
        return message.id
    }

    /// The daemon took the message. Its own rendering normally hides the bubble
    /// right away; this only bounds a message it never puts in the thread.
    func acceptOptimisticMessage(id: UUID, sessionID: String) {
        guard let index = optimisticMessagesBySessionID[sessionID]?.firstIndex(where: { $0.id == id }) else { return }
        optimisticMessagesBySessionID[sessionID]?[index].isAccepted = true
        let linger = acceptedOptimisticLinger
        Task { [weak self] in
            try? await Task.sleep(for: linger)
            self?.dropOptimisticMessage(id: id, sessionID: sessionID)
        }
    }

    func dropOptimisticMessage(id: UUID, sessionID: String) {
        guard var messages = optimisticMessagesBySessionID[sessionID] else { return }
        messages.removeAll { $0.id == id }
        optimisticMessagesBySessionID[sessionID] = messages.isEmpty ? nil : messages
    }

    /// Hand off permanently once the daemon represents a send. Merely hiding
    /// it would resurrect the bubble when that queue item is edited or removed.
    func reconcileOptimisticMessages(
        sessionID: String,
        messages: [PickySessionMessage],
        queuedInputs: [PickyQueueItem]
    ) {
        guard let pending = optimisticMessagesBySessionID[sessionID], !pending.isEmpty else { return }
        let remaining = PickyComposerOptimisticMessageVisibility.visible(
            pending,
            committedUserMessages: PickyComposerMessageContext(messages: messages).submittedUserMessages,
            queuedInputs: queuedInputs
        )
        guard remaining != pending else { return }
        optimisticMessagesBySessionID[sessionID] = remaining.isEmpty ? nil : remaining
    }

    func optimisticMessages(for sessionID: String) -> [PickyComposerOptimisticMessage] {
        optimisticMessagesBySessionID[sessionID] ?? []
    }

    func optimisticMessagesPublisher(for sessionID: String) -> AnyPublisher<[PickyComposerOptimisticMessage], Never> {
        $optimisticMessagesBySessionID
            .map { $0[sessionID] ?? [] }
            .removeDuplicates()
            .eraseToAnyPublisher()
    }

    func submissionInFlightPublisher(for sessionID: String) -> AnyPublisher<Bool, Never> {
        $submissionsInFlight
            .map { $0.contains(sessionID) }
            .removeDuplicates()
            .eraseToAnyPublisher()
    }

    /// Puts a send that was cleared optimistically and then refused back into the
    /// session's draft, ahead of anything typed since. It goes through a draft
    /// request so whichever composer is mounted now (or the next one) shows it.
    func restoreFailedSubmission(draft: String, attachmentPaths: [String], notice: String?, recovery: PickyComposerRecovery? = nil, sessionID: String) {
        // The composer holds a waiting message being edited: the failed one joins the draft set aside for it, not the edit.
        if var edit = scheduledEditsBySessionID[sessionID] {
            edit.restored = PickyComposerContent(text: draft, attachmentPaths: attachmentPaths.filter(fileExists)).ahead(of: edit.restored)
            scheduledEditsBySessionID[sessionID] = edit
            requestsBySessionID[sessionID] = PickyComposerDraftRequest(
                id: makeRequestID(.restore), text: nil, notice: notice, recovery: recovery)
            return
        }
        let restoredDraft = PickyComposerFailedSubmissionRestorePolicy.draft(
            restoring: draft, into: persistedDraft(for: sessionID))
        let restoredPaths = PickyComposerFailedSubmissionRestorePolicy.attachmentPaths(
            restoring: attachmentPaths.filter(fileExists), into: persistedAttachmentPaths(for: sessionID))
        requestsBySessionID[sessionID] = PickyComposerDraftRequest(
            id: makeRequestID(.restore),
            text: restoredDraft,
            attachmentPaths: restoredPaths,
            notice: notice,
            recovery: recovery
        )
        writeDraftNow(restoredDraft, sessionID: sessionID)
        attachmentStore.setAttachmentPaths(restoredPaths, for: sessionID)
    }

    func primeRequest(sessionID: String, requestID: String, text: String) {
        requestsBySessionID[sessionID] = PickyComposerDraftRequest(id: requestID, text: text)
        writeDraftNow(text, sessionID: sessionID)
    }

    func prune(knownSessionIDs: Set<String>) {
        requestsBySessionID = requestsBySessionID.filter { knownSessionIDs.contains($0.key) }
        // Empty session snapshots can be transient during reconnects/daemon resets. Treat
        // them as non-authoritative for persisted composer data so unsent user drafts do
        // not disappear before the next real snapshot rehydrates the Pickle list.
        guard !knownSessionIDs.isEmpty else { return }
        pendingDrafts = pendingDrafts.filter { knownSessionIDs.contains($0.key) }
        scheduledEditsBySessionID = scheduledEditsBySessionID.filter { knownSessionIDs.contains($0.key) }
        draftStore.prune(knownSessionIDs: knownSessionIDs)
        attachmentStore.prune(knownSessionIDs: knownSessionIDs)
    }
}
