//
//  PickyOnboardingStore.swift
//  Picky
//
//  State owner for first-run setup. It decides which step the user is on from
//  live readiness plus a few persisted milestones, and it recognises the one
//  real reply that finishes the practice request. It starts no capture, login,
//  permission request, or send. The app adapter owns those effects and reports
//  their outcome through the methods below.
//

import Combine
import Foundation

@MainActor
final class PickyOnboardingStore: ObservableObject {
    enum Stage: Equatable {
        case account
        case permissions
        case ready
        case practice
        case reply
        case completed
    }

    /// Where the practice request stands, for the practice screen.
    enum RequestState: Equatable {
        case idle
        /// Quick Input is open or capturing the screen. Nothing has been sent yet.
        case preparing
        /// The request is captured and being handed to the daemon.
        case sending
        /// The daemon accepted the request and the reply has not arrived.
        case waitingForReply
        case failed(String)
    }

    @Published private(set) var progress: PickyOnboardingProgress
    @Published private(set) var readiness = PickyOnboardingReadiness()
    @Published private(set) var requestState: RequestState = .idle
    /// True while setup owns the Hub: until the user finishes or skips it, while
    /// a finished user repairs a lost account or permission, or while the last
    /// milestone write failed and the user has not acknowledged that.
    @Published private(set) var isPresented: Bool
    /// True when a user who already finished setup is blocked on a missing
    /// account or permission. Their milestones and settings are untouched. The
    /// flag clears itself as soon as the Mac is ready again, or when they choose
    /// to continue later.
    @Published private(set) var isRepairing = false
    /// Set when the sample page could not be opened. Cleared by the next
    /// successful open, so a silent failure never looks like a working step.
    @Published private(set) var sampleOpenFailure: String?
    @Published private(set) var hasCompletedFirstRequest: Bool
    @Published private(set) var firstReplyDate: Date?
    /// The first reply's text. Held in memory only: it is restored from the
    /// existing conversation by date and never copied into settings.
    @Published private(set) var firstReplyText: String?
    /// Set when the latest milestone write failed. Setup keeps working, but the
    /// screens stop promising that progress is saved.
    @Published private(set) var persistenceFailure: String?
    /// True after the user asked for Screen Recording from this screen. macOS
    /// applies that grant only after the app reopens, so this is what makes a
    /// restart worth suggesting. It is a hint, never proof of a grant.
    @Published private(set) var screenRecordingRequested = false
    /// True once the user chose to continue from the permissions screen.
    @Published private(set) var permissionsConfirmed = false

    /// Called only when an entry point is blocked on setup. State updates never
    /// call it, so setup cannot steal focus on its own.
    var onRequestPresentation: (() -> Void)?

    private struct TrackedRequest {
        enum Phase { case preparing, sending, accepted, failed(String) }
        var phase: Phase = .preparing
        var contextID: String?
    }

    private let persistence: PickySettingsPersistenceCoordinator
    private var requests: [UUID: TrackedRequest] = [:]
    /// Tracked input IDs in the order they began. The last one drives `requestState`.
    private var requestOrder: [UUID] = []
    private var inputIDsByContext: [String: UUID] = [:]
    /// Set once this process saw a usable setup, so a brief re-check of the
    /// model list does not bounce a user out of practice.
    private var hasReachedReady = false
    private var sawMissingPermission = false
    /// The user chose to continue although the final milestone write failed.
    private var acknowledgedSaveFailure = false

    init(settingsStore: PickySettingsStore, persistence: PickySettingsPersistenceCoordinator? = nil) {
        self.persistence = persistence ?? .shared(for: settingsStore)
        let loaded = settingsStore.load().onboardingProgress
        self.progress = loaded
        self.isPresented = !loaded.isCompleted
        self.hasCompletedFirstRequest = loaded.firstReplyDate != nil
        self.firstReplyDate = loaded.firstReplyDate
        self.permissionsConfirmed = loaded.practiceStarted || loaded.isCompleted || loaded.firstReplyDate != nil
    }

    // MARK: - Derived state

    /// True while the practice request is waiting for the user's explicit input.
    var isPracticing: Bool {
        !progress.isCompleted && progress.practiceStarted && progress.firstReplyDate == nil
    }

