//
//  PickyConversationListView.swift
//  Picky
//
//  Message list for the conversation-style Pickle card.
//

import SwiftUI

struct PickyConversationListView: View {
    let session: PickyConversationSessionCard
    /// Runtime composition passes the registry-owned conversation store. The
    /// legacy value fallback keeps existing focused policy tests independent of
    /// registry setup while production message membership and leaf values retain
    /// their stable store identities.
    let conversationStore: PickyConversationStore?
    /// Read only by an open activity summary's call list, so tool updates do not redraw the transcript.
    let toolStore: PickySessionToolStore?
    let viewModel: any PickySessionCommands
    var isCommandShortcutHintVisible = false
    /// Test-only observation hook with a no-op production default. It counts
    /// actual SwiftUI body evaluations when the view is mounted in NSHostingView.
    var onBodyEvaluation: () -> Void = { }
    /// Test-only leaf hook. It verifies that a same-ID streaming replacement
    /// wakes its own stable store and not a sibling bubble.
    var onMessageLeafBodyEvaluation: (String, Bool, Bool, PickyActivityChip?) -> Void = { _, _, _, _ in }

    init(
        session: PickyConversationSessionCard,
        viewModel: any PickySessionCommands,
        conversationStore: PickyConversationStore? = nil,
        toolStore: PickySessionToolStore? = nil,
        isCommandShortcutHintVisible: Bool = false,
        fillsAvailableHeight: Bool = false,
        hasProgressOverlay: Bool = false,
        navigationRequest: PickyConversationNavigationRequest = .init(),
        onViewportHeightChanged: ((CGFloat) -> Void)? = nil,
        onInitialBottomPinReady: @escaping () -> Void = { },
        onBodyEvaluation: @escaping () -> Void = { },
        onMessageLeafBodyEvaluation: @escaping (String, Bool, Bool, PickyActivityChip?) -> Void = { _, _, _, _ in }
    ) {
        self.session = session
        self.viewModel = viewModel
        self.conversationStore = conversationStore
        self.toolStore = toolStore
        self.isCommandShortcutHintVisible = isCommandShortcutHintVisible
        self.fillsAvailableHeight = fillsAvailableHeight
        self.hasProgressOverlay = hasProgressOverlay
        self.navigationRequest = navigationRequest
        self.onViewportHeightChanged = onViewportHeightChanged
        self.onInitialBottomPinReady = onInitialBottomPinReady
        self.onBodyEvaluation = onBodyEvaluation
        self.onMessageLeafBodyEvaluation = onMessageLeafBodyEvaluation
    }
    /// When the enclosing card has an explicit (user-resized) height, let the list
    /// grow to consume the leftover vertical space so the composer stays pinned to
    /// the card's bottom edge instead of floating below a hardcoded 640pt cap.
    var fillsAvailableHeight = false
    /// Whether the card reserves a top overlay control above transcript rows.
    var hasProgressOverlay = false
    /// Card-owned request token. List resolves it against the canonical Journal
    /// message and owns only the actual scroll/focus effect.
    var navigationRequest = PickyConversationNavigationRequest()
    /// Test-only observation hook. Production leaves it nil, avoiding another
    /// GeometryReader in the hot Journal render path.
    var onViewportHeightChanged: ((CGFloat) -> Void)?
    /// Fires once the initial bottom anchor is confirmed inside the viewport.
    /// This is a geometry-ready milestone, not a generic next-runloop guess.
    var onInitialBottomPinReady: () -> Void = { }
    @State private var hasAppeared = false
    @State private var hasReportedInitialBottomPinReady = false
    @State private var isPinnedToBottom = true
    @State private var hasUnreadContentSinceUnpinning = false
    @State private var scrollViewportHeight: CGFloat = 0
    @State private var bottomAnchorMaxY: CGFloat = .infinity
    /// Content top edge in the scroll viewport's space, and its value the last
    /// time the list was bottom-pinned. Growth at the end of the transcript (a
    /// presence row, a taller composer) moves the bottom but not this edge; a
    /// reader scrolling moves both. Only the second may drop the pin.
    @State private var contentTopY: CGFloat = 0
    @State private var pinnedContentTopY: CGFloat?
    /// Suppresses an unpin caused by the short layout interval between a
    /// streaming update growing the content and its requested bottom scroll.
    @State private var isAwaitingProgrammaticBottomPin = false
    /// When the current programmatic scroll was requested; a reader scroll
    /// after it cancels overshoot correction.
    @State private var programmaticScrollRequestedAt: Date?
    @State private var hasPendingReadingAnchorCorrection = false
    @State private var bottomLandingCheckTask: Task<Void, Never>?
    /// Newest readable message that arrived while the list was free to follow.
    /// Following scrolls to its top instead of the bottom, so a long reply
    /// stops with its first line near the top of the viewport.
    @State private var readingAnchorID: String?
    /// Top edge of the `readingAnchorID` row, measured from the line
    /// `readingAnchorLeadInset` below the viewport top, where the list stops
    /// it. nil when that row is not laid out.
    @State private var readingAnchorTopY: CGFloat?
    /// The list stopped following because the reading anchor's first line
    /// reached the viewport top. Unlike a reader who scrolled away, a held
    /// reader is on the newest reply, so "running below" is not offered.
    @State private var isHoldingAtReadingAnchor = false
    /// Newest readable message that arrived while the list held still for the
    /// reader. "Jump to latest" lands on its top so reading resumes there.
    @State private var unreadAnchorID: String?
    @State private var unreadAnchorTopY: CGFloat?
    /// Last message laid out in the transcript, read from the same geometry
    /// pass as the content edges. A message the body already holds but has not
    /// laid out yet must not be recorded as read.
    @State private var laidOutLastMessageID: String?
    /// The opening position has been chosen. Until then nothing is recorded as
    /// read: the first frame always sits at the end.
    @State private var hasResolvedOpeningPosition = false
    /// Reopening at the newest unread message: the transcript stays transparent
    /// until it gets there, so the end never flashes first.
    @State private var isSettlingOpeningAnchor = false
    @State private var openingRevealFallbackTask: Task<Void, Never>?
    @State private var delayedQuestionCollapseScrollTask: Task<Void, Never>?
    /// The reader is scrolling the list, and when they last stopped. An
    /// arriving message moves the list only after a quiet interval.
    @State private var isUserScrolling = false
    @State private var lastUserScrollEndedAt: Date?
    /// Oldest visible message id, a `userText` unless the window cut inside a
    /// long turn. Pinned to the default window's first message when the Pickle
    /// opens and moved back by "load earlier turns".
    /// Absolute id so newly streamed turns never push shown history out of view
    /// while the card stays open; the default window trims again on next open.
    /// nil only until the first `userText` arrives.
    @State private var expandedHistoryAnchorID: String?
    /// One-shot `scrollPosition` target used to keep the previously-top turn
    /// anchored while older turns are prepended in the same transaction
    /// (flicker-free, unlike a deferred `proxy.scrollTo`). Cleared right after
    /// the commit so it never fights the bottom-pin machinery.
    @State private var historyScrollTargetID: String?
    @State private var focusedQuestionMessageID: String?
    /// Mirror of the session's sent-but-not-yet-journaled composer messages.
    @State private var optimisticMessages: [PickyComposerOptimisticMessage] = []
    @State private var questionFocusRequestID = 0
    @State private var pendingNavigationRequest: PickyConversationNavigationRequest?
    @State private var activeNavigationRequestToken = 0
    @State private var linkFailure: PickyMarkdownLinkFailure?

