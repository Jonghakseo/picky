//
//  PickyHubConversationPage.swift
//  Picky
//

import AppKit
import SwiftUI

struct PickyHubConversationPage: View {
    let dependencies: PickyHubDependencies

    var body: some View {
        PickyHubConversationTimeline(
            companionManager: dependencies.companionManager,
            conversation: dependencies.companionManager.mainConversation,
            tasks: dependencies.companionManager.mainTasks,
            identity: dependencies.mainAgentIdentity,
            pickleOpener: dependencies.pickleOpener,
            sessions: dependencies.sessionListViewModel,
            navigator: dependencies.navigator,
            draft: dependencies.conversationDraft,
            onboarding: dependencies.onboarding,
            onOpenVoicePractice: dependencies.onOpenVoicePractice,
            onChangeName: {
                // One editor, in Hub settings. No second rename form here.
                dependencies.navigator.showSettings(group: .agents, leaf: .mainAgentName)
            }
        )
    }
}

private struct PickyHubConversationTimeline: View {
    @ObservedObject var companionManager: CompanionManager
    @ObservedObject var conversation: PickyMainAgentConversationStore
    /// Observed by the transcript alone, so a Task update never re-renders the header or composer.
    let tasks: PickyMainTaskStore
    /// The header names the agent; the transcript observes the same store itself.
    @ObservedObject var identity: PickyMainAgentIdentityStore
    let pickleOpener: PickyPickleOpener
    let sessions: PickySessionListViewModel
    let navigator: PickyHubNavigator
    /// Not observed here: only the composer re-renders as the user types.
    let draft: PickyHubConversationDraftStore
    let onboarding: PickyOnboardingStore?
    let onOpenVoicePractice: (() -> Void)?
    let onChangeName: () -> Void
    @State private var didCopyResumeCommand = false

    var body: some View {
        VStack(spacing: 0) {
            header
                .frame(maxWidth: PickyHubTheme.Layout.contentMaxWidth, alignment: .leading)
                .padding(.horizontal, PickyHubTheme.Layout.contentHorizontalPadding)
                .padding(.top, PickyHubTheme.Layout.contentTopPadding)

            Divider().overlay(PickyHubTheme.Colors.borderSoft)

            PickyHubConversationTranscript(
                conversation: conversation,
                tasks: tasks,
                identity: identity,
                pickleOpener: pickleOpener,
                sessions: sessions,
                navigator: navigator,
                onboarding: onboarding,
                onOpenVoicePractice: onOpenVoicePractice,
                onReply: { draft.reply(to: $0) },
                onSend: PickyMainTurnRecovery.sender(for: companionManager)
            )
            // The draft lives in the composer, so typing re-renders only it.
            PickyHubConversationComposer(companionManager: companionManager, identity: identity, draftStore: draft)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(PickyHubTheme.Colors.canvas)
    }

    /// Title and subtitle on the left; session actions fold into one quiet menu
    /// on the right. The same actions as before, out of the way of the first message.
    private var header: some View {
        HStack(alignment: .top, spacing: 0) {
            headerText
            Spacer(minLength: PickyHubTheme.Spacing.field)
            if didCopyResumeCommand {
                Text("hub.conversation.copied")
                    .pickyFont(size: PickyHubTheme.Typography.caption, weight: .medium)
                    .foregroundColor(PickyHubTheme.Colors.success)
                    .frame(minHeight: PickyHubTheme.Control.minimumHeight)
            }
            actionsMenu
        }
        .padding(.bottom, PickyHubTheme.Spacing.field)
    }

    private var headerText: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
            Text("hub.nav.conversation")
                .pickyFont(size: PickyHubTheme.Typography.sectionTitle, weight: .semibold)
                .tracking(-0.8)
                .foregroundColor(PickyHubTheme.Colors.textPrimary)
                .accessibilityAddTraits(.isHeader)
            subtitle
        }
    }

    /// The name is user text: shown verbatim, ellipsized on a narrow header,
    /// with the full name available on hover.
    private var subtitle: some View {
        Text(verbatim: L10n.t("hub.page.conversation.subtitle", identity.displayName))
            .pickyFont(size: PickyHubTheme.Typography.body, weight: .regular)
            .foregroundColor(PickyHubTheme.Colors.textSecondary)
            .lineLimit(2)
            .truncationMode(.tail)
            .fixedSize(horizontal: false, vertical: true)
            .help(identity.displayName)
            .pickyHubSelectableText()
    }

    private var actionsMenu: some View {
        Menu {
            if conversation.sessionInfo.canOpenInPi {
                Button("hub.conversation.copyResume", systemImage: "doc.on.doc", action: copyResumeCommand)
            }
            Button("hub.conversation.newSession", systemImage: "arrow.counterclockwise", action: resetSession)
                .disabled(companionManager.isResettingMainAgentSession)
            Divider()
            // The rename entry point stays one click from the name it changes.
            Button("mainAgent.name.change", systemImage: "pencil", action: onChangeName)
        } label: {
            Image(systemName: "ellipsis")
                .pickyFont(size: 14, weight: .medium)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
                .frame(width: PickyHubTheme.Control.minimumHeight, height: PickyHubTheme.Control.minimumHeight)
                .contentShape(Rectangle())
        }
        .menuStyle(.borderlessButton)
        .menuIndicator(.hidden)
        .fixedSize()
        .accessibilityLabel(Text("hub.conversation.moreActions"))
        .help(Text("hub.conversation.moreActions"))
    }

    private func resetSession() {
        Task { @MainActor in _ = await companionManager.resetMainAgentSession() }
    }

    private func copyResumeCommand() {
        let info = conversation.sessionInfo
        guard let path = info.sessionFilePath, !path.isEmpty else { return }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(PickyPiTerminalCommand.makeCliResumeCommand(sessionFilePath: path, cwd: info.cwd), forType: .string)
        didCopyResumeCommand = true
        Task { @MainActor in
            try? await Task.sleep(nanoseconds: 1_500_000_000)
            didCopyResumeCommand = false
        }
    }
}

