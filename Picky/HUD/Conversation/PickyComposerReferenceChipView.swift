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
                .background(RoundedRectangle(cornerRadius: 4, style: .continuous).fill(DS.Colors.surface4)) // design-token-exception: 16pt icon tile inside the chip; radius.compact (6pt) is too round at this size
            if let prefix = presentation.prefix {
                Text(verbatim: "\(prefix) \u{203A}")
                    .font(PickyHUDTypography.status)
                    .foregroundColor(DS.Colors.textTertiary)
                    .lineLimit(1)
                    .fixedSize()
            }
            Text(verbatim: presentation.title)
                .font(PickyHUDTypography.status)
                .foregroundColor(presentation.status == .resolved ? DS.Colors.textPrimary : DS.Colors.textSecondary)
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
        .padding(.leading, DS.Spacing.space1)
        .padding(.trailing, 2) // design-token-exception: the 14pt remove button already carries its own hit inset
        .padding(.vertical, 3) // design-token-exception: keeps the chip at the composer's text line height
        .background(Capsule().fill(DS.Colors.surface2.opacity(0.75)))
        .overlay(Capsule().stroke(DS.Colors.borderSubtle.opacity(0.55), lineWidth: 0.5))
        .opacity(presentation.status == .loading ? 0.55 : 1) // design-token-exception: the placeholder for a title that has not loaded stays visibly dimmer than any real chip
        .help(presentation.explanation ?? presentation.label)
    }
}

/// The references at the end of a sent user message, one quiet line each under the bubble. A click opens the link.
struct PickyMessageReferenceLinksView: View {
    let links: [PickyMessageReferenceLink]
    var style: PickyMessageReferenceLineView.Style = .hud
    var topSpacing: CGFloat = 0
    /// A message that was only links has no bubble, so its lines are held together in one thin capsule tinted like the
    /// user bubble of the same surface (HUD or Hub). Lines under a bubble stay bare.
    var isGrouped = false
    @ObservedObject var titles: PickyReferenceTitles = .shared

    var body: some View {
        if isGrouped {
            VStack(alignment: .trailing, spacing: 2) { // design-token-exception: tight 2pt rhythm keeps three lines inside one thin capsule
                lines(topSpacing: 0)
            }
            .padding(.horizontal, 10) // design-token-exception: capsule inset sized to the 12pt reference line, between space2 and space3
            .padding(.vertical, 6) // design-token-exception: capsule inset sized to the 12pt reference line, between space1 and space2
            .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(groupTint)) // design-token-exception: 14pt keeps one line a capsule and three lines a soft block
            .padding(.top, topSpacing)
        } else {
            lines(topSpacing: topSpacing)
        }
    }

    /// The user bubble's own fill on each surface, so the capsule reads as the user's message there.
    private var groupTint: Color {
        switch style {
        case .hud: DS.Colors.accentSubtle.opacity(0.95) // design-token-exception: the HUD user bubble's surface tint
        case .hub: PickyHubTheme.Colors.navHighlight
        }
    }

    private func lines(topSpacing: CGFloat) -> some View {
        ForEach(links) { link in
            let presentation = link.reference.presentation(titles: titles)
            PickyMessageReferenceLineView(
                systemImage: presentation.systemImage,
                title: presentation.label,
                help: presentation.explanation ?? L10n.t("hud.messageReference.open", presentation.label),
                accessibilityLabel: L10n.t("hud.messageReference.open", presentation.label),
                style: style,
                tone: PickyMessageReferenceLineView.Tone(presentation.status),
                topSpacing: topSpacing,
                onOpen: {
                    if let url = URL(string: link.link) { PickyDeepLinkDispatcher.shared.handle(url) }
                }
            )
        }
    }
}
