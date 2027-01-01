//
//  PickyMainAgentTranscriptRow.swift
//  Picky
//
//  Shared transcript row for the main-agent Messages panel and Quick Input
//  history card. Both surfaces intentionally use the same no-bubble reading
//  treatment so a recent turn looks identical wherever it is revisited.
//

import SwiftUI

/// Transcript-style message row — no bubble, no alignment swap. Both user and assistant
/// turns flow left-aligned with a coloured role label and a timestamp on the right.
/// The accent colour on "You" provides enough visual differentiation that we don't need
/// the prior right-aligned bubble + chrome.
struct PickyMainAgentTranscriptRow: View {
    let message: PickyMainAgentMessage
    /// The user's name for the main agent. Defaults for call sites that do not
    /// show a custom name.
    var mainAgentName: String = PickyMainAgentNamePolicy.defaultName
    /// A message's Reply: quotes it in the composer. Nil offers no Reply.
    var onReply: ((PickyReplyReference) -> Void)? = nil
    /// Set on the newest message where the surface can send: a failed turn then offers what to do.
    var onSend: PickyMainFailureSend? = nil
    var lastRequest: PickyMainAgentMessage? = nil

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(verbatim: message.role == .user ? L10n.t("hub.conversation.you") : mainAgentName)
                    .pickyFont(size: 10.5, weight: .semibold)
                    .foregroundColor(message.role == .user ? DS.Colors.accentText : DS.Colors.textSecondary)
                    .lineLimit(1)
                    .truncationMode(.tail)
                Spacer(minLength: 8)
                Text(message.createdAt.formatted(
                    Date.FormatStyle(date: .omitted, time: .shortened)
                        .locale(LocaleManager.nonisolatedEffectiveLocale)
                ))
                    .font(PickyHUDTypography.minimumMedium)
                    .foregroundColor(DS.Colors.textTertiary)
            }

            // Main-agent replies arrive as Markdown (bold, inline code, bullets, fenced
            // blocks). User prompts are plain text—rendering them through the renderer
            // would silently change formatting if the user ever typed `*` or `_`, so keep
            // user turns as-is and only parse markdown for assistant turns.
            if message.role == .user, let replyTo = message.replyTo {
                PickyReplyQuoteView(reply: replyTo, bottomSpacing: 0)
            }
            if message.role == .assistant, message.presentation?.failureSentence != nil {
                PickyMainFailureView(message: message, lastRequest: lastRequest, isLatest: onSend != nil, usesHubStyle: false, send: onSend ?? { _, _ in false })
            } else if message.role == .assistant {
                PickyMainAgentMarkdownText(markdown: message.displayText, onReply: onReply)
            } else {
                Text(message.displayText)
                    .pickyFont(size: 11.5, weight: .medium)
                    .foregroundColor(DS.Colors.textPrimary)
                    .textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contextMenu {
            if let onReply, let reply = PickyReplyReference(role: message.role == .user ? .user : .assistant, text: message.displayText) {
                Button(L10n.t("hud.message.reply"), systemImage: "arrowshape.turn.up.left") { onReply(reply) }
            }
        }
    }

}

/// Markdown for a main-agent answer, in one selectable text (`PickyReadingText`), so a drag can
/// sweep across paragraphs, lists, code, and tables. Compact suits the narrow Messages panel, Quick Input,
/// and the meeting card; reading is the Hub's page text.
struct PickyMainAgentMarkdownText: View {
    enum Density {
        case compact
        case reading
    }

    let markdown: String
    var density: Density = .compact
    var onReply: ((PickyReplyReference) -> Void)? = nil
    @Environment(\.pickyHubTypographyEnabled) private var usesHubTypography

    var body: some View {
        PickyReadingText(
            markdown: markdown,
            style: density == .reading ? .hubReading : .compact(hubTypography: usesHubTypography),
            onReply: PickyReplyAction.make(role: .assistant, text: markdown, onReply: onReply)
        )
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
