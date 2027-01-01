//
//  PickyMainFailureView.swift
//  Picky
//
//  A main-agent turn that failed, in the Hub conversation and Quick Input:
//  what happened, the sign-in or the way to continue, and the original text
//  for whoever asks for it.
//

import AppKit
import SwiftUI

/// What the newest failed turn offers. Older ones only say what happened.
enum PickyMainFailureAction: Equatable {
    case signIn(PickySignInTarget)
    case cancelSignIn(PickySignInTarget)
    /// Pi refused the prompt before it joined the conversation: connect an account, then send it again.
    case connectAccount
    case resend(PickyMainAgentMessage)
    /// The request is in the conversation and tools may have run for it, so only a short prompt follows.
    case continueTurn

    static func actions(
        for presentation: PickyMessagePresentation?,
        phase: PickySignInRecovery.Phase,
        lastRequest: PickyMainAgentMessage?
    ) -> [PickyMainFailureAction] {
        guard let presentation, presentation.failureSentence != nil else { return [] }
        if presentation.code == .providerAuthRequired {
            // A question about a meeting or an inbox item went out with that item; its words alone would lose the subject.
            guard let lastRequest, lastRequest.meeting == nil, lastRequest.inboxItem == nil else { return [.connectAccount] }
            return [.connectAccount, .resend(lastRequest)]
        }
        guard let target = presentation.signInTarget else { return [.continueTurn] }
        switch phase {
        case .waiting: return [.cancelSignIn(target)]
        case .signedIn: return [.continueTurn]
        case .idle, .failed, .otherAccount: return [.signIn(target), .continueTurn]
        }
    }

    var isCancel: Bool {
        if case .cancelSignIn = self { return true }
        return false
    }

    var titleKey: String {
        switch self {
        case .signIn: "hud.error.signInAgain"
        case .cancelSignIn: "hud.error.signIn.cancel"
        case .connectAccount: "hud.error.connectAccount"
        case .resend: "hud.error.retry"
        case .continueTurn: "hud.error.continue"
        }
    }
}

typealias PickyMainFailureSend = (_ text: String, _ replyTo: PickyReplyReference?) async -> Bool

struct PickyMainFailureView: View {
    let message: PickyMainAgentMessage
    /// The request this turn failed on. Nil for a turn the user did not start, such as a Pickle's report.
    var lastRequest: PickyMainAgentMessage? = nil
    var isLatest = false
    var usesHubStyle = true
    /// Sends to the main agent and answers whether it was taken.
    var send: PickyMainFailureSend = { _, _ in false }
    @ObservedObject var recovery: PickySignInRecovery = .shared
    @State var showsDetails = false
    /// Stays on after a send was taken: the row stops being the newest once the message arrives.
    @State private var isSending = false

    var body: some View {
        VStack(alignment: .leading, spacing: usesHubStyle ? PickyHubTheme.Spacing.related : 6) {
            Text(verbatim: message.displayText)
                .pickyFont(size: bodySize, weight: .regular)
                .foregroundColor(usesHubStyle ? PickyHubTheme.Colors.textPrimary : DS.Colors.textPrimary)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
            if let explanation = message.presentation?.failureExplanation {
                secondary(explanation)
            }
            if isLatest, let status = phase.statusText {
                secondary(status)
            }
            if !actions.isEmpty {
                HStack(spacing: PickyHubTheme.Spacing.related) {
                    ForEach(Array(actions.enumerated()), id: \.offset) { index, action in
                        PickyHubButton(title: action.titleKey, role: index == 0 && !action.isCancel ? .primary : .secondary, isEnabled: !isSending) { perform(action) }
                    }
                }
            }
            if !message.text.isEmpty {
                PickyErrorDetailsView(details: message.text, isExpanded: $showsDetails) { details in
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(details, forType: .string)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var actions: [PickyMainFailureAction] {
        isLatest ? PickyMainFailureAction.actions(for: message.presentation, phase: phase, lastRequest: lastRequest) : []
    }

    private var phase: PickySignInRecovery.Phase {
        message.presentation?.signInTarget.map { recovery.phase(for: $0, failedAt: message.createdAt) } ?? .idle
    }

    private var bodySize: CGFloat { usesHubStyle ? PickyHubTheme.Typography.body : 11.5 }

    private func secondary(_ text: String) -> some View {
        Text(verbatim: text)
            .pickyFont(size: usesHubStyle ? PickyHubTheme.Typography.bodySmall : 11, weight: .regular)
            .foregroundColor(usesHubStyle ? PickyHubTheme.Colors.textSecondary : DS.Colors.textSecondary)
            .fixedSize(horizontal: false, vertical: true)
            .textSelection(.enabled)
    }

    private func perform(_ action: PickyMainFailureAction) {
        switch action {
        case .signIn(let target): recovery.signIn(target)
        case .cancelSignIn(let target): recovery.cancel(target)
        case .connectAccount: PickyDeepLinkDispatcher.shared.handle(PickyDeepLink.connectedAccountsURL)
        case .resend(let request): deliver(request.text, replyTo: request.replyTo)
        case .continueTurn: deliver(L10n.t("hud.error.retry.continuePrompt"), replyTo: nil)
        }
    }

    private func deliver(_ text: String, replyTo: PickyReplyReference?) {
        guard !isSending else { return }
        isSending = true
        Task { @MainActor in
            if await !send(text, replyTo) { isSending = false }
        }
    }
}

extension Array where Element == PickyMainAgentMessage {
    /// The request the newest message failed on. A turn that began from a Pickle's or Task's report has none, and an
    /// older request was already answered: sending that again could repeat its work.
    var failedRequest: PickyMainAgentMessage? {
        dropLast().last.flatMap { $0.role == .user ? $0 : nil }
    }
}

/// Sends from a failed turn's buttons: one at a time, and nothing of a composer's draft goes along.
@MainActor
enum PickyMainTurnRecovery {
    static func sender(for companion: CompanionManager) -> PickyMainFailureSend {
        { [weak companion] text, replyTo in
            guard let companion, !companion.isSendingDirectMessage else { return false }
            return await companion.sendDirectMessage(text, replyTo: replyTo)
        }
    }
}
