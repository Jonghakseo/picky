//
//  PickyComposerReplyChipView.swift
//  Picky
//
//  The message the next send replies to, above the composer field: a reply arrow, the quoted words on one line, and a
//  button that drops the reply. Shared by the Pickle composer and the main conversation's composer.
//

import SwiftUI

struct PickyComposerReplyChipView: View {
    let reply: PickyReplyReference
    let onClear: () -> Void
    var style: PickyMessageReferenceLineView.Style = .hud

    var body: some View {
        HStack(spacing: 5) {
            Image(systemName: "arrowshape.turn.up.left")
                .pickyFont(size: 10, weight: .semibold)
                .foregroundColor(secondaryColor)
                .accessibilityHidden(true)
            Text(verbatim: reply.preview)
                .font(font)
                .foregroundColor(secondaryColor)
                .lineLimit(1)
                .truncationMode(.tail)
                .frame(maxWidth: .infinity, alignment: .leading)
            Button(action: onClear) {
                Image(systemName: "xmark")
                    .pickyFont(size: 8, weight: .bold)
                    .foregroundColor(style == .hub ? PickyHubTheme.Colors.textTertiary : DS.Colors.textTertiary)
                    .frame(width: 14, height: 14)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help(L10n.t("hud.composer.reply.cancel"))
            .accessibilityLabel(L10n.t("hud.composer.reply.cancel"))
            .hoverAffordance()
        }
        .padding(.leading, DS.Spacing.space2)
        .padding(.trailing, 2) // design-token-exception: the attachment chip's capsule inset, so both chips line up in the composer
        .padding(.vertical, 3) // design-token-exception: the attachment chip's capsule inset, so both chips line up in the composer
        .background(Capsule().fill(style == .hub ? PickyHubTheme.Colors.navHighlight : DS.Colors.surface2.opacity(0.75)))
        .overlay(Capsule().stroke(style == .hub ? PickyHubTheme.Colors.border : DS.Colors.borderSubtle.opacity(0.55), lineWidth: 0.5))
        .help(reply.excerpt)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(L10n.t("hud.composer.reply.accessibilityLabel", reply.preview))
    }

    private var font: Font {
        switch style {
        case .hud: PickyHUDTypography.status
        case .hub: .system(size: PickyHubTheme.Typography.caption, weight: .regular)
        }
    }

    private var secondaryColor: Color {
        style == .hud ? DS.Colors.textSecondary : PickyHubTheme.Colors.textSecondary
    }
}