    var body: some View {
        let _ = onBodyEvaluation()
        let _ = PickyPerf.event("conversation_list_body")
        // Compute the per-render slices once and thread them into helpers so a
        // single body evaluation doesn't fan back out into N+1 repeat calls of
        // `turnGroups` / `visibleMessages` (each of which walks `session.messages`).
        // The computed `var`s are preserved for test access — see
        // PickyConversationCardViewTests.
        let messages = PickyPerf.interval("conversation_visible_messages") { visibleMessages }
        let groups = PickyPerf.interval("conversation_turn_groups") { turnGroups }
        let hiddenTurns = PickyConversationHistoryWindowPolicy.hiddenTurnCount(
            messages: orderedMessages,
            expandedAnchorID: expandedHistoryAnchorID
        )
        let showsTopMarker = PickyConversationHistoryWindowPolicy.showsTopMarker(
            hiddenTurns: hiddenTurns,
            visibleMessages: messages
        )
        ScrollViewReader { proxy in
            ZStack {
                ScrollView(.vertical, showsIndicators: false) {
                    // Eager VStack instead of LazyVStack: `visibleMessages` already
                    // trims to the last five user turns and at most 150 messages
                    // (older history loads in steps of the same size via the pill
                    // below), so the row count is bounded and laziness gains little. Lazy materialization
                    // also broke `proxy.scrollTo(bottomAnchorID, anchor: .bottom)`
                    // for long-content sessions: the 1pt sentinel hadn't been laid
                    // out by the first scroll attempt, so the viewport landed on
                    // empty space and stayed blank until a streaming message
                    // triggered another scroll. With VStack the sentinel is always
                    // in the tree on first layout and the initial bottom-pin lands
                    // cleanly.
                    VStack(alignment: .leading, spacing: 8) {
                        if let outcome = session.lastTerminalSyncOutcome {
                            PickyTerminalSyncBanner(outcome: outcome) {
                                viewModel.dismissTerminalSyncOutcome(sessionID: session.id)
                            }
                        }
                        if showsTopMarker {
                            historyTopMarker(hiddenTurns: hiddenTurns, groups: groups)
                        }
                        if messages.isEmpty && !hasQueueOrActivity {
                            Color.clear
                                .frame(height: 24)
                        } else {
                            // Turn chrome is intentionally grouped rather than rendered as a
                            // flat message list. Its identity is the leading message ID (or the
                            // fixed pre-turn sentinel), so a same-ID streaming replacement keeps
                            // the group and every bubble identity stable; leaf values are read
                            // through the registry-owned PickyMessageStore below.
                            ForEach(Array(groups.enumerated()), id: \.element.id) { index, group in
                                if let dividerTitle = dateDividerTitle(
                                    before: index,
                                    groups: groups,
                                    topMarkerShown: showsTopMarker
                                ) {
                                    PickyConversationDateDivider(title: dividerTitle)
                                }
                                turnGroupView(group)
                            }
                            pendingSteerSection(items: visibleQueuedSteers)
                            optimisticMessageSection
                        }
                        // Sentinel anchor pinned to the very end of the list. Scrolling
                        // to a real message id is fragile because turn cards collapse
                        // their body and `agentActivity` messages render no view, so a
                        // dedicated always-rendered anchor is the only reliable target.
                        Color.clear
                            .frame(height: 1)
                            .id(Self.bottomAnchorID)
                    }
                    // One reading for both edges, so a scroll and a content
                    // change can never be told apart by callback order.
                    .background {
                        GeometryReader { proxy in
                            let frame = proxy.frame(in: .named(Self.scrollCoordinateSpace))
                            Color.clear.preference(
                                key: PickyConversationContentEdgesPreferenceKey.self,
                                value: PickyConversationContentEdges(
                                    topY: frame.minY,
                                    bottomY: frame.maxY,
                                    lastMessageID: PickyConversationScrollPolicy.lastDurableMessageID(in: orderedMessages)
                                )
                            )
                        }
                    }
                    .padding(.vertical, 2)
                    .opacity(concealsTranscriptUntilOpeningAnchor ? 0 : 1)
                    .scrollTargetLayout()
                }
                // The HUD remounts this list per session (`.id(sessionID)`), so a
                // fresh ScrollView would otherwise lay out its first frame at the
                // top and only reach the bottom after `.task(id:)` plus the
                // deferred `proxy.scrollTo`, flashing the oldest turn for 2-3
                // frames on every Pickle switch.
                .pickyInitialBottomScrollAnchor()
                .scrollPosition(
                    id: Binding(
                        get: { historyScrollTargetID },
                        // Write-only: ignore scroll writeback so user scrolling
                        // never mutates state; we clear explicitly post-commit.
                        set: { _ in }
                    ),
                    anchor: .top
                )
                .coordinateSpace(name: Self.scrollCoordinateSpace)
                .modifier(PickyConversationUserScrollObserver { scrolling in
                    if scrolling {
                        isUserScrolling = true
                    } else if isUserScrolling {
                        isUserScrolling = false
                        lastUserScrollEndedAt = Date()
                    }
                })
                .background {
                    GeometryReader { proxy in
                        Color.clear.preference(
                            key: PickyConversationScrollViewportPreferenceKey.self,
                            value: proxy.size.height
                        )
                    }
                }
                if session.isCompacting {
                    PickyCompactingOverlayView()
                }
            }
            // An overlay, never a row in the card's layout: the action appears
            // exactly when the reader scrolls or reading stops at a new reply,
            // and inserting it above the transcript pushed the text they were
            // reading down by its height.
            .overlay(alignment: .bottomTrailing) {
                let action = PickyConversationScrollPolicy.latestAction(
                    isPinnedToBottom: isPinnedToBottom,
                    isHoldingAtReadingAnchor: isHoldingAtReadingAnchor,
                    hasUnreadContent: hasUnreadContentSinceUnpinning,
                    isRunning: session.status == .running
                )
                if action != .hidden {
                    jumpToLatestButton(action, proxy: proxy)
                        .padding(.trailing, 8)
                        .padding(.bottom, 8)
                }
            }
            .frame(minHeight: 80, maxHeight: fillsAvailableHeight ? .infinity : 640)
            .background {
                if let onViewportHeightChanged {
                    GeometryReader { proxy in
                        Color.clear
                            .onAppear { onViewportHeightChanged(proxy.size.height) }
                            .onChange(of: proxy.size.height) { _, height in
                                onViewportHeightChanged(height)
                            }
                    }
                }
            }
            .onPreferenceChange(PickyConversationScrollViewportPreferenceKey.self) { height in
                scrollViewportHeight = height
                updatePinnedStateFromViewportGeometry(proxy: proxy)
            }
            .onPreferenceChange(PickyConversationContentEdgesPreferenceKey.self) { edges in
                bottomAnchorMaxY = edges.bottomY ?? .infinity
                contentTopY = edges.topY ?? 0
                readingAnchorTopY = edges.readingAnchorTopY
                unreadAnchorTopY = edges.unreadAnchorTopY
                laidOutLastMessageID = edges.lastMessageID
                updatePinnedStateFromViewportGeometry(proxy: proxy)
            }
            .task(id: session.id) {
                expandedHistoryAnchorID = PickyConversationHistoryWindowPolicy.pinnedAnchorID(
                    messages: orderedMessages,
                    currentAnchorID: nil
                )
                focusedQuestionMessageID = nil
                pendingNavigationRequest = nil
                activeNavigationRequestToken = 0
                historyScrollTargetID = nil
                unreadAnchorID = nil
                hasReportedInitialBottomPinReady = false
                let openingAnchor = openingReadingAnchorCandidate
                if let openingAnchor, !visibleMessages.contains(where: { $0.id == openingAnchor }) {
                    // Unread content older than the default window: open the
                    // window back to the turn it belongs to.
                    expandedHistoryAnchorID = questionTurnAnchorID(for: openingAnchor) ?? expandedHistoryAnchorID
                }
                setReadingAnchor(openingAnchor)
                isSettlingOpeningAnchor = openingAnchor != nil
                hasResolvedOpeningPosition = true
                if openingAnchor != nil { scheduleOpeningRevealFallback() }
                // Session changes always start at the most recent content. VStack is
                // eager, so the bottom sentinel is in the view tree by this point.
                if PickyConversationScrollPolicy.shouldAutoScroll(
                    from: nil,
                    to: bottomScrollTrigger,
                    isPinnedToBottom: isPinnedToBottom
                ) {
                    isPinnedToBottom = true
                    isHoldingAtReadingAnchor = false
                    hasUnreadContentSinceUnpinning = false
                    scrollToBottom(proxy: proxy, animated: PickyConversationScrollPolicy.shouldAnimateScroll(hasAppeared: hasAppeared))
                }
                hasAppeared = true
            }
            .onChange(of: navigationRequest) { _, request in
                handleNavigationRequest(request, proxy: proxy)
            }
            .onReceive(viewModel.optimisticComposerMessagesPublisher(for: session.id)) { messages in
                optimisticMessages = messages
            }
            .onChange(of: bottomScrollTrigger) { oldValue, newValue in
                PickyPerf.event("conversation_bottom_scroll_trigger_changed")
                pinHistoryWindow()
                // A rewind or history change can remove the anchor's row;
                // scrolling to a missing id does nothing and would leave the
                // pin waiting. Checked here because this closure sees the
                // current messages; the deferred scroll may hold an older view.
                if let anchorID = readingAnchorID, !orderedMessages.contains(where: { $0.id == anchorID }) {
                    setReadingAnchor(nil)
                }
                let returnsToEnd = PickyConversationScrollPolicy.returnsToConversationEnd(from: oldValue, to: newValue)
                // The newest message worth reading from its first line, among
                // those that arrived with this change.
                let arrivingAnchorID = returnsToEnd || oldValue.latestDurableMessageID == newValue.latestDurableMessageID
                    ? nil
                    : PickyConversationScrollPolicy.lastReadableMessageID(
                        in: orderedMessages,
                        after: oldValue.latestDurableMessageID
                    )
                let followsArrival = arrivingAnchorID != nil && PickyConversationScrollPolicy.followsArrivingMessage(
                    isUserScrolling: isUserScrolling,
                    lastUserScrollEndedAt: lastUserScrollEndedAt,
                    now: Date()
                )

                if returnsToEnd || followsArrival || (arrivingAnchorID == nil && PickyConversationScrollPolicy.shouldAutoScroll(
                    from: oldValue,
                    to: newValue,
                    isPinnedToBottom: isPinnedToBottom
                )) {
                    // Local submissions and question completion deliberately return
                    // the user to the active end of the conversation. Mark this
                    // before the deferred ScrollViewProxy action so the jump pill
                    // does not flash while the sentinel comes back into view.
                    if returnsToEnd {
                        setReadingAnchor(nil)
                    } else if let arrivingAnchorID {
                        setReadingAnchor(arrivingAnchorID)
                    } else if oldValue.latestMessageID != newValue.latestMessageID {
                        // Nothing readable arrived: the end itself is the target.
                        setReadingAnchor(nil)
                    }
                    unreadAnchorID = nil
                    isPinnedToBottom = true
                    isHoldingAtReadingAnchor = false
                    hasUnreadContentSinceUnpinning = false
                    scrollToBottom(proxy: proxy, animated: PickyConversationScrollPolicy.shouldAnimateScroll(hasAppeared: hasAppeared))
                    if PickyConversationScrollPolicy.shouldRepinAfterQuestionCollapse(from: oldValue, to: newValue) {
                        scheduleQuestionCollapseScrollToBottom(proxy: proxy)
                    }
                } else if let arrivingAnchorID {
                    // The reader scrolled moments ago: hold the view still,
                    // even at the end, and offer the new message instead.
                    isPinnedToBottom = false
                    hasUnreadContentSinceUnpinning = true
                    unreadAnchorTopY = nil
                    unreadAnchorID = arrivingAnchorID
                } else if PickyConversationScrollPolicy.shouldMarkContentUnread(
                    from: oldValue,
                    to: newValue,
                    isPinnedToBottom: isPinnedToBottom
                ) {
                    hasUnreadContentSinceUnpinning = true
                }

                if let pendingNavigationRequest {
                    handleNavigationRequest(pendingNavigationRequest, proxy: proxy)
                }
            }
            .onDisappear {
                delayedQuestionCollapseScrollTask?.cancel()
                delayedQuestionCollapseScrollTask = nil
                openingRevealFallbackTask?.cancel()
                openingRevealFallbackTask = nil
                bottomLandingCheckTask?.cancel()
                isAwaitingProgrammaticBottomPin = false
            }
        }
        .environment(\.pickyMarkdownLinkContext, PickyMarkdownLinkContext(
            workingDirectory: session.cwd,
            onFailure: { linkFailure = $0 }
        ))
        .alert(linkFailure?.title ?? "", isPresented: Binding(
            get: { linkFailure != nil },
            set: { if !$0 { linkFailure = nil } }
        )) {
            Button(L10n.t("common.close"), role: .cancel) { linkFailure = nil }
        } message: {
            Text(linkFailure?.message ?? "")
        }
    }

