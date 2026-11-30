//
//  CompanionPanelMessagesView.swift
//  Picky
//
//  Recent user/Picky messages for the menu bar panel.
//

import AppKit
import SwiftUI

struct CompanionPanelMessagesView: View {
    @ObservedObject var companionManager: CompanionManager
    @ObservedObject var conversation: PickyMainAgentConversationStore
    /// Same instance the Hub and quick input read, so a rename shows everywhere at once.
    @ObservedObject private var identity: PickyMainAgentIdentityStore
    @State private var draftMessage = ""
    @State private var isDraftFocused = false
    /// Brief checkmark on the "Copy resume command" button after a successful
    /// copy, so the user gets visible feedback without needing a toast.
    @State private var didCopyResumeCommand = false

    /// Stable id for the invisible spacer pinned to the end of the scroll content.
    /// Scrolling to a fixed anchor keeps "start at bottom / stick to bottom" working
    /// even when the list is empty or the last message id changes mid-render.
    private let bottomAnchorID = "messages.bottomAnchor"

    init(companionManager: CompanionManager, conversation: PickyMainAgentConversationStore) {
        self.companionManager = companionManager
        self.conversation = conversation
        _identity = ObservedObject(wrappedValue: companionManager.mainAgentIdentity)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            // Header sits outside the ScrollView so the title, "새 세션", and the
            // resume command row stay pinned while only the message
            // list scrolls.
            header

            ScrollViewReader { proxy in
                ScrollView(.vertical, showsIndicators: true) {
                    VStack(alignment: .leading, spacing: 14) {
                        if conversation.messages.isEmpty {
                            emptyState
                        } else {
                            LazyVStack(alignment: .leading, spacing: 14) {
                                ForEach(conversation.messages) { message in
                                    PickyMainAgentTranscriptRow(message: message, mainAgentName: identity.displayName)
                                }
                            }
                        }

                        Color.clear
                            .frame(height: 1)
                            .id(bottomAnchorID)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.bottom, 2)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .onAppear {
                    // Initial render — newest message is at the bottom of the list,
                    // so jump there without animation so the tab opens already scrolled
                    // down rather than flashing the oldest message first.
                    scrollToBottom(proxy: proxy, animated: false)
                }
                .onChange(of: conversation.messages.count) { _ in
                    scrollToBottom(proxy: proxy, animated: true)
                }
                .onChange(of: conversation.messages.last?.id) { _ in
                    // Catches in-place edits to the trailing message (e.g. streaming
                    // updates that keep the count the same but mutate the last entry).
                    scrollToBottom(proxy: proxy, animated: true)
                }
            }

            directMessageComposer
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
    }

    private func scrollToBottom(proxy: ScrollViewProxy, animated: Bool) {
        // Defer one runloop so LazyVStack has the new row laid out before we
        // ask the proxy to scroll, otherwise the anchor can resolve to the
        // previous content size and leave a gap above the composer.
        DispatchQueue.main.async {
            if animated {
                withAnimation(.easeOut(duration: 0.18)) {
                    proxy.scrollTo(bottomAnchorID, anchor: .bottom)
                }
            } else {
                proxy.scrollTo(bottomAnchorID, anchor: .bottom)
            }
        }
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(l10n: "messages.title")
                        .pickyFont(size: 12, weight: .semibold)
                        .foregroundColor(PickyHubTheme.Colors.textPrimary)
                    Text(l10n: "messages.subtitle")
                        .pickyFont(size: 10.5, weight: .medium)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                }

                Spacer(minLength: 8)

                // Plain text-link reset rather than a chip; the action is destructive-adjacent
                // (clears the visible thread) so it stays understated by default.
                Button(action: resetMainAgentSession) {
                    HStack(spacing: 5) {
                        if companionManager.isResettingMainAgentSession {
                            ProgressView()
                                .controlSize(.small)
                                .frame(width: 10, height: 10)
                        } else {
                            Image(systemName: "arrow.counterclockwise")
                                .pickyFont(size: 9.5, weight: .semibold)
                        }
                        Text(l10n: "messages.newSession")
                            .pickyFont(size: 11, weight: .medium)
                    }
                    .foregroundColor(companionManager.isResettingMainAgentSession ? PickyHubTheme.Colors.textTertiary : PickyHubTheme.Colors.textSecondary)
                }
                .buttonStyle(.plain)
                .disabled(companionManager.isResettingMainAgentSession)
                .hoverAffordance()
            }