    var stage: Stage {
        if progress.isCompleted {
            // A finished user only sees the part that is actually missing.
            guard isRepairing else { return .completed }
            if !readiness.accountReady { return .account }
            if !readiness.permissionsReady { return .permissions }
            return .completed
        }
        if progress.firstReplyDate != nil { return .reply }
        if !isAccountSatisfied { return .account }
        if !readiness.permissionsReady || (sawMissingPermission && !permissionsConfirmed) { return .permissions }
        return progress.practiceStarted ? .practice : .ready
    }

    private var isAccountSatisfied: Bool {
        switch readiness.modelState {
        case .ready: true
        case .checking: hasReachedReady
        case .missing, .failed: false
        }
    }

    // MARK: - Readiness

    func updateReadiness(_ newValue: PickyOnboardingReadiness) {
        if newValue != readiness { readiness = newValue }
        if !newValue.permissionsReady { sawMissingPermission = true }
        if newValue.canStartRequests {
            hasReachedReady = true
            if isRepairing {
                isRepairing = false
                updatePresentation()
            }
        }
    }

    func confirmPermissions() {
        guard readiness.permissionsReady, !permissionsConfirmed else { return }
        permissionsConfirmed = true
    }

    func noteScreenRecordingRequested() {
        if !screenRecordingRequested { screenRecordingRequested = true }
    }

    // MARK: - Presentation

    /// An entry point stopped because setup is unfinished. Asks the app to show setup.
    func requestPresentation() {
        if progress.isCompleted, !isRepairing, !readiness.canStartRequests {
            isRepairing = true
            updatePresentation()
        }
        guard isPresented else { return }
        onRequestPresentation?()
    }

    /// The user chose to continue later from the repair screen. The next blocked
    /// entry point opens it again.
    func endRepair() {
        guard isRepairing else { return }
        isRepairing = false
        updatePresentation()
    }

    /// The user accepted that the last write failed. Setup closes for this
    /// launch; the failure stays recorded and the milestone is retried on demand.
    func acknowledgePersistenceFailure() {
        acknowledgedSaveFailure = true
        updatePresentation()
    }

    /// Writes the current milestones again, for example after the disk had no
    /// space. Only the onboarding field is replaced, so other settings survive.
    func retryPersistence() {
        write(progress)
    }

    /// Ends setup without a practice request, or without leaving the reply
    /// screen. Ignored until the Mac is ready, so skipping cannot bypass the gate.
    func finishWithoutPractice() {
        switch stage {
        case .ready, .practice, .reply:
            var next = progress
            next.completion = next.firstReplyDate != nil ? .firstReply : .skipped
            resetRequests()
            commit(next)
        case .account, .permissions, .completed:
            break
        }
    }

    /// The user opened the first reply in the conversation.
    func returnToConversation() {
        guard stage == .reply else { return }
        var next = progress
        next.completion = .firstReply
        commit(next)
    }

    // MARK: - Practice

    /// The sample page opened. Only that explicit step arms the practice, so the
    /// app adapter calls this after the page actually opened.
    func beginPractice() {
        guard stage == .ready else { return }
        var next = progress
        next.practiceStarted = true
        commit(next)
    }

    func noteSampleOpened() {
        if sampleOpenFailure != nil { sampleOpenFailure = nil }
    }

    func noteSampleOpenFailed(_ message: String) {
        sampleOpenFailure = message
    }

    /// Retry starts from the instructions again. Failed attempts are forgotten,
    /// so a late reply to one of them cannot finish the practice, while a request
    /// that is still in flight keeps its place.
    func dismissFailedRequests() {
        for (inputID, request) in requests {
            guard case .failed = request.phase else { continue }
            requests[inputID] = nil
            if let contextID = request.contextID { inputIDsByContext[contextID] = nil }
            requestOrder.removeAll { $0 == inputID }
        }
        refreshRequestState()
    }

    /// Quick Input started a request. Ignored unless the practice is armed, so
    /// ordinary text submissions are never mistaken for the practice request.
    /// Reusing an input ID (a retry) resets that request to preparing.
    func beginRequest(inputID: UUID) {
        guard isPracticing else { return }
        var request = requests[inputID] ?? TrackedRequest()
        request.phase = .preparing
        requests[inputID] = request
        requestOrder.removeAll { $0 == inputID }
        requestOrder.append(inputID)
        refreshRequestState()
    }

