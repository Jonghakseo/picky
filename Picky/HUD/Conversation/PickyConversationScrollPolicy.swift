//
//  PickyConversationScrollPolicy.swift
//  Picky
//
//  When the conversation list follows new content, where it stops, and the
//  geometry and scroll phases it reads to decide. `PickyConversationListView`
//  owns the state and the scroll effects; this file holds the pure decisions,
//  the preference keys that carry viewport and row geometry back to it, and
//  the observer that reports the reader's scrolling.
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
    var unreadAnchorTopY: CGFloat?
    var lastMessageID: String?
}

struct PickyConversationContentEdgesPreferenceKey: PreferenceKey {
    static let defaultValue = PickyConversationContentEdges()

    static func reduce(value: inout PickyConversationContentEdges, nextValue: () -> PickyConversationContentEdges) {
        let next = nextValue()
        value.topY = next.topY ?? value.topY
        value.bottomY = next.bottomY ?? value.bottomY
        value.readingAnchorTopY = next.readingAnchorTopY ?? value.readingAnchorTopY
        value.unreadAnchorTopY = next.unreadAnchorTopY ?? value.unreadAnchorTopY
        value.lastMessageID = next.lastMessageID ?? value.lastMessageID
    }
}

/// Reports whether the reader is scrolling the list. Programmatic scrolls
/// (`.animating`) are not the reader's. Scroll phases need macOS 15; earlier
/// systems never report scrolling, so arriving messages always move the list.
struct PickyConversationUserScrollObserver: ViewModifier {
    let onChange: (Bool) -> Void

    func body(content: Content) -> some View {
        if #available(macOS 15.0, *) {
            content.onScrollPhaseChange { _, phase in
                switch phase {
                case .tracking, .interacting, .decelerating:
                    onChange(true)
                case .idle, .animating:
                    onChange(false)
                @unknown default:
                    onChange(false)
                }
            }
        } else {
            content
        }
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

    /// Room left above a reading anchor when the list stops on it. The end of
    /// the previous message stays in view, so the reader sees where the new
    /// message starts instead of landing on a line with no context.
    static let readingAnchorLeadInset: CGFloat = 60

    /// Newest arriving message worth reading from its top. A Pickle turn sends
    /// short progress notes before its final reply, and stopping on the first
    /// of them left the reply far below. Thinking rows and empty activity draw
    /// nothing, so they cannot be a scroll target. Request bubbles are
    /// excluded: the user wrote them, and pulling the view up to the start of a
    /// long pasted request would move away from the reply. A tool activity
    /// summary closes a turn after its reply, so it is the target only when
    /// nothing else arrived.
    static func lastReadableMessageID(
        in messages: [PickySessionMessage],
        after previousLatestID: String?
    ) -> String? {
        guard let previousLatestID,
              let index = messages.lastIndex(where: { $0.id == previousLatestID })
        else { return nil }
        var activityFallback: String?
        for message in messages[messages.index(after: index)...].reversed() {
            switch PickyConversationBubbleKind(message: message) {
            case .typing, .hiddenActivity, .userText, .commandReceipt:
                continue
            case .activitySummary:
                if activityFallback == nil { activityFallback = message.id }
            default:
                return message.id
            }
        }
        return activityFallback
    }

    /// A reader who scrolled the list less than this long ago is reading on
    /// their own; arriving messages offer "Latest" instead of moving the view.
    static let arrivalFollowQuietInterval: TimeInterval = 20

    /// Whether an arriving message may move the list to its first line.
    static func followsArrivingMessage(
        isUserScrolling: Bool,
        lastUserScrollEndedAt: Date?,
        now: Date
    ) -> Bool {
        if isUserScrolling { return false }
        guard let lastUserScrollEndedAt else { return true }
        return now.timeIntervalSince(lastUserScrollEndedAt) >= arrivalFollowQuietInterval
    }

    /// Bounds how long a reopened card may stay transparent while it scrolls to
    /// the newest unread message.
    static let openingRevealFallbackNanoseconds: UInt64 = 500_000_000

    /// Without a stored position (first open, or the message is gone after a
    /// rewind) the card opens at the end, as it always has.
    static func openingReadingAnchorID(
        in messages: [PickySessionMessage],
        lastReadMessageID: String?
    ) -> String? {
        lastReadableMessageID(in: messages, after: lastReadMessageID)
    }

