//
//  PickyConversationBubbleKind.swift
//  Picky
//
//  Message-to-bubble classification shared by the conversation list's render
//  path and its render snapshot.
//

import Foundation

/// Single source of truth for the message → bubble mapping. The render path
/// (`PickyConversationListView.messageView`) switches on this to pick the
/// bubble view, and `renderSnapshot` aggregates the same classification, so
/// tests exercise exactly the conditions the UI renders with.
enum PickyConversationBubbleKind: Equatable {
    case userText
    case commandReceipt
    case subagentInvocation
    case agentText
    case typing
    case question
    /// `agentQuestion` without a decoded request falls back to a plain agent bubble.
    case questionFallback
    case error
    case activitySummary
    /// Empty tool activity or background execution already represented by the footer.
    case hiddenActivity
    case compactCompletion
    case compactFailure
    case notify
    /// Pi `role="custom"` extension output, rendered as a `customType`-labeled
    /// bubble whose detail collapses behind a disclosure.
    case extensionCustomMessage(PickyExtensionCustomMessagePresentation)
    /// Image a tool read for the model, shown as an inline thumbnail.
    case toolImage
    /// Plain `system` message rendered through the agent bubble surface.
    case systemText

    init(message: PickySessionMessage) {
        guard PickyConversationBackgroundWorkVisibility.isVisible(message) else {
            self = .hiddenActivity
            return
        }
        switch message.kind {
        case .userText:
            self = .userText
        case .commandReceipt:
            self = .commandReceipt
        case .subagentInvocation:
            self = message.subagentInvocation == nil ? .hiddenActivity : .subagentInvocation
        case .agentText:
            self = .agentText
        case .agentThinking:
            self = .typing
        case .agentQuestion:
            self = message.question != nil ? .question : .questionFallback
        case .agentError:
            self = .error
        case .agentActivity:
            self = message.activitySnapshot?.visibleToolCallItems.isEmpty == false ? .activitySummary : .hiddenActivity
        case .system:
            if message.toolImage != nil {
                self = .toolImage
            } else if message.isCompactCompletionMessage {
                self = .compactCompletion
            } else if message.isCompactFailureMessage {
                self = .compactFailure
            } else if message.notifyType != nil {
                self = .notify
            } else if let presentation = PickyExtensionCustomMessagePresentation.make(message: message) {
                self = .extensionCustomMessage(presentation)
            } else {
                self = .systemText
            }
        }
    }
}

enum PickyAgentResponseVisibilityPolicy {
    static func rendersFullResponse(
        message: PickySessionMessage,
        isLatestTurn: Bool,
        isLatestAgentResponse: Bool
    ) -> Bool {
        message.kind == .agentText && (isLatestTurn || isLatestAgentResponse)
    }
}
