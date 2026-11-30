//
//  PickyConversationListRenderSnapshot.swift
//  Picky
//
//  Bubble counts of one conversation list render, read by tests and perf checks.
//

import Foundation

struct PickyConversationListRenderSnapshot: Equatable {
    var typingBubbleCount = 0
    /// Queued steers drawn as dimmed user bubbles at the end of the thread.
    var pendingSteerBubbleCount = 0
    /// Composer messages sent but not yet journaled, drawn the same way.
    var optimisticMessageBubbleCount = 0
    var questionBubbleCount = 0
    var errorBubbleCount = 0
    var activitySummaryCount = 0
    var notifyBubbleCount = 0
    var extensionCustomMessageBubbleCount = 0
    var compactingOverlayCount = 0
    var compactCompletionBubbleCount = 0
    var compactFailureBubbleCount = 0
    var commandReceiptBubbleCount = 0
    var subagentInvocationBubbleCount = 0
    var toolImageBubbleCount = 0
    var turnCardCount = 0
    var showsActivitySummary = false
}