    /// Last message that outlives its turn. Thinking rows are appended while
    /// the agent works and removed when the turn commits, in the same
    /// transaction that adds the reply. A position measured from one cannot be
    /// found afterwards, which sent the list to the end and marked the reply
    /// read before anyone saw its first line.
    static func lastDurableMessageID(in messages: [PickySessionMessage]) -> String? {
        messages.last { $0.kind != .agentThinking }?.id
    }

    /// "Jump to latest" resumes at the newest unread message, unless the reader
    /// already scrolled past its start; then only the end is left to show.
    static func jumpToLatestAnchorID(unreadAnchorID: String?, unreadAnchorTopY: CGFloat?) -> String? {
        guard let unreadAnchorID else { return nil }
        if let unreadAnchorTopY, unreadAnchorTopY < -readingAnchorTopTolerance { return nil }
        return unreadAnchorID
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
        isHoldingAtReadingAnchor: Bool = false,
        isSettlingProgrammaticScroll: Bool = false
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
        // The list's own scroll is still moving the content top, so a top
        // shift is not the reader leaving. Content that grew in that window
        // (the sent message journaled, a thinking row) is followed instead.
        if wasPinned, isSettlingProgrammaticScroll { return .followGrowth }
        if wasPinned, let contentTopShift, abs(contentTopShift) < contentTopStillTolerance {
            return .followGrowth
        }
        // Growth below a held anchor leaves its top in place; only the reader
        // scrolling moves it.
        if isHoldingAtReadingAnchor, anchorAtTop { return .unchanged }
        return .unpinned
    }

    /// A landing on a reading anchor that ends with the anchor above the
    /// viewport and the end in view went past it. SwiftUI re-resolves the
    /// target of an earlier animated scroll when that animation's transaction
    /// finishes; a scroll to the end issued just before a long reply landed is
    /// resolved again after the reply is in, and slides to its end. The list
    /// scrolls to the anchor again, unless the reader scrolled since the
    /// landing started.
    static func correctsReadingAnchorOvershoot(
        isAwaitingProgrammaticPin: Bool,
        hasReadingAnchor: Bool,
        readingAnchorTopY: CGFloat?,
        isAnchorPinned: Bool,
        readerScrolledSinceLanding: Bool
    ) -> Bool {
        guard isAwaitingProgrammaticPin, hasReadingAnchor, isAnchorPinned, !readerScrolledSinceLanding,
              let readingAnchorTopY else { return false }
        return readingAnchorTopY < -readingAnchorTopTolerance
    }

    /// How long after a programmatic scroll is requested its animation may
    /// still move the content: the deferred start, `liveUpdateAnimation`, and
    /// SwiftUI re-resolving the target when the transaction finishes.
    static let programmaticScrollSettleInterval: TimeInterval = 0.4

    /// Whether the list's own scroll may still be moving the content. A reader
    /// who scrolled since it was requested has taken over.
    static func isSettlingProgrammaticScroll(
        requestedAt: Date?,
        isUserScrolling: Bool,
        lastUserScrollEndedAt: Date?,
        now: Date
    ) -> Bool {
        guard let requestedAt, !isUserScrolling else { return false }
        if let lastUserScrollEndedAt, lastUserScrollEndedAt > requestedAt { return false }
        return now.timeIntervalSince(requestedAt) < programmaticScrollSettleInterval
    }

    /// How far the end may stay below the viewport once the list's own scroll
    /// has settled. Rounding only; `bottomPinThreshold` is for the reader.
    static let bottomLandingTolerance: CGFloat = 1

    /// Animated scrolls to the end that overlap (a send: the dimmed bubble, its
    /// journaled turn, a status row) can stop short of it, by one row spacing
    /// in measured sends. That is inside `bottomPinThreshold`, so the pin
    /// counts it as landed and nothing would move the list again.
    static func correctsBottomLandingShortfall(
        anchorMaxY: CGFloat,
        viewportHeight: CGFloat,
        isFollowingEnd: Bool,
        hasReadingAnchor: Bool,
        readerScrolledSinceRequest: Bool
    ) -> Bool {
        guard isFollowingEnd, !hasReadingAnchor, !readerScrolledSinceRequest,
              viewportHeight > 0, anchorMaxY.isFinite else { return false }
        return anchorMaxY - viewportHeight > bottomLandingTolerance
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