    var bottomScrollTrigger: PickyConversationBottomScrollTrigger {
        PickyConversationBottomScrollTrigger(
            latestMessageID: orderedMessages.last?.id,
            latestDurableMessageID: PickyConversationScrollPolicy.lastDurableMessageID(in: orderedMessages),
            queuedSteers: session.queuedSteers,
            queuedFollowUps: session.queuedFollowUps,
            steeringMode: session.steeringMode,
            followUpMode: session.followUpMode,
            lastRequestAt: session.lastRequestAt,
            pendingExtensionUiRequestID: session.pendingExtensionUiRequest?.id,
            hasProgressOverlay: hasProgressOverlay,
            optimisticMessageIDs: visibleOptimisticMessages.map(\.id)
        )
    }

    /// Test-facing aggregation of what `body` puts in the tree. Counts derive
    /// from the same `PickyConversationBubbleKind` classification `messageView`
    /// switches on, applied to the same turn groups the list renders, so they
    /// cannot drift from the real render path. Collapsed-card state is runtime
    /// UI state; counts represent each turn's expanded content.
    var renderSnapshot: PickyConversationListRenderSnapshot {
        var snapshot = PickyConversationListRenderSnapshot()
        // Follow-ups never reach the thread; steers render as dimmed user bubbles.
        snapshot.pendingSteerBubbleCount = visibleQueuedSteers.count
        snapshot.optimisticMessageBubbleCount = visibleOptimisticMessages.count

        let groups = turnGroups
        let renderedMessages = groups.flatMap { group in
            [group.userMessage].compactMap { $0 }
                + PickyTurnBodyPolicy.visibleBodyMessages(group.bodyMessages)
                + group.trailingMessages
        }
        for message in renderedMessages {
            switch PickyConversationBubbleKind(message: message) {
            case .userText, .agentText, .questionFallback, .systemText, .hiddenActivity:
                break
            case .commandReceipt:
                snapshot.commandReceiptBubbleCount += 1
            case .subagentInvocation:
                snapshot.subagentInvocationBubbleCount += 1
            case .typing:
                snapshot.typingBubbleCount += 1
            case .question:
                snapshot.questionBubbleCount += 1
            case .error:
                snapshot.errorBubbleCount += 1
            case .activitySummary:
                snapshot.activitySummaryCount += 1
            case .compactCompletion:
                snapshot.compactCompletionBubbleCount += 1
            case .compactFailure:
                snapshot.compactFailureBubbleCount += 1
            case .notify:
                snapshot.notifyBubbleCount += 1
            case .extensionCustomMessage:
                snapshot.extensionCustomMessageBubbleCount += 1
            case .toolImage:
                snapshot.toolImageBubbleCount += 1
            }
        }
        snapshot.showsActivitySummary = snapshot.activitySummaryCount > 0
        if session.isCompacting {
            snapshot.compactingOverlayCount = 1
        }
        snapshot.turnCardCount = groups.filter { shouldRenderTurnCard($0) }.count
        return snapshot
    }

    /// `visibleMessages` 를 turn boundary 기준으로 그룹화한 결과. 활동 칩은 창으로 자르기 전 메시지로
    /// 턴 전체를 센다. `session.activitySummary` 는 현재 턴의 라이브 누적 카운트다.
    var turnGroups: [PickyTurnGroup] {
        let ordered = orderedMessages
        return PickyTurnGrouper.groups(
            from: visibleMessages(of: ordered),
            turnMessages: ordered,
            sessionStatus: session.status,
            liveActivitySummary: session.activitySummary,
            pendingQuestionRequestID: session.pendingExtensionUiRequest?.id
        )
    }

    @ViewBuilder
    private func turnGroupView(_ group: PickyTurnGroup) -> some View {
        if group.hasUserMessage {
            // The chapter owns both collapsed summary and expanded original
            // message leaves. The closure still creates the registry-backed leaf
            // with its message ID, so flattening chapter chrome cannot churn
            // sibling identities during a same-ID streaming replacement.
            PickyTurnCardView(
                group: group,
                presence: presence(for: group),
                onOpenWorkProcess: group.isCurrent ? { [weak viewModel] in
                    viewModel?.openWorkProcessForCurrentTurn(sessionID: session.id)
                } : nil
            ) { message in
                scrollableMessageRow(message, in: group)
            }
            // Auto-compaction bubbles and the pending extension-ui question live
            // outside the chapter so they stay visible whether it is collapsed
            // or expanded — see `PickyTurnGrouper.groups`.
            ForEach(group.trailingMessages, id: \.id) { message in
                scrollableMessageRow(message, in: group)
            }
        } else {
            // Pre-turn slice: messages that arrived before the first user_text
            // (e.g., session bootstrap notes). Render flat without chapter chrome.
            ForEach(PickyTurnBodyPolicy.visibleBodyMessages(group.bodyMessages), id: \.id) { message in
                scrollableMessageRow(message, in: group)
            }
            ForEach(group.trailingMessages, id: \.id) { message in
                scrollableMessageRow(message, in: group)
            }
        }
    }

