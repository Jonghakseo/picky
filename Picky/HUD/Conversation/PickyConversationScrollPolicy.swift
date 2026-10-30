//
//  PickyConversationScrollPolicy.swift
//  Picky
//
//  When the conversation list follows new content, where it stops, and the
//  geometry it reads to decide. `PickyConversationListView` owns the state and
//  the scroll effects; this file holds the pure decisions and the preference
//  keys that carry viewport and row geometry back to it.
//

import SwiftUI

struct PickyConversationScrollViewportPreferenceKey: PreferenceKey {
    static let defaultValue: CGFloat = 0

    /// Only the ScrollView's background reports a height. Sibling and overlay
    /// subtrees contribute the default 0, and plain `value = nextValue()` let
    /// that 0 overwrite the real height, which switched off every pin check.
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) {
        value = max(value, nextValue())
    }
}

/// Content edges and the reading anchor's top, in viewport coordinates. Each
/// reporter fills only its own fields; `reduce` merges them so one callback
/// always carries a consistent reading of all three.
struct PickyConversationContentEdges: Equatable {
    var topY: CGFloat?
    var bottomY: CGFloat?
    var readingAnchorTopY: CGFloat?
    var firstUnreadTopY: CGFloat?
    var lastMessageID: String?
}

struct PickyConversationContentEdgesPreferenceKey: PreferenceKey {
    static let defaultValue = PickyConversationContentEdges()

    static func reduce(value: inout PickyConversationContentEdges, nextValue: () -> PickyConversationContentEdges) {
        let next = nextValue()
        value.topY = next.topY ?? value.topY
        value.bottomY = next.bottomY ?? value.bottomY
        value.readingAnchorTopY = next.readingAnchorTopY ?? value.readingAnchorTopY
        value.firstUnreadTopY = next.firstUnreadTopY ?? value.firstUnreadTopY
        value.lastMessageID = next.lastMessageID ?? value.lastMessageID
    }
}

enum PickyConversationScrollPolicy {
    static let liveUpdateAnimation = Animation.easeOut(duration: 0.18)

    static let questionCollapseRepinDelayNanoseconds: UInt64 = 220_000_000
    /// Treat the bottom as pinned while its sentinel remains within this
    /// distance of the viewport's lower edge. This absorbs sub-pixel layout
    /// movement without stealing the reader's position.
    static let bottomPinThreshold: CGFloat = 28

    static func shouldAnimateScroll(hasAppeared: Bool) -> Bool {
        hasAppeared
    }

    /// A missing prior trigger represents a session switch, which always starts
    /// at the active end of that session's conversation.
    static func shouldAutoScroll(
        from oldValue: PickyConversationBottomScrollTrigger?,
        to newValue: PickyConversationBottomScrollTrigger,
        isPinnedToBottom: Bool
    ) -> Bool {
        guard let oldValue else { return true }
        return isPinnedToBottom
            || isLocalSubmission(from: oldValue, to: newValue)
            || shouldRepinAfterQuestionCollapse(from: oldValue, to: newValue)
    }

    static func shouldMarkContentUnread(
        from oldValue: PickyConversationBottomScrollTrigger,
        to newValue: PickyConversationBottomScrollTrigger,
        isPinnedToBottom: Bool
    ) -> Bool {
        !isPinnedToBottom
            && !shouldAutoScroll(from: oldValue, to: newValue, isPinnedToBottom: false)
            && hasNewContent(from: oldValue, to: newValue)
    }

    enum LatestAction: Equatable {
        case hidden
        case latest
        /// The Pickle is still working below the reader's position.
        case runningBelow
    }

