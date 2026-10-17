import Foundation

/// Adapts the desktop input lifecycle and journaled quick reply to the setup
/// milestones. Companion keeps its routing engine independent of setup state.
@MainActor
final class PickyOnboardingRequestTracker {
    private let store: PickyOnboardingStore
    private var inputID: UUID?
    private var contextID: String?

    init(store: PickyOnboardingStore) { self.store = store }

    func beginRequest(inputID: UUID) {
        guard store.isPracticing else { return }
        self.inputID = inputID
        contextID = nil
        store.beginRequest(inputID: inputID)
    }

    func capturedRequest(inputID: UUID, contextID: String) {
        guard self.inputID == inputID else { return }
        self.contextID = contextID
        store.capturedRequest(inputID: inputID, contextID: contextID)
    }

    func requestAccepted(inputID: UUID) { store.requestAccepted(inputID: inputID) }
    func requestFailed(inputID: UUID, message: String) { store.requestFailed(inputID: inputID, message: message) }
    func restoreReply(from messages: [PickyMainAgentMessage]) { store.restoreReply(from: messages) }

    func cancelRequest(message: String) {
        if let inputID { store.requestFailed(inputID: inputID, message: message) }
        inputID = nil
        contextID = nil
    }

    /// The main turn for `contextID` ended. If the practice request has no
    /// persisted reply by now, say so instead of waiting forever. The request
    /// stays tracked, so a real matching reply that still arrives finishes it.
    func mainTurnSettled(contextID: String, isFinal: Bool = true) {
        guard isFinal, contextID == self.contextID, let inputID else { return }
        store.requestFailed(inputID: inputID, message: L10n.t("onboarding.request.noReply"))
    }

    func receivedReply(_ reply: PickyQuickReplyEvent, messages: [PickyMainAgentMessage]) {
        guard reply.isFinal != false, reply.contextId == contextID, let inputID else { return }
        let isFailure = reply.isError == true || reply.replyKind == .error
            || reply.presentation?.code == .providerAuthRequired
            || reply.presentation?.code == .agentFailedWithoutDetail
            || reply.presentation?.code == .sessionCancelledByUser
            || reply.presentation?.code == .sessionInterruptedByRestart
        if isFailure {
            store.requestFailed(inputID: inputID, message: reply.displayText)
        } else if reply.replyKind == nil || reply.replyKind == .main || reply.replyKind == .taskCompletion,
                  let message = messages.last(where: { $0.role == .assistant && $0.text == reply.text }) {
            // agentd broadcasts the persisted message before quickReply. Keep
            // that timestamp rather than generating an unstable message ID.
            store.receivedReply(contextID: reply.contextId, text: message.displayText, createdAt: message.createdAt)
        }
    }
}