    /// Message row addressable by `ScrollViewProxy`. Only the reading anchor's
    /// row measures itself, so the rest of the transcript adds no geometry work.
    ///
    /// Every row carries a scroll target just above it, overlapping the
    /// previous row through the negative padding, so the list stops on the
    /// reading anchor with that row's end still in view and nothing moves.
    /// The target is always present: added only once a row became the anchor,
    /// the deferred scroll could run before it rendered and find nothing. A
    /// background view with an id is not a reliable `scrollTo` target.
    private func scrollableMessageRow(_ message: PickySessionMessage, in group: PickyTurnGroup) -> some View {
        let isReadingAnchor = message.id == readingAnchorID
        return VStack(alignment: .leading, spacing: 0) {
            Color.clear
                .frame(height: PickyConversationScrollPolicy.readingAnchorLeadInset)
                .id(Self.readingAnchorLeadID(message.id))
            messageLeafView(message, in: group)
                .id(message.id)
                .background {
                    if isReadingAnchor || message.id == unreadAnchorID {
                        GeometryReader { proxy in
                            let topY = proxy.frame(in: .named(Self.scrollCoordinateSpace)).minY
                                - PickyConversationScrollPolicy.readingAnchorLeadInset
                            Color.clear.preference(
                                key: PickyConversationContentEdgesPreferenceKey.self,
                                value: PickyConversationContentEdges(
                                    readingAnchorTopY: isReadingAnchor ? topY : nil,
                                    unreadAnchorTopY: message.id == unreadAnchorID ? topY : nil
                                )
                            )
                        }
                    }
                }
        }
        .padding(.top, -PickyConversationScrollPolicy.readingAnchorLeadInset)
    }

    @ViewBuilder
    private func messageLeafView(_ message: PickySessionMessage, in group: PickyTurnGroup) -> some View {
        let latestAgentResponse = isLatestAgentResponse(message)
        let rendersFullAgentResponse = PickyAgentResponseVisibilityPolicy.rendersFullResponse(
            message: message,
            isLatestTurn: group.isLatest,
            isLatestAgentResponse: latestAgentResponse
        )
        let latestResponseShortcutHintVisible = shouldShowLatestResponseShortcutHint(for: message)
        let subagentPresentation = PickySubagentInvocationPresentation(
            invocation: message.subagentInvocation,
            runs: session.subagentRuns,
            createdAt: message.createdAt
        )
        if let conversationStore {
            PickyConversationMessageLeafView(
                messageStore: conversationStore.messageStore(id: message.id),
                isLatestAgentResponse: latestAgentResponse,
                rendersFullAgentResponse: rendersFullAgentResponse,
                isLatestResponseShortcutHintVisible: latestResponseShortcutHintVisible,
                subagentPresentation: subagentPresentation,
                activityChip: group.activityChip(at: message.id),
                onBodyEvaluation: { drawnChip in
                    onMessageLeafBodyEvaluation(
                        message.id,
                        latestAgentResponse,
                        latestResponseShortcutHintVisible,
                        drawnChip
                    )
                }
            ) { currentMessage, isLatestAgentResponse, rendersFullAgentResponse, isLatestResponseShortcutHintVisible, subagentPresentation, activityChip in
                messageView(
                    currentMessage,
                    in: group,
                    latestAgentResponseOverride: isLatestAgentResponse,
                    rendersFullAgentResponseOverride: rendersFullAgentResponse,
                    latestResponseShortcutHintVisibleOverride: isLatestResponseShortcutHintVisible,
                    subagentPresentationOverride: subagentPresentation,
                    activityChipOverride: activityChip
                )
            }
            .equatable()
        } else {
            messageView(message, in: group)
        }
    }

    @ViewBuilder
    private func messageView(
        _ message: PickySessionMessage,
        in group: PickyTurnGroup,
        latestAgentResponseOverride: Bool? = nil,
        rendersFullAgentResponseOverride: Bool? = nil,
        latestResponseShortcutHintVisibleOverride: Bool? = nil,
        subagentPresentationOverride: PickySubagentInvocationPresentation? = nil,
        activityChipOverride: PickyActivityChip? = nil
    ) -> some View {
        switch PickyConversationBubbleKind(message: message) {
        case .userText, .commandReceipt:
            PickyUserBubbleView(
                message: message,
                onOpenAsReport: openMessageReportAction(for: message),
                onCopyText: { viewModel.copyMessageText($0) },
                onEditText: { viewModel.replaceComposerDraftText($0, sessionID: session.id) }, onReply: { viewModel.setComposerReply($0, sessionID: session.id) },
                timestamp: .sent(at: message.createdAt)
            )
        case .agentText:
            agentTextBubble(
                message,
                in: group,
                latestAgentResponseOverride: latestAgentResponseOverride,
                rendersFullAgentResponseOverride: rendersFullAgentResponseOverride,
                latestResponseShortcutHintVisibleOverride: latestResponseShortcutHintVisibleOverride
            )
        case .typing:
            // Thinking never renders in the messenger transcript; the presence line
            // reports it instead (`PickyTurnBodyPolicy`).
            EmptyView()
        case .subagentInvocation:
            if let presentation = subagentPresentationOverride ?? PickySubagentInvocationPresentation(
                invocation: message.subagentInvocation,
                runs: session.subagentRuns,
                createdAt: message.createdAt
            ) {
                PickySubagentInvocationBubbleView(
                    presentation: presentation,
                    isExpanded: viewModel.isSubagentInvocationExpanded(
                        invocationID: presentation.invocation.invocationId,
                        sessionID: session.id,
                        isComplete: presentation.isComplete
                    ),
                    setExpanded: { expanded in
                        viewModel.setSubagentInvocationExpanded(
                            expanded,
                            invocationID: presentation.invocation.invocationId,
                            sessionID: session.id
                        )
                    },
                    onOpenRunResponse: { row in
                        guard let runID = row.run?.runId,
                              let invocationID = row.run?.invocationId else { return }
                        Task { try? await viewModel.openSubagentRunResponse(sessionID: session.id, invocationID: invocationID, runId: runID) }
                    }
                )
            }
        case .question:
            if let request = message.question {
                let focusRequestID = focusedQuestionMessageID == message.id ? questionFocusRequestID : 0
                PickyQuestionBubbleView(
                    request: request.localizedForDisplay(),
                    cancelledAt: message.cancelledAt,
                    answerRows: message.answerRows,
                    answerValues: message.answerValues,
                    isActiveRequest: session.pendingExtensionUiRequest?.id == request.id,
                    commands: viewModel,
                    focusRequestID: focusRequestID,
                    onFocusConsumed: {
                        consumeQuestionFocus(messageID: message.id, focusRequestID: focusRequestID)
                    }
                )
            }
        case .questionFallback:
            PickyAgentBubbleView(
                message: message,
                onCopyText: { viewModel.copyMessageText($0) }
            )
        case .error:
            PickyErrorBubbleView(
                message: message,
                onRetry: retryAction(for: message),
                onConnectAccount: connectAccountAction(for: message),
                signInTarget: orderedMessages.isRecoverableError(message, status: session.status) ? message.presentation?.signInTarget : nil,
                onCopyDetails: { viewModel.copyMessageText($0) }
            )
        case .activitySummary, .hiddenActivity:
            // A turn's activity renders as one chip summed by the group; the stored
            // message holds only its own block, which alone may show nothing.
            if let chip = activityChipOverride ?? group.activityChip(at: message.id), !chip.summary.visibleToolCallItems.isEmpty {
                PickyActivitySummaryView(
                    summary: chip.summary,
                    elapsedSeconds: chip.elapsedSeconds,
                    onTap: { openToolHistory(forAgentActivityID: message.id) },
                    calls: toolStore.map { PickyActivityCallSource(activity: message, sessionID: session.id,
                                                                   workingDirectory: session.cwd, toolStore: $0, commands: viewModel) }
                )
            }
        case .compactCompletion:
            PickyCompactCompletionBubbleView(message: message, onOpenAsReport: openMessageReportAction(for: message))
        case .compactFailure:
            PickyCompactFailureBubbleView(message: message)
        case .notify:
            PickyNotifyBubbleView(message: message)
        case .extensionCustomMessage(let presentation):
            PickyExtensionCustomMessageBubbleView(
                presentation: presentation,
                onOpenAsReport: openMessageReportAction(for: message),
                onCopyText: { viewModel.copyMessageText($0) }
            )
        case .toolImage:
            if let toolImage = message.toolImage {
                PickyToolImageBubbleView(toolImage: toolImage, createdAt: message.createdAt)
            }
        case .systemText:
            PickyAgentBubbleView(
                message: message,
                onOpenAsReport: openMessageReportAction(for: message),
                onCopyText: { viewModel.copyMessageText($0) }
            )
        }
    }