/// The scrolling timeline: messages, with a block for each Task and Pickle
/// question in the turn it started in. It observes the transcript and the Tasks
/// itself, so typing in the composer does not re-render it.
private struct PickyHubConversationTranscript: View {
    @ObservedObject var conversation: PickyMainAgentConversationStore
    @ObservedObject var tasks: PickyMainTaskStore
    @ObservedObject var identity: PickyMainAgentIdentityStore
    let pickleOpener: PickyPickleOpener
    let sessions: PickySessionListViewModel
    let navigator: PickyHubNavigator
    let onboarding: PickyOnboardingStore?
    let onOpenVoicePractice: (() -> Void)?
    /// A message's Reply: quotes it in the composer.
    let onReply: (PickyReplyReference) -> Void
    /// Continues or resends from a failed turn.
    let onSend: PickyMainFailureSend
    /// The reply a navigation request asked to see, kept until the transcript has it.
    @State private var pendingReplyDate: Date?
    @State private var isNearBottom = true
    @State private var hasUnreadMessages = false
    /// Whether each laid-out question waiting on the user is in view. Only the
    /// answer is kept, not the frame, so scrolling re-renders nothing until it flips.
    @State private var waitingQuestionVisibility: [String: Bool] = [:]
    @State private var viewportHeight: CGFloat = 0
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private let bottomAnchorID = "hub.conversation.bottom"

