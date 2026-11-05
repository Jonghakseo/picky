//
//  PickyMessageReferenceLineView.swift
//  Picky
//
//  What a user message was written about (an inbox item, a meeting), drawn as one quiet line under the user bubble in the
//  Pickle HUD and in Hub → Conversation: the page's icon and the title as it was when the message was sent. A click opens
//  that item. It is a reference, not a primary action, so it never takes Action Blue.
//

import SwiftUI

struct PickyMessageReferenceLineView: View {
    enum Style {
        case hud
        case hub
    }

    let systemImage: String
    let title: String
    let help: String
    let accessibilityLabel: String
    var style: Style = .hud
    /// Space above the line, so the gap matches the screen-context thumbnails.
    var topSpacing: CGFloat = 0
    let onOpen: () -> Void

    @State private var isHovered = false

    var body: some View {
        Button(action: onOpen) {
            HStack(spacing: DS.Spacing.space1) {
                Image(systemName: systemImage)
                    .font(font)
                Text(verbatim: title)
                    .font(font)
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
        .help(help)
        .accessibilityLabel(accessibilityLabel)
    }

    private var font: Font {
        switch style {
        case .hud: .system(size: PickyHUDTypography.Size.status, weight: .regular)
        case .hub: .system(size: PickyHubTheme.Typography.caption, weight: .regular)
        }
    }

    private var tertiaryColor: Color {
        style == .hud ? DS.Colors.textTertiary : PickyHubTheme.Colors.textTertiary
    }

    private var secondaryColor: Color {
        style == .hud ? DS.Colors.textSecondary : PickyHubTheme.Colors.textSecondary
    }
}