    private func agentTextBubble(
        _ message: PickySessionMessage,
        in group: PickyTurnGroup,
        latestAgentResponseOverride: Bool?,
        rendersFullAgentResponseOverride: Bool?,
        latestResponseShortcutHintVisibleOverride: Bool?
    ) -> some View {
        PickyAgentBubbleView(
            message: message,
            onOpenAsReport: openMessageReportAction(for: message),
            onCopyText: { viewModel.copyMessageText($0) }, onReply: { viewModel.setComposerReply($0, sessionID: session.id) },
            timestamp: .sent(at: message.createdAt),
            reportDocumentID: PickyReportDocumentID.message(sessionID: session.id, messageID: message.id),
            isLatestAgentResponse: latestAgentResponseOverride ?? isLatestAgentResponse(message),
            rendersFullResponse: rendersFullAgentResponseOverride ?? PickyAgentResponseVisibilityPolicy.rendersFullResponse(
                message: message,
                isLatestTurn: group.isLatest,
                isLatestAgentResponse: isLatestAgentResponse(message)
            ),
            isLatestResponseShortcutHintVisible: latestResponseShortcutHintVisibleOverride ?? shouldShowLatestResponseShortcutHint(for: message)
        )
    }

    /// Returns a closure that opens this specific message in the report viewer,
    /// or `nil` when the message has no markdown content to expand. Used by the
    /// per-bubble hover-icon affordance.
    private func openMessageReportAction(for message: PickySessionMessage) -> (() -> Void)? {
        guard message.openAsReportMarkdown != nil else { return nil }
        let sessionID = session.id
        let messageID = message.id
        return { [weak viewModel] in
            Task { try? await viewModel?.openReport(sessionID: sessionID, messageID: messageID) }
        }
    }

    private func isLatestAgentResponse(_ message: PickySessionMessage) -> Bool {
        message.kind == .agentText && message.id == session.latestAgentResponseReportMessageID
    }

    private func shouldShowLatestResponseShortcutHint(for message: PickySessionMessage) -> Bool {
        isCommandShortcutHintVisible && isLatestAgentResponse(message)
    }

    /// Offers Retry only on the latest error while the session is still failed.
    /// A Pi `activeRun` race or a refused sign-in rejected the request before
    /// delivery, so that path must resend `lastRequestText`. Other runtime
    /// failures happened after Pi accepted the turn; those continue from the
    /// existing transcript with a short localized prompt instead of duplicating
    /// the original request.
    private func retryAction(for message: PickySessionMessage) -> (() -> Void)? {
        guard orderedMessages.isRecoverableError(message, status: session.status) else { return nil }

        let sessionID = session.id
        if PickyErrorBubbleView.resendsOriginalRequest(message) {
            guard let text = session.lastRequestText, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
            return { [weak viewModel] in
                Task { try? await viewModel?.retryAfterRuntimeRace(sessionID: sessionID) }
            }
        }

        return { [weak viewModel] in
            Task { try? await viewModel?.continueAfterRuntimeFailure(sessionID: sessionID) }
        }
    }

    /// A failure fixed under Connected accounts (`isFixedByConnectingAnAccount`) offers it on the
    /// same latest error that offers Retry, so the user can connect before trying again.
    private func connectAccountAction(for message: PickySessionMessage) -> (() -> Void)? {
        guard let code = message.presentation?.code, code.isFixedByConnectingAnAccount,
              orderedMessages.isRecoverableError(message, status: session.status)
        else { return nil }
        return { PickyDeepLinkDispatcher.shared.handle(PickyDeepLink.connectedAccountsURL) }
    }

    /// Every group with a leading user/command message renders through
    /// `PickyTurnCardView`. Shared by `turnGroupView` and `renderSnapshot.turnCardCount`.
    private func shouldRenderTurnCard(_ group: PickyTurnGroup) -> Bool {
        group.hasUserMessage
    }

    /// Presence line for the current turn only. A running file tool makes it
    /// "reading/editing/writing file", another running tool "working", streaming
    /// tool-call arguments "preparing", streaming reply text "writing", and
    /// otherwise it reads "thinking". It disappears once the
    /// agent finishes responding, even while background work keeps the session
    /// running (same idle/settled rule as `PickyConversationComposerProjection.submitStatus`).
    private func presence(for group: PickyTurnGroup) -> PickyConversationPresencePresentation? {
        guard group.isCurrent else { return nil }
        let turnStart = group.userMessage?.createdAt ?? group.bodyMessages.first?.createdAt
        return PickyConversationPresencePresentation.make(
            isRunning: session.status == .running || session.status == .queued,
            isWaitingForInput: session.status == .waiting_for_input,
            activeTool: session.activeTool,
            lastTool: session.tools.last,
            isWritingReply: session.isWritingReply,
            isPreparingToolCall: session.isPreparingToolCall,
            autoRetry: session.autoRetry,
            startedAt: turnStart,
            isAgentResponding: !(session.agentCycle?.phase == .idle || session.agentCycle?.phase == .settled),
            isRuntimeRestarting: session.runtimeRecovery?.phase == .restarting
        )
    }

    private func openToolHistory(forAgentActivityID messageID: String) {
        viewModel.openToolHistoryForAgentActivity(sessionID: session.id, messageID: messageID)
    }

    /// A queued steer is a message the user already sent; the Pickle has just
    /// not reached a tool boundary yet. It therefore renders as an ordinary
    /// user bubble, dimmed until it is consumed. Queued follow-ups are not in
    /// the thread at all: they live in the scheduled surface above the composer.
    @ViewBuilder
    private func pendingSteerSection(items: [PickyQueueItem]) -> some View {
        ForEach(Array(items.enumerated()), id: \.offset) { index, item in
            PickyPendingSteerBubbleView(
                item: item,
                message: Self.pendingSteerMessage(item, index: index),
                sessionID: session.id,
                commands: viewModel
            )
        }
    }


    static func pendingSteerMessage(_ item: PickyQueueItem, index: Int) -> PickySessionMessage {
        PickySessionMessage(
            id: "queued-steer-\(item.id ?? String(index))",
            kind: .userText,
            createdAt: item.enqueuedAt,
            originatedBy: nil,
            text: item.userFacingText,
            question: nil,
            cancelledAt: nil,
            activitySnapshot: nil,
            errorContext: nil,
            errorMessage: nil,
            attachedImagesCount: item.attachedImagesCount
        )
    }

    /// A sent message agentd has not journaled yet. It looks exactly like a
    /// queued steer (a dimmed user bubble) because both are "sent, not taken yet";
    /// a steer that agentd queues hands over to that bubble without a jump.
    @ViewBuilder
    private var optimisticMessageSection: some View {
        ForEach(visibleOptimisticMessages) { optimistic in
            PickyUserBubbleView(message: PickySessionMessage(
                id: "optimistic-\(optimistic.id.uuidString)",
                kind: .userText,
                createdAt: optimistic.createdAt,
                originatedBy: nil,
                text: optimistic.text,
                question: nil,
                cancelledAt: nil,
                activitySnapshot: nil,
                errorContext: nil,
                errorMessage: nil
            ), timestamp: .sent(at: optimistic.createdAt))
            // Reserve the same hover-time gutter as the queued/journaled bubble
            // so acknowledgement changes opacity, not line wrapping.
            .opacity(PickyPendingSteerBubbleView.dimmedOpacity)
            .accessibilityValue(L10n.t("common.sending"))
        }
    }

    var visibleOptimisticMessages: [PickyComposerOptimisticMessage] {
        // Nearly always empty; skip the journal walk on every other render.
        guard !optimisticMessages.isEmpty else { return [] }
        // Follow-ups queued behind a running turn wait in the composer's scheduled panel.
        return PickyComposerOptimisticMessageVisibility.visible(
            optimisticMessages.filter { $0.placement == .thread },
            committedUserMessages: PickyComposerMessageContext(messages: orderedMessages).submittedUserMessages,
            queuedInputs: session.queuedSteers + session.queuedFollowUps
        )
    }

