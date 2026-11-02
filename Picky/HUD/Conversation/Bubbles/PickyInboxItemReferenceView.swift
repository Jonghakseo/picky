//
//  PickyInboxItemReferenceView.swift
//  Picky
//
//  The inbox item a user message was written about, drawn as one quiet line
//  under the user bubble in the Pickle HUD and in Hub → Conversation: an
//  envelope and the item's title as it was when the message was sent. A click
//  opens the inbox page with that item selected, the way `picky://inbox/<id>`
//  does. It is a reference, not a primary action, so it never takes Action Blue.
//

import SwiftUI

struct PickyInboxItemReferenceView: View {
    enum Style {
        case hud
        case hub
    }

    let reference: PickyInboxItemReference
    var style: Style = .hud
    /// Space above the line, so the gap matches the screen-context thumbnails.
    var topSpacing: CGFloat = 0
    var onOpen: (String) -> Void = { id in
        if let url = PickyDeepLink.inboxItemURL(id: id) { PickyDeepLinkDispatcher.shared.handle(url) }
    }

    @State private var isHovered = false

    var body: some View {
        Button {
            onOpen(reference.id)
        } label: {
            HStack(spacing: DS.Spacing.space1) {
                Image(systemName: "envelope")
                    .font(font(weight: .regular))
                Text(verbatim: reference.title)
                    .font(font(weight: .regular))
                    .underline(isHovered)
                    .lineLimit(1)
                    .truncationMode(.tail)
            }
            .foregroundColor(isHovered ? secondaryColor : tertiaryColor)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { isHovered = $0 }
        .padding(.top, topSpacing)
        .help(L10n.t("hud.inboxReference.open"))
        .accessibilityLabel(L10n.t("hud.inboxReference.accessibilityLabel", reference.title))
    }

    private func font(weight: Font.Weight) -> Font {
        switch style {
        case .hud: .system(size: PickyHUDTypography.Size.status, weight: weight)
        case .hub: .system(size: PickyHubTheme.Typography.caption, weight: weight)
        }
    }

    private var tertiaryColor: Color {
        style == .hud ? DS.Colors.textTertiary : PickyHubTheme.Colors.textTertiary
    }

    private var secondaryColor: Color {
        style == .hud ? DS.Colors.textSecondary : PickyHubTheme.Colors.textSecondary
    }
}
