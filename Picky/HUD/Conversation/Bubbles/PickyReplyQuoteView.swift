//
//  PickyReplyQuoteView.swift
//  Picky
//
//  The earlier message a user message replied to, drawn as a quiet quote above the bubble in the Pickle HUD and in the
//  main conversation: a thin bar and the excerpt on one line. Only the excerpt was sent (no message id), so it is not a
//  link and does not jump to the original. It is a reference, so it never takes Action Blue.
//

import SwiftUI

struct PickyReplyQuoteView: View {
    let reply: PickyReplyReference
    var style: PickyMessageReferenceLineView.Style = .hud
    /// Space below the quote, before the bubble it belongs to.
    var bottomSpacing: CGFloat = DS.Spacing.space1

    var body: some View {
        HStack(spacing: DS.Spacing.space2) {
            Rectangle()
                .fill(barColor)
                .frame(width: 2)
            Text(verbatim: reply.preview)
                .font(font)
                .foregroundColor(textColor)
                .lineLimit(1)
                .truncationMode(.tail)
        }
        .fixedSize(horizontal: false, vertical: true)
        .padding(.bottom, bottomSpacing)
        .help(reply.excerpt)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(L10n.t("hud.message.replyQuote.accessibilityLabel", reply.preview))
    }

    private var font: Font {
        switch style {
        case .hud: .system(size: PickyHUDTypography.Size.status, weight: .regular)
        case .hub: .system(size: PickyHubTheme.Typography.caption, weight: .regular)
        }
    }

    private var textColor: Color {
        style == .hud ? DS.Colors.textTertiary : PickyHubTheme.Colors.textTertiary
    }

    private var barColor: Color {
        style == .hud ? DS.Colors.borderStrong : PickyHubTheme.Colors.border
    }
}

/// The bubble menus' Reply: nil quotes the whole message, a selection quotes that part. No action for a message without words.
enum PickyReplyAction {
    static func make(role: PickyReplyReference.Role, text: String?, onReply: ((PickyReplyReference) -> Void)?) -> ((String?) -> Void)? {
        guard let onReply, let text, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        return { selection in
            guard let reply = PickyReplyReference(role: role, text: selection ?? text, partial: selection != nil) else { return }
            onReply(reply)
        }
    }
}