    private var hasQueueOrActivity: Bool {
        !visibleQueuedSteers.isEmpty || !visibleOptimisticMessages.isEmpty
    }

    private var visibleQueue: PickyVisibleQueue {
        PickyVisibleQueue(
            queuedSteers: session.queuedSteers,
            queuedFollowUps: session.queuedFollowUps,
            committedUserMessages: PickyComposerMessageContext(messages: orderedMessages).submittedUserMessages
        )
    }

    private var visibleQueuedSteers: [PickyQueueItem] {
        visibleQueue.steers
    }

    /// 카드 안에는 기본적으로 마지막 5개 user turn부터 끝까지 노출.
    /// "이전 턴 더 보기" 버튼이 anchor(user_text id)를 뒤로 옮겨 5턴씩 확장하며,
    /// anchor는 절대 id라 새 턴이 스트리밍돼도 펼친 히스토리는 유지된다.
    /// 정책은 `PickyConversationHistoryWindowPolicy` 참조.
    var visibleMessages: [PickySessionMessage] { visibleMessages(of: orderedMessages) }

    private func visibleMessages(of messages: [PickySessionMessage]) -> [PickySessionMessage] {
        guard let start = PickyConversationHistoryWindowPolicy.visibleStartIndex(
            messages: messages,
            expandedAnchorID: expandedHistoryAnchorID
        ) else {
            return messages
        }
        return Array(messages[start...])
    }

    /// The mounted list reads registry membership by `orderedMessageIDs`, then
    /// resolves each stable leaf store. A streaming replacement therefore keeps
    /// every row ID stable and only changes the replaced leaf's value revision.
    private var orderedMessages: [PickySessionMessage] {
        let messages: [PickySessionMessage]
        if let conversationStore {
            messages = conversationStore.orderedMessageIDs.compactMap { messageID in
                guard case .loaded(let message) = conversationStore.messageStore(id: messageID).messageState else {
                    return nil
                }
                return message
            }
        } else {
            messages = session.messages
        }
        return messages.filter { PickyConversationMessageVisibility.isVisible($0) }
    }

    var hiddenHistoryCount: Int {
        max(0, orderedMessages.count - visibleMessages.count)
    }

    /// Top-of-list marker. Once shown (see `PickyConversationHistoryWindowPolicy
    /// .showsTopMarker`) its row stays reserved while `hiddenTurns` flips between
    /// zero and positive (load-more, new turns crossing the window, a compaction
    /// rewrite); rendering the pill only in one of those states made it pop into
    /// existence at that moment and shifted the whole list down.
    @ViewBuilder
    private func historyTopMarker(hiddenTurns: Int, groups: [PickyTurnGroup]) -> some View {
        if hiddenTurns > 0 {
            loadMoreHistoryButton(hiddenTurns: hiddenTurns, groups: groups)
        } else {
            historyPillLabel(systemImage: "flag", text: L10n.t("hud.conversation.historyStart"))
                .frame(maxWidth: .infinity, alignment: .center)
                .padding(.bottom, 4)
                .accessibilityAddTraits(.isStaticText)
        }
    }

    /// Shared chrome for both top markers. Metrics must stay identical between
    /// the two states or swapping them reintroduces the layout shift. Only the
    /// actionable variant gets the capsule fill so the static marker does not
    /// advertise a tap target it does not have.
    private func historyPillLabel(systemImage: String, text: String, actionable: Bool = false) -> some View {
        HStack(spacing: 5) {
            Image(systemName: systemImage)
                .pickyFont(size: 8.5, weight: .semibold)
            Text(text)
                .font(PickyHUDTypography.statusMedium)
        }
        .foregroundColor(DS.Colors.textTertiary)
        .padding(.horizontal, 9)
        .padding(.vertical, 4)
        .background(Capsule().fill(actionable ? DS.Colors.surface2.opacity(0.55) : .clear))
        .overlay(Capsule().stroke(DS.Colors.borderSubtle.opacity(actionable ? 0.55 : 0), lineWidth: 0.5))
    }

    private func loadMoreHistoryButton(hiddenTurns: Int, groups: [PickyTurnGroup]) -> some View {
        let nextLoad = PickyConversationHistoryWindowPolicy.nextLoad(
            messages: orderedMessages,
            expandedAnchorID: expandedHistoryAnchorID
        ) ?? .turns(count: hiddenTurns, hidden: hiddenTurns)
        return Button(action: {
            // A window cut inside a turn starts with a slice that has no
            // request and shares the fixed pre-turn id with whatever is loaded
            // above it, so its first message is the row that has to stay put.
            let previousTopGroupID = groups.first.flatMap { group in
                group.hasUserMessage
                    ? group.id
                    : PickyTurnBodyPolicy.visibleBodyMessages(group.bodyMessages).first?.id ?? group.id
            }
            // Prepend + scroll-target in one transaction so the previously-top
            // turn stays anchored within the same layout commit (no flicker).
            withTransaction(Transaction(animation: nil)) {
                historyScrollTargetID = previousTopGroupID
                expandedHistoryAnchorID = PickyConversationHistoryWindowPolicy.anchorIDAfterLoadingMore(
                    messages: orderedMessages,
                    expandedAnchorID: expandedHistoryAnchorID
                )
            }
            // Clear the one-shot target after the repositioning commit. Two
            // hops so the clear cannot coalesce into the same commit.
            DispatchQueue.main.async {
                DispatchQueue.main.async { historyScrollTargetID = nil }
            }
        }) {
            historyPillLabel(
                systemImage: "clock.arrow.circlepath",
                text: Self.loadMoreHistoryTitle(nextLoad),
                actionable: true
            )
        }
        .buttonStyle(.plain)
        .frame(maxWidth: .infinity, alignment: .center)
        .padding(.bottom, 4)
        .help(L10n.t("hud.conversation.loadMoreTurns.help"))
    }

    static func loadMoreHistoryTitle(_ load: PickyConversationHistoryWindowPolicy.LoadMore) -> String {
        switch load {
        case .turns(let count, let hidden):
            return L10n.t("hud.conversation.loadMoreTurns", Int64(count), Int64(hidden))
        case .messages(let count):
            return L10n.t("hud.conversation.loadMoreMessages", Int64(count))
        }
    }

    /// Day separator whenever a turn starts on a different calendar day than the
    /// previous one ended, and before the first visible turn when
    /// `PickyConversationDateDividerPolicy.showsLeadingDivider` allows it.
    private func dateDividerTitle(before index: Int, groups: [PickyTurnGroup], topMarkerShown: Bool) -> String? {
        guard let current = groups[index].userMessage?.createdAt ?? groups[index].bodyMessages.first?.createdAt else {
            return nil
        }
        if index == 0 {
            let last = groups.last.flatMap { $0.bodyMessages.last?.createdAt ?? $0.userMessage?.createdAt } ?? current
            guard PickyConversationDateDividerPolicy.showsLeadingDivider(
                firstDate: current,
                lastDate: last,
                topMarkerShown: topMarkerShown
            ) else { return nil }
        }
        if index > 0,
           let previous = groups[index - 1].bodyMessages.last?.createdAt ?? groups[index - 1].userMessage?.createdAt,
           Calendar.current.isDate(previous, inSameDayAs: current) {
            return nil
        }
        return PickyConversationDateDividerPolicy.title(for: current)
    }

    /// Where reading resumes when the card opens, from the stored position.
    /// Only consulted until the opening position is resolved.
    private var openingReadingAnchorCandidate: String? {
        PickyConversationScrollPolicy.openingReadingAnchorID(
            in: orderedMessages,
            lastReadMessageID: viewModel.conversationLastReadMessageID(sessionID: session.id)
        )
    }

    /// The first frames sit at the end (`pickyInitialBottomScrollAnchor`)
    /// before the scroll to the unread message runs. Hidden from the first
    /// body evaluation, which comes before `.task` resolves the opening.
    private var concealsTranscriptUntilOpeningAnchor: Bool {
        hasResolvedOpeningPosition ? isSettlingOpeningAnchor : openingReadingAnchorCandidate != nil
    }

    private func finishOpeningAnchor() {
        guard isSettlingOpeningAnchor else { return }
        isSettlingOpeningAnchor = false
        openingRevealFallbackTask?.cancel()
        openingRevealFallbackTask = nil
    }