    var body: some View {
        let items = PickyMainTaskPresentation.timelineItems(messages: conversation.messages, snapshot: tasks.snapshot)
        let waitingQuestion = PickyHubConversationPolicy.waitingQuestion(in: items)
        let replyResolution = PickyHubConversationReplyTarget.resolution(
            for: pendingReplyDate,
            in: items,
            hasLoadedMessages: conversation.hasLoadedMessages
        )
        ScrollViewReader { proxy in
            VStack(spacing: 0) {
                GeometryReader { viewport in
                    ScrollView(.vertical, showsIndicators: false) {
                        VStack(spacing: 0) {
                            if items.isEmpty {
                                PickyHubEmptyState(
                                    systemImage: "bubble.left.and.bubble.right",
                                    literalTitle: L10n.t("hub.conversation.empty.title", identity.displayName),
                                    literalMessage: L10n.t("hub.conversation.empty.message")
                                )
                                .padding(.vertical, PickyHubTheme.Spacing.group)
                            } else {
                                // Eager, like the HUD transcript: the store keeps at most
                                // `messageRetention` messages, and a LazyVStack's estimated
                                // heights let the bottom scroll land past the laid-out rows,
                                // leaving the page blank until the user scrolled (0.20.6
                                // feedback, a transcript at its cap dropping its head per reply).
                                VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
                                    ForEach(items) { item in
                                        entry(item, viewportHeight: viewport.size.height)
                                    }
                                }
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(.vertical, PickyHubTheme.Spacing.group)
                            }

                            if let onboarding {
                                PickyHubOnboardingNextStepsGate(
                                    onboarding: onboarding,
                                    items: items,
                                    onOpenVoicePractice: onOpenVoicePractice
                                )
                                .padding(.bottom, PickyHubTheme.Spacing.group)
                            }

                            Color.clear.frame(height: 1).id(bottomAnchorID)
                                .background {
                                    GeometryReader { bottom in
                                        Color.clear.preference(
                                            key: PickyHubConversationBottomPreference.self,
                                            value: bottom.frame(in: .named(bottomAnchorID)).maxY
                                        )
                                    }
                                }
                        }
                        .frame(maxWidth: PickyHubTheme.Layout.contentMaxWidth, alignment: .leading)
                        .padding(.horizontal, PickyHubTheme.Layout.contentHorizontalPadding)
                        .frame(maxWidth: .infinity)
                    }
                    // Open on the newest message in the first frame; the deferred
                    // onAppear scroll alone showed the oldest one first.
                    .pickyInitialBottomScrollAnchor()
                    .coordinateSpace(name: bottomAnchorID)
                    .onPreferenceChange(PickyHubConversationBottomPreference.self) { bottom in
                        isNearBottom = PickyHubConversationPolicy.isNearBottom(bottom: bottom, viewportHeight: viewport.size.height)
                        if isNearBottom { hasUnreadMessages = false }
                    }
                    .onPreferenceChange(PickyHubWaitingQuestionVisibilityPreference.self) { visibility in
                        waitingQuestionVisibility = visibility
                    }
                    .onAppear {
                        viewportHeight = viewport.size.height
                        // A pending reply decides where the page opens; the bottom would fight it.
                        if navigator.pendingConversationReplyDate == nil {
                            scrollToBottom(proxy, animated: false)
                        }
                    }
                    // Also fires for a request made before this page mounted.
                    .onReceive(navigator.$pendingConversationReplyDate) { pendingReplyDate = $0 }
                    // The transcript may arrive after the request, so the scroll waits for the match.
                    // A transcript that loads without the reply ends the wait at the latest message.
                    .onChange(of: replyResolution, initial: true) { _, resolution in
                        switch resolution {
                        case .none, .waiting:
                            return
                        case .scroll(let id):
                            scroll(proxy, to: id, anchor: .top)
                        case .showLatest:
                            scrollToBottom(proxy, animated: false)
                        }
                        pendingReplyDate = nil
                        _ = navigator.consumeConversationReplyTarget()
                    }
                    .onChange(of: viewport.size.height) { _, height in viewportHeight = height }
                    // A new entry at the end, message or block. A block whose state changes keeps its
                    // place, so it neither scrolls the timeline nor counts as unread.
                    // An explicit request for a reply wins over this automatic scroll, including
                    // when the transcript loads and the reply is its newest entry.
                    .onChange(of: items.last?.id) { _, _ in
                        guard replyResolution == .none else { return }
                        if isNearBottom { scrollToBottom(proxy, animated: true) }
                        else { hasUnreadMessages = true }
                    }
                    .overlay(alignment: .bottomTrailing) {
                        if hasUnreadMessages {
                            PickyHubButton(title: "hub.conversation.newMessages", role: .secondary, systemImage: "arrow.down") {
                                hasUnreadMessages = false
                                scrollToBottom(proxy, animated: true)
                            }
                            .padding(PickyHubTheme.Control.horizontalInset)
                        }
                    }
                }

                if let waitingQuestion,
                   PickyHubConversationPolicy.showsWaitingQuestionBar(
                       isQuestionInView: waitingQuestionVisibility[waitingQuestion.id],
                       viewportHeight: viewportHeight
                   ) {
                    PickyHubWaitingQuestionBar(question: waitingQuestion.question) {
                        scroll(proxy, to: waitingQuestion.id, anchor: .center)
                    }
                }
            }
        }
    }

    @ViewBuilder
    private func entry(_ item: PickyMainConversationTimelineItem, viewportHeight: CGFloat) -> some View {
        switch item {
        case .message(let message):
            PickyHubConversationMessage(
                message: message,
                mainAgentName: identity.displayName,
                isLatest: message.id == conversation.messages.last?.id,
                lastRequest: conversation.messages.failedRequest,
                onSend: onSend,
                onReply: onReply
            )
        case .task(let row):
            PickyHubMainTaskBlock(row: row, store: tasks)
        case .decision(let row) where row.isRecord:
            if row.pickleSessionID != nil {
                // The live card stands in for the "handed to a Pickle" line.
                PickyHubPickleCardEntry(row: row, sessions: sessions, opener: pickleOpener)
            } else {
                PickyHubMainDelegationRecord(row: row)
            }
        case .decision(let row):
            PickyHubMainDelegationBlock(row: row, store: tasks)
                .background {
                    if row.showsChoices {
                        GeometryReader { block in
                            Color.clear.preference(
                                key: PickyHubWaitingQuestionVisibilityPreference.self,
                                value: [item.id: PickyHubConversationPolicy.isWaitingQuestionInView(
                                    frame: block.frame(in: .named(bottomAnchorID)),
                                    viewportHeight: viewportHeight
                                )]
                            )
                        }
                    }
                }
        }
    }

    private func scrollToBottom(_ proxy: ScrollViewProxy, animated: Bool) {
        scroll(proxy, to: bottomAnchorID, anchor: .bottom, animated: animated)
    }

    private func scroll(_ proxy: ScrollViewProxy, to id: String, anchor: UnitPoint, animated: Bool = true) {
        DispatchQueue.main.async {
            if animated && !reduceMotion {
                withAnimation(.easeOut(duration: 0.18)) { proxy.scrollTo(id, anchor: anchor) }
            } else {
                proxy.scrollTo(id, anchor: anchor)
            }
        }
    }
}