    /// The request's context now has an ID, set before the actual send. A reply
    /// can only match after this point.
    func capturedRequest(inputID: UUID, contextID: String) {
        guard var request = requests[inputID] else { return }
        if let previous = request.contextID, previous != contextID {
            inputIDsByContext[previous] = nil
        }
        request.contextID = contextID
        inputIDsByContext[contextID] = inputID
        switch request.phase {
        case .preparing, .failed: request.phase = .sending
        case .sending, .accepted: break
        }
        requests[inputID] = request
        refreshRequestState()
    }

    /// The daemon accepted the request. A reply can beat this call; then the
    /// request is already resolved and this is a no-op.
    func requestAccepted(inputID: UUID) {
        guard var request = requests[inputID] else { return }
        request.phase = .accepted
        requests[inputID] = request
        refreshRequestState()
    }

    func requestFailed(inputID: UUID, message: String) {
        guard var request = requests[inputID] else { return }
        request.phase = .failed(message)
        requests[inputID] = request
        refreshRequestState()
    }

    /// The user dismissed Quick Input or cancelled. A later reply for this
    /// request must not finish the practice.
    func cancelPracticeRequest(inputID: UUID) {
        guard let request = requests.removeValue(forKey: inputID) else { return }
        if let contextID = request.contextID { inputIDsByContext[contextID] = nil }
        requestOrder.removeAll { $0 == inputID }
        refreshRequestState()
    }

    /// A reply arrived for `contextID`. Only a reply for a tracked practice
    /// request with real text finishes the practice. Anything else is ignored.
    func receivedReply(contextID: String, text: String, createdAt: Date) {
        guard isPracticing,
              let inputID = inputIDsByContext[contextID],
              requests[inputID] != nil,
              !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        resetRequests()
        var next = progress
        next.firstReplyDate = createdAt
        firstReplyText = text
        commit(next)
    }

    /// Finds the saved first reply in the conversation after a relaunch.
    func restoreReply(from messages: [PickyMainAgentMessage]) {
        guard let date = progress.firstReplyDate, firstReplyText == nil else { return }
        let match = messages.last { message in
            message.role == .assistant && abs(message.createdAt.timeIntervalSince(date)) < 0.001
        }
        if let match { firstReplyText = match.displayText }
    }

    /// Resolves once every milestone queued so far has been written or has failed.
    func flushPersistence() async {
        await persistence.flush()
    }

    // MARK: - Private

    private func resetRequests() {
        requests.removeAll()
        requestOrder.removeAll()
        inputIDsByContext.removeAll()
        refreshRequestState()
    }

    private func refreshRequestState() {
        let next: RequestState
        if let last = requestOrder.last, let request = requests[last] {
            switch request.phase {
            case .preparing: next = .preparing
            case .sending: next = .sending
            case .accepted: next = .waitingForReply
            case .failed(let message): next = .failed(message)
            }
        } else {
            next = .idle
        }
        if next != requestState { requestState = next }
    }

    /// Updates in-memory state first so the screen moves immediately, then
    /// writes the whole progress through the shared settings writer. Writes are
    /// FIFO, so the last snapshot wins and a later success clears an earlier failure.
    private func commit(_ next: PickyOnboardingProgress) {
        guard next != progress else { return }
        progress = next
        hasCompletedFirstRequest = next.firstReplyDate != nil
        firstReplyDate = next.firstReplyDate
        updatePresentation()
        write(next)
    }

    private func write(_ snapshot: PickyOnboardingProgress) {
        persistence.enqueue(
            mutation: { settings in settings.onboardingProgress = snapshot },
            completion: { [weak self] result in
                guard let self else { return }
                switch result {
                case .success:
                    persistenceFailure = nil
                case .failure(let error):
                    acknowledgedSaveFailure = false
                    persistenceFailure = error.localizedDescription
                }
                updatePresentation()
            }
        )
    }

    /// A failed final write keeps setup open, so finishing can never hide that
    /// progress was not saved.
    private func updatePresentation() {
        let showsSaveFailure = progress.isCompleted && persistenceFailure != nil && !acknowledgedSaveFailure
        let next = !progress.isCompleted || isRepairing || showsSaveFailure
        if next != isPresented { isPresented = next }
    }
}