    /// Never leave the transcript invisible: if the scroll cannot land (the
    /// row vanished, layout never settles), show it where it is.
    private func scheduleOpeningRevealFallback() {
        openingRevealFallbackTask?.cancel()
        openingRevealFallbackTask = Task { @MainActor in
            try? await Task.sleep(nanoseconds: PickyConversationScrollPolicy.openingRevealFallbackNanoseconds)
            guard !Task.isCancelled, isSettlingOpeningAnchor else { return }
            // Give up on the anchor too: a pin still waiting for it would
            // ignore the reader's scrolling.
            setReadingAnchor(nil)
            isAwaitingProgrammaticBottomPin = false
            finishOpeningAnchor()
        }
    }

    /// The previous anchor's measurement must not describe the new one, or a
    /// stale top at 0 would read as "already landed" before the scroll runs.
    private func setReadingAnchor(_ messageID: String?) {
        guard messageID != readingAnchorID else { return }
        readingAnchorID = messageID
        readingAnchorTopY = nil
    }

    /// Brings the reader back to where unread content starts: the top of the
    /// newest message that arrived while they were away, or the end when
    /// nothing new arrived. A short unread tail still ends at the bottom.
    private func jumpToLatest(proxy: ScrollViewProxy) {
        setReadingAnchor(PickyConversationScrollPolicy.jumpToLatestAnchorID(
            unreadAnchorID: unreadAnchorID,
            unreadAnchorTopY: unreadAnchorTopY
        ))
        unreadAnchorID = nil
        isPinnedToBottom = true
        isHoldingAtReadingAnchor = false
        hasUnreadContentSinceUnpinning = false
        scrollToBottom(proxy: proxy, animated: PickyConversationScrollPolicy.shouldAnimateScroll(hasAppeared: hasAppeared))
    }