/// Whether each laid-out question waiting on the user is in view. A question
/// not laid out yet reports nothing.
private struct PickyHubWaitingQuestionVisibilityPreference: PreferenceKey {
    static var defaultValue: [String: Bool] = [:]
    static func reduce(value: inout [String: Bool], nextValue: () -> [String: Bool]) {
        value.merge(nextValue()) { _, next in next }
    }
}

/// Shared by messages and blocks so the timeline reads as one column.
enum PickyHubConversationEntryLayout {
    static let maxWidth: CGFloat = 560
}

private struct PickyHubConversationMessage: View {
    let message: PickyMainAgentMessage
    let mainAgentName: String
    var isLatest = false
    var lastRequest: PickyMainAgentMessage? = nil
    var onSend: PickyMainFailureSend = { _, _ in false }
    var onReply: ((PickyReplyReference) -> Void)? = nil

    var body: some View {
        VStack(alignment: .trailing, spacing: 0) {
            if message.role == .user, let replyTo = message.replyTo {
                PickyReplyQuoteView(reply: replyTo, style: .hub, bottomSpacing: PickyHubTheme.Spacing.related)
                    .frame(maxWidth: PickyHubConversationEntryLayout.maxWidth, alignment: .trailing)
            }
            content
                .contextMenu {
                    if let onReply, let reply = PickyReplyReference(role: message.role == .user ? .user : .assistant, text: message.role == .user ? referenceText.body : message.displayText) {
                        Button(L10n.t("hud.message.reply"), systemImage: "arrowshape.turn.up.left") { onReply(reply) }
                    }
                }
            // Outside the combined element so each thumbnail stays its own button.
            if message.role == .user, let screenContext = message.screenContext {
                PickyScreenContextThumbnailsView(attachment: screenContext, style: .hub, topSpacing: PickyHubTheme.Spacing.related)
            }
            if message.role == .user, let inboxItem = message.inboxItem {
                PickyInboxItemReferenceView(reference: inboxItem, style: .hub, topSpacing: PickyHubTheme.Spacing.related)
            }
            if message.role == .user, let meeting = message.meeting {
                PickyMeetingReferenceView(reference: meeting, style: .hub, topSpacing: PickyHubTheme.Spacing.related)
            }
            if message.role == .user, !referenceText.links.isEmpty {
                // A message of only links has no bubble, so its lines sit in one capsule like the HUD's.
                PickyMessageReferenceLinksView(links: referenceText.links, style: .hub, topSpacing: PickyHubTheme.Spacing.related,
                                               isGrouped: referenceText.body.isEmpty)
            }
        }
        .frame(maxWidth: .infinity, alignment: message.role == .user ? .trailing : .leading)
    }

