//
//  PickyHubConversationComposer.swift
//  Picky
//
//  The message field under the conversation. The draft lives in a store only
//  this view observes, so typing re-renders this view alone, not the header or
//  the transcript, and the text survives setup replacing the page. The IME
//  text view and the send contract are unchanged from the page this was lifted from.
//

import SwiftUI

struct PickyHubConversationComposer: View {
    @ObservedObject var companionManager: CompanionManager
    @ObservedObject var identity: PickyMainAgentIdentityStore
    @ObservedObject var draftStore: PickyHubConversationDraftStore
    @State private var composerFocused = false
    @State private var editorHeight: CGFloat = 22
    @Environment(\.pickyAppFontScale) private var fontScale

    var body: some View {
        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.related) {
            if let error = companionManager.directMessageError {
                PickyHubInlineStatus(tone: .error, message: error)
            }
            if let reply = draftStore.replyTo {
                PickyComposerReplyChipView(reply: reply, onClear: { draftStore.replyTo = nil }, style: .hub)
            }
            // One outlined field with the send action inside it, as in the approved home.
            HStack(alignment: .bottom, spacing: PickyHubTheme.Spacing.related) {
                ZStack(alignment: .topLeading) {
                    if draftStore.text.isEmpty {
                        Text(verbatim: placeholder)
                            .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                            .foregroundColor(PickyHubTheme.Colors.textTertiary)
                            .padding(.top, 2)
                            .allowsHitTesting(false)
                    }
                    PickyIMETextView(
                        text: $draftStore.text,
                        isFocused: $composerFocused,
                        font: .systemFont(ofSize: PickyHubTheme.Typography.bodySmall * fontScale, weight: .medium),
                        textColor: NSColor(PickyHubTheme.Colors.textPrimary),
                        onMeasuredContentHeight: { editorHeight = min(110 * fontScale, max(22 * fontScale, $0)) },
                        // Return while Hangul is composing commits it and sends in one press, as in the HUD composer.
                        routesMarkedTextReturnToReturnHandler: true,
                        onReturn: { modifiers in
                            guard PickyHubConversationPolicy.shouldSubmit(modifiers: modifiers) else { return false }
                            submit()
                            return true
                        }
                    )
                    .frame(height: editorHeight)
                    .accessibilityLabel(Text(verbatim: placeholder))
                    .accessibilityHint(Text("hub.conversation.composer.hint"))
                }
                // Centers one line against the round button; taller text grows upward from it.
                .padding(.vertical, 5)
                sendButton
            }
            .padding(.leading, PickyHubTheme.Control.horizontalInset)
            .padding(.trailing, PickyHubTheme.Spacing.related)
            .padding(.vertical, 4)
            .background(
                RoundedRectangle(cornerRadius: PickyHubTheme.Radius.card, style: .continuous)
                    .stroke(PickyHubTheme.Colors.border, lineWidth: 1)
            )
            .pickyHubFocusRing(isFocused: composerFocused, cornerRadius: PickyHubTheme.Radius.card, always: true)
        }
        .frame(maxWidth: PickyHubTheme.Layout.contentMaxWidth, alignment: .leading)
        .padding(.horizontal, PickyHubTheme.Layout.contentHorizontalPadding)
        .padding(.vertical, PickyHubTheme.Spacing.rowVertical)
        .frame(maxWidth: .infinity)
        .background(PickyHubTheme.Colors.canvas)
        .overlay(alignment: .top) { Divider().overlay(PickyHubTheme.Colors.borderSoft) }
        .onAppear { takeRequestedFocus() }
        .onChange(of: draftStore.focusRequest) { _, _ in takeRequestedFocus() }
    }

    /// A request can arrive in the same update that selects this page, while it is still hidden, so focus waits one turn.
    private func takeRequestedFocus() {
        guard draftStore.consumeFocusRequest() else { return }
        Task { @MainActor in
            await Task.yield()
            composerFocused = true
        }
    }

    /// Round arrow inside the field. It keeps the word "Send" as its accessibility
    /// label and shows the spinner while a message is on its way.
    private var sendButton: some View {
        let isBusy = companionManager.isSendingDirectMessage
        return Button(action: submit) {
            Group {
                if isBusy {
                    ProgressView().controlSize(.small)
                } else {
                    Image(systemName: "arrow.up")
                        .pickyFont(size: 13, weight: .semibold)
                }
            }
            .foregroundColor(canSubmit ? PickyHubTheme.Colors.textOnAction : PickyHubTheme.Colors.textTertiary)
            .frame(width: 28 * fontScale, height: 28 * fontScale)
            .background(Circle().fill(canSubmit ? PickyHubTheme.Colors.action : PickyHubTheme.Colors.navHighlight))
            .frame(minWidth: PickyHubTheme.Control.minimumHeight, minHeight: PickyHubTheme.Control.minimumHeight)
            .contentShape(Rectangle())
        }
        .buttonStyle(PickyHubPressStyle())
        .disabled(!canSubmit)
        .accessibilityLabel(Text("hub.conversation.send"))
        .help(Text("hub.conversation.send"))
    }

    /// The agent's name is user text, so it goes in as an argument, never a key.
    private var placeholder: String {
        L10n.t("hub.conversation.composer.placeholder", identity.displayName)
    }

    private var canSubmit: Bool {
        !companionManager.isSendingDirectMessage && !draftStore.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private func submit() {
        guard canSubmit else { return }
        Task { @MainActor in
            // A reply may arrive after the user has started the next draft.
            if await draftStore.submit(replying: { await companionManager.sendDirectMessage($0, replyTo: $1) }) {
                composerFocused = true
            }
        }
    }
}