    /// A reader holding at a new reply's first line is reading the newest
    /// message, so only content newer than it earns the action. A reader who
    /// scrolled away also hears that work continues below.
    static func latestAction(
        isPinnedToBottom: Bool,
        isHoldingAtReadingAnchor: Bool,
        hasUnreadContent: Bool,
        isRunning: Bool
    ) -> LatestAction {
        if isPinnedToBottom { return .hidden }
        if isRunning, hasUnreadContent || !isHoldingAtReadingAnchor { return .runningBelow }
        return hasUnreadContent ? .latest : .hidden
    }

    static func isBottomAnchorPinned(maxY: CGFloat, viewportHeight: CGFloat) -> Bool {
        maxY <= viewportHeight + bottomPinThreshold
    }

    enum PinGeometryOutcome: Equatable {
        case pinned
        /// Still pinned in intent; the content grew, so scroll to the new end.
        case followGrowth
        /// The new message's first line reached the viewport top; following
        /// stops there instead of pushing it out of view.
        case reachedReadingAnchor
        case unpinned
        case unchanged
    }

    /// How far the anchor's top may sit from the viewport top and still count
    /// as landed. `scrollTo(_, anchor: .top)` lands exactly; this absorbs rounding.
    static let readingAnchorTopTolerance: CGFloat = 2

    /// First arriving message worth reading from its top. Thinking rows and
    /// empty activity draw nothing, so they cannot be a scroll target. Request
    /// bubbles are excluded: the user wrote them, and pulling the view up to
    /// the start of a long pasted request would move away from the reply.
    static func firstReadableMessageID(
        in messages: [PickySessionMessage],
        after previousLatestID: String?
    ) -> String? {
        guard let previousLatestID,
              let index = messages.lastIndex(where: { $0.id == previousLatestID })
        else { return nil }
        return messages[messages.index(after: index)...].first { message in
            switch PickyConversationBubbleKind(message: message) {
            case .typing, .hiddenActivity, .userText, .commandReceipt:
                return false
            default:
                return true
            }
        }?.id
    }

    /// Bounds how long a reopened card may stay transparent while it scrolls to
    /// the first unread message.
    static let openingRevealFallbackNanoseconds: UInt64 = 500_000_000

    /// Without a stored position (first open, or the message is gone after a
    /// rewind) the card opens at the end, as it always has.
    static func openingReadingAnchorID(
        in messages: [PickySessionMessage],
        lastReadMessageID: String?
    ) -> String? {
        firstReadableMessageID(in: messages, after: lastReadMessageID)
    }

    /// Last message that outlives its turn. Thinking rows are appended while
    /// the agent works and removed when the turn commits, in the same
    /// transaction that adds the reply. A position measured from one cannot be
    /// found afterwards, which sent the list to the end and marked the reply
    /// read before anyone saw its first line.
    static func lastDurableMessageID(in messages: [PickySessionMessage]) -> String? {
        messages.last { $0.kind != .agentThinking }?.id
    }

    /// "Jump to latest" resumes at the first unread message, unless the reader
    /// already scrolled past its start; then only the end is left to show.
    static func jumpToLatestAnchorID(firstUnreadID: String?, firstUnreadTopY: CGFloat?) -> String? {
        guard let firstUnreadID else { return nil }
        if let firstUnreadTopY, firstUnreadTopY < -readingAnchorTopTolerance { return nil }
        return firstUnreadID
    }

    /// Own submissions and a closed question return to the very end; only
    /// arriving content is read from its first line.
    static func returnsToConversationEnd(
        from oldValue: PickyConversationBottomScrollTrigger,
        to newValue: PickyConversationBottomScrollTrigger
    ) -> Bool {
        isLocalSubmission(from: oldValue, to: newValue)
            || shouldRepinAfterQuestionCollapse(from: oldValue, to: newValue)
    }

    /// While the end is in view, the anchor still matters only if its first
    /// line is in view too. A reader who scrolled below its start is done with
    /// it. A new anchor is unmeasured until its row lays out, so nil keeps it.
    static func keepsReadingAnchorWhilePinned(anchorTopY: CGFloat?) -> Bool {
        guard let anchorTopY else { return true }
        return anchorTopY >= -readingAnchorTopTolerance
    }