    private var content: some View {
        VStack(alignment: message.role == .user ? .trailing : .leading, spacing: PickyHubTheme.Spacing.related) {
            Text(verbatim: metadata)
                .pickyFont(size: 11, weight: .medium)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
            Group {
                if message.role == .assistant, message.presentation?.failureSentence != nil {
                    PickyMainFailureView(message: message, lastRequest: lastRequest, isLatest: isLatest, send: onSend)
                        .frame(maxWidth: PickyHubConversationEntryLayout.maxWidth, alignment: .leading)
                } else if message.role == .assistant {
                    // Picky's answer is the page's reading text: no bubble around it.
                    PickyMainAgentMarkdownText(markdown: message.displayText, density: .reading, onReply: onReply)
                        .frame(maxWidth: PickyHubConversationEntryLayout.maxWidth, alignment: .leading)
                } else if !referenceText.body.isEmpty {
                    Text(referenceText.body)
                        .pickyFont(size: PickyHubTheme.Typography.body, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textPrimary)
                        .textSelection(.enabled)
                        .padding(.horizontal, PickyHubTheme.Spacing.field)
                        .padding(.vertical, PickyHubTheme.Spacing.rowVertical)
                        .background(
                            RoundedRectangle(cornerRadius: PickyHubTheme.Radius.card, style: .continuous)
                                .fill(PickyHubTheme.Colors.navHighlight)
                        )
                        .frame(maxWidth: PickyHubConversationEntryLayout.maxWidth, alignment: .trailing)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: message.role == .user ? .trailing : .leading)
        // A failed turn has buttons, which combining would take away from VoiceOver.
        .accessibilityElement(children: message.presentation?.failureSentence == nil ? .combine : .contain)
    }

    /// A user message's text without the `picky://` links the composer appended; those are drawn as reference lines.
    private var referenceText: (body: String, links: [PickyMessageReferenceLink]) {
        PickyMessageReferenceText.split(message.displayText)
    }

    private var metadata: String {
        let formatter = DateFormatter()
        formatter.locale = LocaleManager.shared.effectiveLocale
        formatter.doesRelativeDateFormatting = true
        formatter.dateStyle = .medium
        formatter.timeStyle = .short
        let sender = message.role == .user ? L10n.t("hub.conversation.you") : mainAgentName
        return "\(sender) · \(formatter.string(from: message.createdAt))"
    }
}

private struct PickyHubConversationBottomPreference: PreferenceKey {
    static var defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = nextValue() }
}

enum PickyHubConversationPolicy {
    /// The question the waiting-question bar points at: the newest one still
    /// waiting on the user, with its id in the timeline and the text to show.
    struct WaitingQuestion: Equatable {
        let id: String
        let question: String
    }

    /// The last bottom stretch of the transcript does not count as "in view": a
    /// question peeking over the edge shows no buttons yet (same margin as the phone).
    static let waitingQuestionBottomMargin: CGFloat = 64

    static func shouldSubmit(modifiers: NSEvent.ModifierFlags) -> Bool {
        modifiers.intersection([.shift, .option, .control]).isEmpty
    }

    static func isNearBottom(bottom: CGFloat, viewportHeight: CGFloat) -> Bool {
        bottom >= 0 && bottom <= viewportHeight + 32
    }

    static func waitingQuestion(in items: [PickyMainConversationTimelineItem]) -> WaitingQuestion? {
        for item in items.reversed() {
            guard case .decision(let row) = item, row.showsChoices else { continue }
            let question = row.decision.question.flatMap { $0.isEmpty ? nil : $0 } ?? row.decision.title
            return WaitingQuestion(id: item.id, question: question)
        }
        return nil
    }

    /// Whether a laid-out question can be answered where it is: on screen and
    /// above the bottom margin. `frame` is in the scroll view's visible space.
    static func isWaitingQuestionInView(frame: CGRect, viewportHeight: CGFloat) -> Bool {
        frame.maxY > 0 && frame.minY < viewportHeight - waitingQuestionBottomMargin
    }

    /// Whether the bar above the composer should point at the waiting question.
    /// `isQuestionInView` is nil when the transcript has not laid the question
    /// out yet. Before the viewport has a size nothing is known yet, so the bar
    /// stays hidden.
    static func showsWaitingQuestionBar(isQuestionInView: Bool?, viewportHeight: CGFloat) -> Bool {
        guard viewportHeight > 0 else { return false }
        return isQuestionInView != true
    }
}