    private func jumpToLatestButton(
        _ action: PickyConversationScrollPolicy.LatestAction,
        proxy: ScrollViewProxy
    ) -> some View {
        let isRunningBelow = action == .runningBelow
        return Button(action: {
            jumpToLatest(proxy: proxy)
        }) {
            Label(
                L10n.t(isRunningBelow ? "hud.liveStep.runningBelowLatest" : "hud.conversation.jumpToLatest"),
                systemImage: "arrow.down"
            )
                .font(PickyHUDTypography.statusSemibold)
                .foregroundColor(DS.Colors.accentText)
                .padding(.horizontal, 9)
                .padding(.vertical, 5)
                .background(Capsule().fill(DS.Colors.surface2.opacity(0.96)))
                .overlay(Capsule().stroke(DS.Colors.borderSubtle, lineWidth: 0.5))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(L10n.t(isRunningBelow
            ? "hud.liveStep.runningBelowLatest.accessibilityLabel"
            : "hud.conversation.jumpToLatest.accessibilityLabel"))
        .help(L10n.t(isRunningBelow ? "hud.liveStep.runningBelowLatest.help" : "hud.conversation.jumpToLatest.help"))
    }

    private func updatePinnedStateFromViewportGeometry(proxy: ScrollViewProxy? = nil) {
        guard scrollViewportHeight > 0, bottomAnchorMaxY.isFinite else { return }

        let isAnchorPinned = PickyConversationScrollPolicy.isBottomAnchorPinned(
            maxY: bottomAnchorMaxY,
            viewportHeight: scrollViewportHeight
        )
        if let proxy, PickyConversationScrollPolicy.correctsReadingAnchorOvershoot(
            isAwaitingProgrammaticPin: isAwaitingProgrammaticBottomPin,
            hasReadingAnchor: readingAnchorID != nil,
            readingAnchorTopY: readingAnchorTopY,
            isAnchorPinned: isAnchorPinned,
            readerScrolledSinceLanding: isUserScrolling || readerScrolledSince(programmaticScrollRequestedAt)
        ) {
            correctReadingAnchorOvershoot(proxy: proxy)
        }

        switch PickyConversationScrollPolicy.pinGeometryOutcome(
            isAnchorPinned: isAnchorPinned,
            wasPinned: isPinnedToBottom,
            isAwaitingProgrammaticPin: isAwaitingProgrammaticBottomPin,
            contentTopShift: pinnedContentTopY.map { contentTopY - $0 },
            hasReadingAnchor: readingAnchorID != nil,
            readingAnchorTopY: readingAnchorID == nil ? nil : readingAnchorTopY,
            isHoldingAtReadingAnchor: isHoldingAtReadingAnchor,
            isSettlingProgrammaticScroll: PickyConversationScrollPolicy.isSettlingProgrammaticScroll(
                requestedAt: programmaticScrollRequestedAt,
                isUserScrolling: isUserScrolling,
                lastUserScrollEndedAt: lastUserScrollEndedAt,
                now: Date()
            )
        ) {
        case .pinned:
            let completedProgrammaticBottomPin = isAwaitingProgrammaticBottomPin
            isPinnedToBottom = true
            isHoldingAtReadingAnchor = false
            finishOpeningAnchor()
            // The end is on screen, so everything up to the last laid-out
            // message has been shown.
            if hasResolvedOpeningPosition, let laidOutLastMessageID {
                viewModel.markConversationRead(throughMessageID: laidOutLastMessageID, sessionID: session.id)
            }
            hasUnreadContentSinceUnpinning = false
            unreadAnchorID = nil
            isAwaitingProgrammaticBottomPin = false
            pinnedContentTopY = contentTopY
            if readingAnchorID != nil,
               !PickyConversationScrollPolicy.keepsReadingAnchorWhilePinned(anchorTopY: readingAnchorTopY) {
                // The reader scrolled past the anchor's start on their own;
                // following it now would pull them back up.
                setReadingAnchor(nil)
            }
            if PickyConversationScrollPolicy.shouldReportInitialBottomPinReady(
                completedProgrammaticBottomPin: completedProgrammaticBottomPin,
                hasReported: hasReportedInitialBottomPinReady
            ) {
                hasReportedInitialBottomPinReady = true
                onInitialBottomPinReady()
            }
        case .followGrowth:
            // The transcript grew under a pinned reader (a presence row, a
            // status-driven row, a taller composer) without a trigger that
            // would scroll. Follow it instead of reporting "unpinned", which
            // would flash the "running below" pill above the list and shift it.
            if let proxy {
                scrollToBottom(proxy: proxy, animated: PickyConversationScrollPolicy.shouldAnimateScroll(hasAppeared: hasAppeared))
            }
        case .reachedReadingAnchor:
            // The new message fills the viewport from its first line. Stop
            // following so the reader can read down at their own pace.
            let completedProgrammaticPin = isAwaitingProgrammaticBottomPin
            isPinnedToBottom = false
            isHoldingAtReadingAnchor = true
            isAwaitingProgrammaticBottomPin = false
            finishOpeningAnchor()
            if PickyConversationScrollPolicy.shouldReportInitialBottomPinReady(
                completedProgrammaticBottomPin: completedProgrammaticPin,
                hasReported: hasReportedInitialBottomPinReady
            ) {
                hasReportedInitialBottomPinReady = true
                onInitialBottomPinReady()
            }
        case .unpinned:
            isPinnedToBottom = false
            isHoldingAtReadingAnchor = false
        case .unchanged:
            break
        }
    }

    private func handleNavigationRequest(_ request: PickyConversationNavigationRequest, proxy: ScrollViewProxy) {
        guard request.target != .none else { return }
        activeNavigationRequestToken = request.token

        switch request.target {
        case .none:
            return
        case .latest:
            pendingNavigationRequest = nil
            focusedQuestionMessageID = nil
            jumpToLatest(proxy: proxy)
        case let .question(requestID):
            guard let messageID = PickyConversationLiveStepNavigationPolicy.questionMessageID(
                messages: orderedMessages,
                requestID: requestID
            ) else {
                // Runtime publishes waiting/request metadata before its canonical
                // journal message. Retain the token and retry when membership changes.
                pendingNavigationRequest = request
                return
            }
            pendingNavigationRequest = nil
            if !visibleMessages.contains(where: { $0.id == messageID }) {
                expandedHistoryAnchorID = questionTurnAnchorID(for: messageID)
            }
            focusedQuestionMessageID = messageID
            questionFocusRequestID &+= 1
            let requestToken = request.token
            // If navigation revealed an older turn, let the history anchor commit
            // before scrolling. Each hop revalidates the token so a newer Latest
            // or question request cannot be overwritten by this delayed effect.
            DispatchQueue.main.async {
                guard PickyConversationLiveStepNavigationPolicy.isCurrent(
                    requestToken: requestToken,
                    activeToken: activeNavigationRequestToken
                ) else { return }
                DispatchQueue.main.async {
                    guard PickyConversationLiveStepNavigationPolicy.isCurrent(
                        requestToken: requestToken,
                        activeToken: activeNavigationRequestToken
                    ) else { return }
                    withAnimation(PickyConversationScrollPolicy.liveUpdateAnimation) {
                        proxy.scrollTo(messageID, anchor: .center)
                    }
                }
            }
        }
    }

    /// Freezes the shown window before the next turn can trim it. Runs after
    /// each message change; the anchor matches what is already rendered, so
    /// setting it does not move any row.
    private func pinHistoryWindow() {
        let pinned = PickyConversationHistoryWindowPolicy.pinnedAnchorID(
            messages: orderedMessages,
            currentAnchorID: expandedHistoryAnchorID
        )
        if pinned != expandedHistoryAnchorID {
            expandedHistoryAnchorID = pinned
        }
    }

    private func consumeQuestionFocus(messageID: String, focusRequestID: Int) {
        guard focusedQuestionMessageID == messageID,
              questionFocusRequestID == focusRequestID
        else { return }
        focusedQuestionMessageID = nil
    }

    private func questionTurnAnchorID(for messageID: String) -> String? {
        guard let messageIndex = orderedMessages.firstIndex(where: { $0.id == messageID }) else { return nil }
        return orderedMessages[..<messageIndex].last(where: {
            $0.kind == .userText || $0.kind == .commandReceipt
        })?.id
    }

    private func readerScrolledSince(_ date: Date?) -> Bool {
        guard let date, let lastUserScrollEndedAt else { return false }
        return lastUserScrollEndedAt > date
    }

    /// Lands on the reading anchor again, without animation, after something
    /// outside this view carried the list past it. At most one correction is
    /// queued; it reads the anchor when it runs.
    private func correctReadingAnchorOvershoot(proxy: ScrollViewProxy) {
        guard !hasPendingReadingAnchorCorrection else { return }
        hasPendingReadingAnchorCorrection = true
        PickyPerf.event("conversation_reading_anchor_overshoot_corrected")
        DispatchQueue.main.async {
            hasPendingReadingAnchorCorrection = false
            guard isAwaitingProgrammaticBottomPin, let anchorID = readingAnchorID else { return }
            var transaction = Transaction(animation: nil)
            transaction.disablesAnimations = true
            withTransaction(transaction) {
                proxy.scrollTo(Self.readingAnchorLeadID(anchorID), anchor: .top)
            }
        }
    }

    /// Follows the active end of the transcript. With a reading anchor the
    /// target is that message's top; `ScrollView` clamps the offset, so a
    /// message shorter than the space below it still ends at the bottom.
    private func scrollToBottom(proxy: ScrollViewProxy, animated: Bool) {
        isAwaitingProgrammaticBottomPin = true
        programmaticScrollRequestedAt = Date()
        scheduleBottomLandingCheck(proxy: proxy)
        if animated {
            PickyPerf.event("conversation_scroll_to_bottom_animated")
        } else {
            PickyPerf.event("conversation_scroll_to_bottom_instant")
        }
        // A short transcript can already be bottom-pinned before the deferred
        // scroll executes. Re-check the stored geometry after arming the pin so
        // that path reports readiness without waiting for a preference change.
        updatePinnedStateFromViewportGeometry()
        DispatchQueue.main.async {
            // Read the anchor when the scroll runs, not when it was requested:
            // a geometry callback can request it before the trigger change that
            // names the new anchor has been applied.
            let target: (id: String, anchor: UnitPoint) = readingAnchorID.map { (Self.readingAnchorLeadID($0), .top) }
                ?? (Self.bottomAnchorID, .bottom)
            if animated {
                // Completion-tracked so each programmatic scroll is its own animation. SwiftUI still re-resolves an
                // animated scroll's target when its transaction finishes, which can land after the next update;
                // `correctReadingAnchorOvershoot` handles the slide to the end that this causes.
                withAnimation(PickyConversationScrollPolicy.liveUpdateAnimation, completionCriteria: .logicallyComplete) {
                    PickyPerf.interval("conversation_scroll_proxy_scroll_to") {
                        proxy.scrollTo(target.id, anchor: target.anchor)
                    }
                } completion: {}
            } else {
                // First hover can inherit the HUD reveal transaction. Force the
                // initial bottom pin to be instantaneous so the user never sees
                // the list animate from its top/pre-measure content offset.
                var transaction = Transaction(animation: nil)
                transaction.disablesAnimations = true
                withTransaction(transaction) {
                    PickyPerf.interval("conversation_scroll_proxy_scroll_to") {
                        proxy.scrollTo(target.id, anchor: target.anchor)
                    }
                }
            }
        }
    }

    /// After the last scroll settles, closes a shortfall the pin threshold accepted.
    private func scheduleBottomLandingCheck(proxy: ScrollViewProxy) {
        bottomLandingCheckTask?.cancel()
        bottomLandingCheckTask = Task { @MainActor in
            try? await Task.sleep(for: .seconds(PickyConversationScrollPolicy.programmaticScrollSettleInterval))
            guard !Task.isCancelled, PickyConversationScrollPolicy.correctsBottomLandingShortfall(
                anchorMaxY: bottomAnchorMaxY, viewportHeight: scrollViewportHeight,
                isFollowingEnd: isPinnedToBottom || isAwaitingProgrammaticBottomPin, hasReadingAnchor: readingAnchorID != nil,
                readerScrolledSinceRequest: isUserScrolling || readerScrolledSince(programmaticScrollRequestedAt)) else { return }
            var transaction = Transaction(animation: nil)
            transaction.disablesAnimations = true
            withTransaction(transaction) { proxy.scrollTo(Self.bottomAnchorID, anchor: .bottom) }
        }
    }

    private func scheduleQuestionCollapseScrollToBottom(proxy: ScrollViewProxy) {
        delayedQuestionCollapseScrollTask?.cancel()
        delayedQuestionCollapseScrollTask = Task { @MainActor in
            try? await Task.sleep(nanoseconds: PickyConversationScrollPolicy.questionCollapseRepinDelayNanoseconds)
            guard !Task.isCancelled else { return }
            scrollToBottom(proxy: proxy, animated: false)
        }
    }

    private static let bottomAnchorID = "__picky_conversation_bottom_anchor__"
    private static func readingAnchorLeadID(_ messageID: String) -> String {
        "__picky_reading_anchor_lead__\(messageID)"
    }
    private static let scrollCoordinateSpace = "PickyConversationScrollViewport"
}

/// The only bubble value reader in the registry-backed render path. The
/// enclosing turn's identity comes from its leading message ID, while this
/// stable store observes the leaf value. Replacing a streamed message with the
/// same ID therefore preserves both its group and sibling bubble identities.
@MainActor
private struct PickyConversationMessageLeafView<Content: View>: View, Equatable {
    let messageStore: PickyMessageStore
    /// These presentation inputs are computed by the parent from session-scoped
    /// state. They must participate in equality: a new agent reply makes the
    /// preceding reply compact, and holding Command toggles the latest reply's
    /// shortcut badge even when neither stable message value changes.
    let isLatestAgentResponse: Bool
    let rendersFullAgentResponse: Bool
    let isLatestResponseShortcutHintVisible: Bool
    /// Subagent run updates and a turn's summed activity chip live outside the
    /// message store, so their projected values must participate in leaf equality
    /// instead of being trapped inside an otherwise-equal content closure.
    let subagentPresentation: PickySubagentInvocationPresentation?
    let activityChip: PickyActivityChip?
    let onBodyEvaluation: (PickyActivityChip?) -> Void // Receives the chip handed to `content`.
    @ViewBuilder let content: (PickySessionMessage, Bool, Bool, Bool, PickySubagentInvocationPresentation?, PickyActivityChip?) -> Content

    static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.messageStore.messageID == rhs.messageStore.messageID
            && lhs.isLatestAgentResponse == rhs.isLatestAgentResponse
            && lhs.rendersFullAgentResponse == rhs.rendersFullAgentResponse
            && lhs.isLatestResponseShortcutHintVisible == rhs.isLatestResponseShortcutHintVisible
            && lhs.subagentPresentation == rhs.subagentPresentation
            && lhs.activityChip == rhs.activityChip
    }

    var body: some View {
        let _ = onBodyEvaluation(activityChip)
        if case .loaded(let message) = messageStore.messageState {
            content(
                message,
                isLatestAgentResponse,
                rendersFullAgentResponse,
                isLatestResponseShortcutHintVisible,
                subagentPresentation,
                activityChip
            )
        }
    }
}
