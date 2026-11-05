//
//  PickyComposerReferenceChipView.swift
//  Picky
//
//  The chip a pasted `picky://` link becomes in the composer's attachment row, and the reference lines a sent bubble
//  draws for the links at the end of its text. See `PickyComposerReference`.
//

import SwiftUI

/// Same capsule as a file chip. The leading icon sits on a small tile so a reference reads differently from a file,
/// and the title is the item's or page's name instead of a file name.
struct PickyComposerReferenceChipView: View {
    let attachment: PickyComposerAttachment
    let reference: PickyComposerReference
    let onRemove: () -> Void
    @ObservedObject var titles: PickyReferenceTitles = .shared

    var body: some View {
        let presentation = reference.presentation(titles: titles)
        HStack(spacing: 5) {
            Image(systemName: presentation.systemImage)
                .pickyFont(size: 9, weight: .semibold)
                .foregroundColor(DS.Colors.textSecondary)
                .frame(width: 16, height: 16)
                .background(RoundedRectangle(cornerRadius: 4, style: .continuous).fill(DS.Colors.surface4))
            if let prefix = presentation.prefix {
                Text(verbatim: "\(prefix) \u{203A}")
                    .font(PickyHUDTypography.status)
                    .foregroundColor(DS.Colors.textTertiary)
                    .lineLimit(1)
                    .fixedSize()
            }
            Text(verbatim: presentation.title)
                .font(PickyHUDTypography.status)
                .foregroundColor(presentation.isResolved ? DS.Colors.textPrimary : DS.Colors.textSecondary)
                .lineLimit(1)
                .truncationMode(.tail)
                .frame(maxWidth: 160, alignment: .leading)
                .fixedSize(horizontal: true, vertical: false)
            if let detail = presentation.detail {
                Text(verbatim: detail)
                    .font(PickyHUDTypography.status)
                    .monospacedDigit()
                    .foregroundColor(DS.Colors.textTertiary)
                    .lineLimit(1)
                    .fixedSize()
            }
            Button(action: onRemove) {
                Image(systemName: "xmark")
                    .pickyFont(size: 8, weight: .bold)
                    .foregroundColor(DS.Colors.textTertiary)
                    .frame(width: 14, height: 14)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .help(L10n.t("hud.attachment.remove"))
            .accessibilityLabel(L10n.t("hud.attachment.removeReference", presentation.label))
            .hoverAffordance()
        }
        .padding(.leading, 4)
        .padding(.trailing, 2)
        .padding(.vertical, 3)
        .background(Capsule().fill(DS.Colors.surface2.opacity(0.75)))
        .overlay(Capsule().stroke(DS.Colors.borderSubtle.opacity(0.55), lineWidth: 0.5))
        .help(presentation.label)
    }
}

/// The references at the end of a sent user message, one quiet line each under the bubble. A click opens the link.
struct PickyMessageReferenceLinksView: View {
    let links: [PickyMessageReferenceLink]
    var style: PickyMessageReferenceLineView.Style = .hud
    var topSpacing: CGFloat = 0
    @ObservedObject var titles: PickyReferenceTitles = .shared

    var body: some View {
        ForEach(links) { link in
            let presentation = link.reference.presentation(titles: titles)
            PickyMessageReferenceLineView(
                systemImage: presentation.systemImage,
                title: presentation.label,
                help: L10n.t("hud.messageReference.open", presentation.label),
                accessibilityLabel: L10n.t("hud.messageReference.open", presentation.label),
                style: style,
                topSpacing: topSpacing,
                onOpen: {
                    if let url = URL(string: link.link) { PickyDeepLinkDispatcher.shared.handle(url) }
                }
            )
        }
    }
}