    /// The bottom leaving the viewport means the reader scrolled away only if
    /// the content top moved too. If the top stayed where it was when the list
    /// was last pinned, the content (or viewport) changed size underneath a
    /// pinned reader, and the pin has to follow it.
    static func pinGeometryOutcome(
        isAnchorPinned: Bool,
        wasPinned: Bool,
        isAwaitingProgrammaticPin: Bool,
        contentTopShift: CGFloat?,
        hasReadingAnchor: Bool = false,
        readingAnchorTopY: CGFloat? = nil,
        isHoldingAtReadingAnchor: Bool = false
    ) -> PinGeometryOutcome {
        if isAnchorPinned {
            // On the way to an anchor, an end that was already in view is not
            // the destination unless the anchor's first line is in view too.
            // A reopened card starts at the end, above an unread long reply.
            if isAwaitingProgrammaticPin, hasReadingAnchor,
               !(readingAnchorTopY.map { $0 >= -readingAnchorTopTolerance } ?? false) {
                return .unchanged
            }
            return .pinned
        }
        let anchorAtTop = readingAnchorTopY.map { abs($0) <= readingAnchorTopTolerance } ?? false
        if wasPinned, anchorAtTop { return .reachedReadingAnchor }
        if isAwaitingProgrammaticPin { return .unchanged }
        if wasPinned, let contentTopShift, abs(contentTopShift) < contentTopStillTolerance {
            return .followGrowth
        }
        // Growth below a held anchor leaves its top in place; only the reader
        // scrolling moves it.
        if isHoldingAtReadingAnchor, anchorAtTop { return .unchanged }
        return .unpinned
    }

    /// Sub-point drift from rounding is not a scroll.
    static let contentTopStillTolerance: CGFloat = 0.5

    static func shouldReportInitialBottomPinReady(
        completedProgrammaticBottomPin: Bool,
        hasReported: Bool
    ) -> Bool {
        completedProgrammaticBottomPin && !hasReported
    }

    static func shouldRepinAfterQuestionCollapse(
        from oldValue: PickyConversationBottomScrollTrigger,
        to newValue: PickyConversationBottomScrollTrigger
    ) -> Bool {
        oldValue.pendingExtensionUiRequestID != nil && newValue.pendingExtensionUiRequestID == nil
    }

    private static func isLocalSubmission(
        from oldValue: PickyConversationBottomScrollTrigger,
        to newValue: PickyConversationBottomScrollTrigger
    ) -> Bool {
        oldValue.lastRequestAt != newValue.lastRequestAt
            || newValue.optimisticMessageIDs.contains { !oldValue.optimisticMessageIDs.contains($0) }
    }

    private static func hasNewContent(
        from oldValue: PickyConversationBottomScrollTrigger,
        to newValue: PickyConversationBottomScrollTrigger
    ) -> Bool {
        oldValue.latestMessageID != newValue.latestMessageID
            || oldValue.queuedSteers != newValue.queuedSteers
            || oldValue.queuedFollowUps != newValue.queuedFollowUps
            || (oldValue.pendingExtensionUiRequestID == nil && newValue.pendingExtensionUiRequestID != nil)
    }
}

struct PickyConversationBottomScrollTrigger: Equatable {
    let latestMessageID: String?
    /// `PickyConversationScrollPolicy.lastDurableMessageID`: where reading
    /// resumes is measured from this, never from a thinking row.
    var latestDurableMessageID: String? = nil
    let queuedSteers: [PickyQueueItem]
    let queuedFollowUps: [PickyQueueItem]
    let steeringMode: PickyQueueMode
    let followUpMode: PickyQueueMode
    let lastRequestAt: Date?
    let pendingExtensionUiRequestID: String?
    var hasProgressOverlay = false
    var optimisticMessageIDs: [UUID] = []
}
