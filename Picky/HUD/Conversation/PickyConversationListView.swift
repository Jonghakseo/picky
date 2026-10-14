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
    let viewModel: any PickySessionCommands
    var isCommandShortcutHintVisible = false
    /// Test-only observation hook with a no-op production default. It counts
    /// actual SwiftUI body evaluations when the view is mounted in NSHostingView.
    var onBodyEvaluation: () -> Void = { }
    /// Test-only leaf hook. It verifies that a same-ID streaming replacement
    /// wakes its own stable store and not a sibling bubble.
    var onMessageLeafBodyEvaluation: (String, Bool, Bool) -> Void = { _, _, _ in }

    init(
        session: PickyConversationSessionCard,
        viewModel: any PickySessionCommands,
        conversationStore: PickyConversationStore? = nil,
        isCommandShortcutHintVisible: Bool = false,
        fillsAvailableHeight: Bool = false,
        hasProgressOverlay: Bool = false,
        navigationRequest: PickyConversationNavigationRequest = .init(),
        suppressesInternalLatestAction: Bool = false,
        onViewportStateChanged: @escaping (PickyConversationViewportState) -> Void = { _ in },
        onViewportHeightChanged: ((CGFloat) -> Void)? = nil,
        onInitialBottomPinReady: @escaping () -> Void = { },
        onBodyEvaluation: @escaping () -> Void = { },
        onMessageLeafBodyEvaluation: @escaping (String, Bool, Bool) -> Void = { _, _, _ in }
    ) {
        self.session = session
        self.viewModel = viewModel
        self.conversationStore = conversationStore
        self.isCommandShortcutHintVisible = isCommandShortcutHintVisible
        self.fillsAvailableHeight = fillsAvailableHeight
        self.hasProgressOverlay = hasProgressOverlay
        self.navigationRequest = navigationRequest
        self.suppressesInternalLatestAction = suppressesInternalLatestAction
        self.onViewportStateChanged = onViewportStateChanged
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
    var suppressesInternalLatestAction = false
    var onViewportStateChanged: (PickyConversationViewportState) -> Void = { _ in }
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
    @State private var delayedQuestionCollapseScrollTask: Task<Void, Never>?
    /// Oldest visible `userText` message id. Pinned to the default window's
    /// first turn when the Pickle opens and moved back by "load earlier turns".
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
        ScrollViewReader { proxy in
            ZStack {
                ScrollView(.vertical, showsIndicators: false) {
                    // Eager VStack instead of LazyVStack: `visibleMessages` already
                    // trims to the last five user turns (older history loads in
                    // five-turn steps via the pill below), so the row
                    // count is bounded and laziness gains little. Lazy materialization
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
                        historyTopMarker(hiddenTurns: hiddenTurns, groups: groups)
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
                                if let dividerTitle = dateDividerTitle(before: index, groups: groups) {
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
                                value: PickyConversationContentEdges(topY: frame.minY, bottomY: frame.maxY)
                            )
                        }
                    }
                    .padding(.vertical, 2)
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
            .overlay(alignment: .bottomTrailing) {
                if !suppressesInternalLatestAction,
                   PickyConversationScrollPolicy.shouldShowJumpToLatest(
                    isPinnedToBottom: isPinnedToBottom,
                    hasUnreadContent: hasUnreadContentSinceUnpinning
                ) {
                    jumpToLatestButton(proxy: proxy)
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
                bottomAnchorMaxY = edges.bottomY
                contentTopY = edges.topY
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
                hasReportedInitialBottomPinReady = false
                // Session changes always start at the most recent content. VStack is
                // eager, so the bottom sentinel is in the view tree by this point.
                if PickyConversationScrollPolicy.shouldAutoScroll(
                    from: nil,
                    to: bottomScrollTrigger,
                    isPinnedToBottom: isPinnedToBottom
                ) {
                    isPinnedToBottom = true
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
            .onChange(of: isPinnedToBottom) { _, _ in reportViewportState() }
            .onChange(of: hasUnreadContentSinceUnpinning) { _, _ in reportViewportState() }
            .onAppear { reportViewportState() }
            .onChange(of: bottomScrollTrigger) { oldValue, newValue in
                PickyPerf.event("conversation_bottom_scroll_trigger_changed")
                pinHistoryWindow()
                let shouldAutoScroll = PickyConversationScrollPolicy.shouldAutoScroll(
                    from: oldValue,
                    to: newValue,
                    isPinnedToBottom: isPinnedToBottom
                )

                if shouldAutoScroll {
                    // Local submissions and question completion deliberately return
                    // the user to the active end of the conversation. Mark this
                    // before the deferred ScrollViewProxy action so the jump pill
                    // does not flash while the sentinel comes back into view.
                    isPinnedToBottom = true
                    hasUnreadContentSinceUnpinning = false
                    scrollToBottom(proxy: proxy, animated: PickyConversationScrollPolicy.shouldAnimateScroll(hasAppeared: hasAppeared))
                    if PickyConversationScrollPolicy.shouldRepinAfterQuestionCollapse(from: oldValue, to: newValue) {
                        scheduleQuestionCollapseScrollToBottom(proxy: proxy)
                    }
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

    /// `visibleMessages` 를 turn boundary(=`userText`) 기준으로 그룹화한 결과.
    /// 마지막 그룹은 session 이 active 상태일 때 자동 expanded(`isCurrent = true`).
    /// `session.activitySummary` 는 현재 턴의 라이브 누적 카운트 (agentd가
    /// turn commit 시점에만 agentActivity 메시지로 flush). active turn header가
    /// "N tools"를 실시간으로 입데이트하도록 넘겨줌.
    var turnGroups: [PickyTurnGroup] {
        PickyTurnGrouper.groups(
            from: visibleMessages,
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
                onOpenActiveToolHistory: group.isCurrent ? { [weak viewModel] in
                    viewModel?.openToolHistoryForCurrentTurn(sessionID: session.id)
                } : nil
            ) { message in
                messageLeafView(message, in: group)
                    .id(message.id)
            }
            // Auto-compaction bubbles and the pending extension-ui question live
            // outside the chapter so they stay visible whether it is collapsed
            // or expanded — see `PickyTurnGrouper.groups`.
            ForEach(group.trailingMessages, id: \.id) { message in
                messageLeafView(message, in: group)
                    .id(message.id)
            }
        } else {
            // Pre-turn slice: messages that arrived before the first user_text
            // (e.g., session bootstrap notes). Render flat without chapter chrome.
            ForEach(PickyTurnBodyPolicy.visibleBodyMessages(group.bodyMessages), id: \.id) { message in
                messageLeafView(message, in: group)
                    .id(message.id)
            }
            ForEach(group.trailingMessages, id: \.id) { message in
                messageLeafView(message, in: group)
                    .id(message.id)
            }
        }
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
                onBodyEvaluation: {
                    onMessageLeafBodyEvaluation(
                        message.id,
                        latestAgentResponse,
                        latestResponseShortcutHintVisible
                    )
                }
            ) { currentMessage, isLatestAgentResponse, rendersFullAgentResponse, isLatestResponseShortcutHintVisible, subagentPresentation in
                messageView(
                    currentMessage,
                    in: group,
                    latestAgentResponseOverride: isLatestAgentResponse,
                    rendersFullAgentResponseOverride: rendersFullAgentResponse,
                    latestResponseShortcutHintVisibleOverride: isLatestResponseShortcutHintVisible,
                    subagentPresentationOverride: subagentPresentation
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
        subagentPresentationOverride: PickySubagentInvocationPresentation? = nil
    ) -> some View {
        switch PickyConversationBubbleKind(message: message) {
        case .userText, .commandReceipt:
            VStack(alignment: .trailing, spacing: 4) {
                PickyReportSidePanelMarker(sessionID: session.id, messageID: message.id)
                PickyUserBubbleView(
                    message: message,
                    onOpenAsReport: openMessageReportAction(for: message),
                    onCopyText: { viewModel.copyMessageText($0) },
                    onEditText: { viewModel.replaceComposerDraftText($0, sessionID: session.id) },
                    timestamp: .sent(at: message.createdAt)
                )
            }
            .frame(maxWidth: .infinity, alignment: .trailing)
        case .agentText:
            VStack(alignment: .leading, spacing: 4) {
                PickyReportSidePanelMarker(sessionID: session.id, messageID: message.id)
                agentTextBubble(
                    message,
                    in: group,
                    latestAgentResponseOverride: latestAgentResponseOverride,
                    rendersFullAgentResponseOverride: rendersFullAgentResponseOverride,
                    latestResponseShortcutHintVisibleOverride: latestResponseShortcutHintVisibleOverride
                )
            }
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
                    request: request,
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
                onConnectAccount: connectAccountAction(for: message)
            )
        case .activitySummary:
            // Every agentActivity message renders as the compact aggregate
            // chip regardless of turn state. "What's running right now" is
            // surfaced separately by the active-tool indicator pinned to the
            // current turn's body — see `PickyTurnCardView.expandedBody`.
            if let snapshot = message.activitySnapshot {
                PickyActivitySummaryView(
                    summary: snapshot,
                    elapsedSeconds: PickyActivityDurationFormat.elapsedSeconds(
                        from: group.userMessage?.createdAt,
                        to: message.createdAt
                    ),
                    onTap: { openToolHistory(forAgentActivityID: message.id) }
                )
            }
        case .hiddenActivity:
            EmptyView()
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
            onCopyText: { viewModel.copyMessageText($0) },
            timestamp: .sent(at: message.createdAt),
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
        guard session.status == .failed else { return nil }
        guard message.id == orderedMessages.last(where: { $0.kind == .agentError })?.id else { return nil }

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

    /// A refused sign-in also offers the connected accounts, on the same latest
    /// error that offers Retry, so the user can connect before trying again.
    private func connectAccountAction(for message: PickySessionMessage) -> (() -> Void)? {
        guard message.presentation?.code == .providerAuthRequired,
              session.status == .failed,
              message.id == orderedMessages.last(where: { $0.kind == .agentError })?.id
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
        return PickyComposerOptimisticMessageVisibility.visible(
            optimisticMessages,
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

    private var visibleQueuedFollowUps: [PickyQueueItem] {
        visibleQueue.followUps
    }

    private var visibleQueuedSteers: [PickyQueueItem] {
        visibleQueue.steers
    }

    /// 카드 안에는 기본적으로 마지막 5개 user turn부터 끝까지 노출.
    /// "이전 턴 더 보기" 버튼이 anchor(user_text id)를 뒤로 옮겨 5턴씩 확장하며,
    /// anchor는 절대 id라 새 턴이 스트리밍돼도 펼친 히스토리는 유지된다.
    /// 정책은 `PickyConversationHistoryWindowPolicy` 참조.
    var visibleMessages: [PickySessionMessage] {
        let messages = orderedMessages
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
        return messages.filter(PickyConversationBackgroundWorkVisibility.isVisible)
    }

    var hiddenHistoryCount: Int {
        max(0, orderedMessages.count - visibleMessages.count)
    }

    /// Top-of-list marker, always rendered so its row height is reserved from the
    /// first layout pass. `hiddenTurns` flips between zero and positive while the
    /// card is open (load-more, new turns crossing the window, a compaction
    /// rewrite), and rendering the pill only in one of those states made it pop
    /// into existence at that moment and shifted the whole list down.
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
        Button(action: {
            let previousTopGroupID = groups.first?.id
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
                text: L10n.t(
                    "hud.conversation.loadMoreTurns",
                    Int64(min(PickyConversationHistoryWindowPolicy.loadMoreTurnStep, hiddenTurns)),
                    Int64(hiddenTurns)
                ),
                actionable: true
            )
        }
        .buttonStyle(.plain)
        .frame(maxWidth: .infinity, alignment: .center)
        .padding(.bottom, 4)
        .help(L10n.t("hud.conversation.loadMoreTurns.help"))
    }

    /// Day separator before the first visible turn and whenever a turn starts
    /// on a different calendar day than the previous one ended.
    private func dateDividerTitle(before index: Int, groups: [PickyTurnGroup]) -> String? {
        guard let current = groups[index].userMessage?.createdAt ?? groups[index].bodyMessages.first?.createdAt else {
            return nil
        }
        if index > 0,
           let previous = groups[index - 1].bodyMessages.last?.createdAt ?? groups[index - 1].userMessage?.createdAt,
           Calendar.current.isDate(previous, inSameDayAs: current) {
            return nil
        }
        return PickyConversationDateDividerPolicy.title(for: current)
    }

    private func jumpToLatestButton(proxy: ScrollViewProxy) -> some View {
        Button(action: {
            isPinnedToBottom = true
            hasUnreadContentSinceUnpinning = false
            scrollToBottom(proxy: proxy, animated: PickyConversationScrollPolicy.shouldAnimateScroll(hasAppeared: hasAppeared))
        }) {
            Label(L10n.t("hud.conversation.jumpToLatest"), systemImage: "arrow.down")
                .font(PickyHUDTypography.statusSemibold)
                .foregroundColor(DS.Colors.accentText)
                .padding(.horizontal, 9)
                .padding(.vertical, 5)
                .background(Capsule().fill(DS.Colors.surface2.opacity(0.96)))
                .overlay(Capsule().stroke(DS.Colors.borderSubtle, lineWidth: 0.5))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(L10n.t("hud.conversation.jumpToLatest.accessibilityLabel"))
        .help(L10n.t("hud.conversation.jumpToLatest.help"))
    }

    private func updatePinnedStateFromViewportGeometry(proxy: ScrollViewProxy? = nil) {
        guard scrollViewportHeight > 0, bottomAnchorMaxY.isFinite else { return }

        switch PickyConversationScrollPolicy.pinGeometryOutcome(
            isAnchorPinned: PickyConversationScrollPolicy.isBottomAnchorPinned(
                maxY: bottomAnchorMaxY,
                viewportHeight: scrollViewportHeight
            ),
            wasPinned: isPinnedToBottom,
            isAwaitingProgrammaticPin: isAwaitingProgrammaticBottomPin,
            contentTopShift: pinnedContentTopY.map { contentTopY - $0 }
        ) {
        case .pinned:
            let completedProgrammaticBottomPin = isAwaitingProgrammaticBottomPin
            isPinnedToBottom = true
            hasUnreadContentSinceUnpinning = false
            isAwaitingProgrammaticBottomPin = false
            pinnedContentTopY = contentTopY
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
        case .unpinned:
            isPinnedToBottom = false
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
            isPinnedToBottom = true
            hasUnreadContentSinceUnpinning = false
            scrollToBottom(proxy: proxy, animated: PickyConversationScrollPolicy.shouldAnimateScroll(hasAppeared: hasAppeared))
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

    private func reportViewportState() {
        onViewportStateChanged(PickyConversationViewportState(
            isPinnedToBottom: isPinnedToBottom,
            hasUnreadContent: hasUnreadContentSinceUnpinning
        ))
    }

    private func scrollToBottom(proxy: ScrollViewProxy, animated: Bool) {
        isAwaitingProgrammaticBottomPin = true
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
            if animated {
                withAnimation(PickyConversationScrollPolicy.liveUpdateAnimation) {
                    PickyPerf.interval("conversation_scroll_proxy_scroll_to") {
                        proxy.scrollTo(Self.bottomAnchorID, anchor: .bottom)
                    }
                }
            } else {
                // First hover can inherit the HUD reveal transaction. Force the
                // initial bottom pin to be instantaneous so the user never sees
                // the list animate from its top/pre-measure content offset.
                var transaction = Transaction(animation: nil)
                transaction.disablesAnimations = true
                withTransaction(transaction) {
                    PickyPerf.interval("conversation_scroll_proxy_scroll_to") {
                        proxy.scrollTo(Self.bottomAnchorID, anchor: .bottom)
                    }
                }
            }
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
    private static let scrollCoordinateSpace = "PickyConversationScrollViewport"
}

private struct PickyConversationScrollViewportPreferenceKey: PreferenceKey {
    static let defaultValue: CGFloat = 0

    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) {
        value = nextValue()
    }
}

struct PickyConversationContentEdges: Equatable {
    let topY: CGFloat
    let bottomY: CGFloat
}

private struct PickyConversationContentEdgesPreferenceKey: PreferenceKey {
    static let defaultValue = PickyConversationContentEdges(topY: 0, bottomY: .infinity)

    static func reduce(value: inout PickyConversationContentEdges, nextValue: () -> PickyConversationContentEdges) {
        value = nextValue()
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

    static func shouldShowJumpToLatest(isPinnedToBottom: Bool, hasUnreadContent: Bool) -> Bool {
        !isPinnedToBottom && hasUnreadContent
    }

    static func isBottomAnchorPinned(maxY: CGFloat, viewportHeight: CGFloat) -> Bool {
        maxY <= viewportHeight + bottomPinThreshold
    }

    enum PinGeometryOutcome: Equatable {
        case pinned
        /// Still pinned in intent; the content grew, so scroll to the new end.
        case followGrowth
        case unpinned
        case unchanged
    }

    /// The bottom leaving the viewport means the reader scrolled away only if
    /// the content top moved too. If the top stayed where it was when the list
    /// was last pinned, the content (or viewport) changed size underneath a
    /// pinned reader, and the pin has to follow it.
    static func pinGeometryOutcome(
        isAnchorPinned: Bool,
        wasPinned: Bool,
        isAwaitingProgrammaticPin: Bool,
        contentTopShift: CGFloat?
    ) -> PinGeometryOutcome {
        if isAnchorPinned { return .pinned }
        if isAwaitingProgrammaticPin { return .unchanged }
        if wasPinned, let contentTopShift, abs(contentTopShift) < contentTopStillTolerance {
            return .followGrowth
        }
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
    let queuedSteers: [PickyQueueItem]
    let queuedFollowUps: [PickyQueueItem]
    let steeringMode: PickyQueueMode
    let followUpMode: PickyQueueMode
    let lastRequestAt: Date?
    let pendingExtensionUiRequestID: String?
    var hasProgressOverlay = false
    var optimisticMessageIDs: [UUID] = []
}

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
    var contextUsageFooterCount = 0
    var compactingOverlayCount = 0
    var compactCompletionBubbleCount = 0
    var compactFailureBubbleCount = 0
    var commandReceiptBubbleCount = 0
    var subagentInvocationBubbleCount = 0
    var toolImageBubbleCount = 0
    var turnCardCount = 0
    var showsActivitySummary = false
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
    /// Subagent run updates live outside the message store, so their projected
    /// bubble value must participate in leaf equality instead of being trapped
    /// inside an otherwise-equal content closure.
    let subagentPresentation: PickySubagentInvocationPresentation?
    let onBodyEvaluation: () -> Void
    @ViewBuilder let content: (PickySessionMessage, Bool, Bool, Bool, PickySubagentInvocationPresentation?) -> Content

    static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.messageStore.messageID == rhs.messageStore.messageID
            && lhs.isLatestAgentResponse == rhs.isLatestAgentResponse
            && lhs.rendersFullAgentResponse == rhs.rendersFullAgentResponse
            && lhs.isLatestResponseShortcutHintVisible == rhs.isLatestResponseShortcutHintVisible
            && lhs.subagentPresentation == rhs.subagentPresentation
    }

    var body: some View {
        let _ = onBodyEvaluation()
        if case .loaded(let message) = messageStore.messageState {
            content(
                message,
                isLatestAgentResponse,
                rendersFullAgentResponse,
                isLatestResponseShortcutHintVisible,
                subagentPresentation
            )
        }
    }
}