            if conversation.sessionInfo.canOpenInPi {
                mainAgentEscapeRow
            }
        }
    }

    /// One understated text-link button that copies the `pi --session ...`
    /// resume command for the always-on Picky main agent, so the user can
    /// continue the same session in their own terminal. Hidden when the daemon
    /// hasn't reported a session file yet (e.g. before the first turn, after a
    /// `/new`, or while a model/runtime switch is in flight).
    private var mainAgentEscapeRow: some View {
        HStack(spacing: 12) {
            Button(action: copyMainAgentResumeCommand) {
                Label(copyButtonLabelKey.resolved, systemImage: copyButtonIconName)
                    .pickyFont(size: 10.5, weight: .medium)
                    .foregroundColor(PickyHubTheme.Colors.textSecondary)
            }
            .buttonStyle(.plain)
            .hoverAffordance()

            Spacer(minLength: 0)
        }
    }

    private var copyButtonIconName: String {
        didCopyResumeCommand ? "checkmark" : "doc.on.doc"
    }

    private var copyButtonLabelKey: PickyL10nKey {
        didCopyResumeCommand ? "messages.mainAgent.copyResume.copied" : "messages.mainAgent.copyResume"
    }

    private var emptyState: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(l10n: "messages.empty.title")
                .pickyFont(size: 12, weight: .semibold)
                .foregroundColor(PickyHubTheme.Colors.textSecondary)
            Text(verbatim: L10n.t("messages.empty.body", identity.displayName))
                .pickyFont(size: 11, weight: .medium)
                .foregroundColor(PickyHubTheme.Colors.textTertiary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.vertical, 8)
    }

    /// Composer with no surrounding card. The text field and send glyph sit on the panel
    /// surface directly; only the input itself has a hairline outline. The send button
    /// becomes a tinted glyph rather than a filled disc to match the minimal aesthetic.
    private var directMessageComposer: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .bottom, spacing: 8) {
                PickyGrowingTextEditor(
                    text: $draftMessage, placeholder: L10n.t("quickInput.placeholder.main", identity.displayName), lines: 1...3,
                    fontSize: 11.5, fontWeight: .medium, textColor: PickyHubTheme.Colors.textPrimary,
                    placeholderColor: PickyHubTheme.Colors.textTertiary,
                    accessibilityLabel: L10n.t("quickInput.placeholder.main", identity.displayName), isFocused: $isDraftFocused,
                    onSubmit: { submitDirectMessage() })
                    .padding(.horizontal, 11)
                    .padding(.vertical, 8)
                    .background(
                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                            .stroke(PickyHubTheme.Colors.border.opacity(0.6), lineWidth: 0.5)
                    )

                Button(action: submitDirectMessage) {
                    Group {
                        if companionManager.isSendingDirectMessage {
                            ProgressView()
                                .controlSize(.small)
                        } else {
                            Image(systemName: "paperplane.fill")
                                .pickyFont(size: 12, weight: .semibold)
                        }
                    }
                    .frame(width: 28, height: 28)
                    .foregroundColor(isSubmitDisabled ? PickyHubTheme.Colors.textTertiary : PickyHubTheme.Colors.action)
                }
                .buttonStyle(.plain)
                .disabled(isSubmitDisabled)
                .hoverAffordance()
            }

            if let error = companionManager.directMessageError {
                Text(error)
                    .pickyFont(size: 10.5, weight: .medium)
                    .foregroundColor(PickyHubTheme.Colors.danger)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private func copyMainAgentResumeCommand() {
        let info = conversation.sessionInfo
        guard let path = info.sessionFilePath, !path.isEmpty else { return }
        let command = PickyPiTerminalCommand.makeCliResumeCommand(sessionFilePath: path, cwd: info.cwd)
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(command, forType: .string)
        didCopyResumeCommand = true
        Task { @MainActor in
            try? await Task.sleep(nanoseconds: 1_500_000_000)
            didCopyResumeCommand = false
        }
    }

    private var isSubmitDisabled: Bool {
        companionManager.isSendingDirectMessage || draftMessage.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private func submitDirectMessage() {
        let message = draftMessage
        Task { @MainActor in
            if await companionManager.sendDirectMessage(message) {
                draftMessage = ""
            }
        }
    }

    private func resetMainAgentSession() {
        Task { @MainActor in
            _ = await companionManager.resetMainAgentSession()
        }
    }
}
