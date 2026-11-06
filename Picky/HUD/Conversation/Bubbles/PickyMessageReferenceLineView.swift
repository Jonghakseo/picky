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

    /// How loudly the line speaks. A link the app cannot find reads one step stronger than a normal reference, since
    /// it is the one the reader may need to act on; a title that has not loaded yet is a dimmed placeholder.
    enum Tone {
        case normal
        case missing
        case loading

        init(_ status: PickyComposerReferencePresentation.Status) {
            switch status {
            case .resolved: self = .normal
            case .notFound: self = .missing
            case .loading: self = .loading
            }
        }
    }

    let systemImage: String
    let title: String
    let help: String
    let accessibilityLabel: String
    var style: Style = .hud
    var tone: Tone = .normal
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
            .foregroundColor(isHovered || tone == .missing ? secondaryColor : tertiaryColor)
            .opacity(tone == .loading ? 0.55 : 1) // design-token-exception: the placeholder for a title that has not loaded stays visibly dimmer than any real line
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
