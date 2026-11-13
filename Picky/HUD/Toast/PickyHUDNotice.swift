//
//  PickyHUDNotice.swift
//  Picky
//
//  One family for every Picky notice that floats at a screen or window corner:
//  transient toasts (`PickyHUDToastView`) and the corner cards that stay until
//  the user acts (daemon health, alarm, Chrome allow). They share the tone,
//  the icon, the title/detail headline, the chrome, and the card button row.
//  Spec: design/COMPONENTS.md "HUD notice".
//

import SwiftUI

/// What a notice means. Tone colors the icon (and the border of a card that
/// waits for the user); the title still says what happened.
enum PickyHUDNoticeTone: Equatable {
    /// A completed change the user may undo (archive, PR unlink).
    case neutral
    /// Picky did something on its own or explains where something went.
    case info
    case success
    /// Something needs the user's attention (daemon failure, ringing alarm).
    case warning
    /// A requested action did not happen.
    case error

    var tint: Color {
        switch self {
        case .neutral: DS.Colors.textSecondary
        case .info: DS.Colors.accentText
        case .success: DS.Colors.successText
        case .warning: DS.Colors.warningText
        case .error: DS.Colors.destructiveText
        }
    }

    var iconBackground: Color {
        switch self {
        case .neutral: DS.Colors.surface3
        case .warning: DS.Colors.warning.opacity(PickyHUDNoticeMetrics.iconBackgroundOpacity)
        default: tint.opacity(PickyHUDNoticeMetrics.iconBackgroundOpacity)
        }
    }
}

/// The leading 22pt icon of a notice.
enum PickyHUDNoticeGlyph: Equatable {
    case symbol(String, pulsing: Bool = false)
    /// An indeterminate spinner, for a state that resolves without the user.
    case progress
}

struct PickyHUDNoticeIcon: View {
    let tone: PickyHUDNoticeTone
    let glyph: PickyHUDNoticeGlyph

    var body: some View {
        Group {
            switch glyph {
            case .symbol(let name, let pulsing):
                Image(systemName: name)
                    .pickyFont(size: 11, weight: .semibold)
                    .foregroundColor(tone.tint)
                    .pickyRepeatingPulse(isActive: pulsing, dimmedOpacity: 0.4, halfPeriod: 0.7)
                    .frame(width: PickyHUDNoticeMetrics.iconSize, height: PickyHUDNoticeMetrics.iconSize)
                    .background(Circle().fill(tone.iconBackground))
            case .progress:
                ProgressView()
                    .controlSize(.small)
                    .frame(width: PickyHUDNoticeMetrics.iconSize, height: PickyHUDNoticeMetrics.iconSize)
            }
        }
        .accessibilityHidden(true)
    }
}

/// Icon, title, and an optional detail line. Single-line notices center the
/// icon on the title; with a detail it pins to the title's first line.
struct PickyHUDNoticeHeadline: View {
    let tone: PickyHUDNoticeTone
    let glyph: PickyHUDNoticeGlyph
    let title: Text
    var titleLineLimit: Int?
    var detail: Text?
    var detailLineLimit: Int? = 2
    /// Caps the text column so a toast with an action stays compact.
    var textMaxWidth: CGFloat?

    var body: some View {
        HStack(alignment: detail == nil ? .center : .top, spacing: PickyHUDNoticeMetrics.iconTextGap) {
            PickyHUDNoticeIcon(tone: tone, glyph: glyph)
            VStack(alignment: .leading, spacing: PickyHUDNoticeMetrics.headlineLineSpacing) {
                title
                    .pickyFont(size: 11.5, weight: .semibold, design: .rounded)
                    .foregroundColor(DS.Colors.textPrimary)
                    .lineLimit(titleLineLimit)
                    .fixedSize(horizontal: false, vertical: true)
                if let detail {
                    detail
                        .pickyFont(size: 10.5, weight: .medium, design: .rounded)
                        .foregroundColor(DS.Colors.textSecondary)
                        .lineLimit(detailLineLimit)
                        .truncationMode(.tail)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .frame(maxWidth: textMaxWidth ?? .infinity, alignment: .leading)
        }
    }
}

struct PickyHUDNoticeDismissButton: View {
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: "xmark")
                .pickyFont(size: 9, weight: .semibold)
                .foregroundColor(DS.Colors.textTertiary)
                .padding(DS.Spacing.space1)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help(L10n.t("common.dismiss"))
        .accessibilityLabel(L10n.t("common.dismiss"))
    }
}

/// The shared surface. `emphasized` is for a card that waits for the user: its
/// border takes the tone. Every other notice keeps the neutral border.
struct PickyHUDNoticeChrome: ViewModifier {
    let tone: PickyHUDNoticeTone
    var emphasized = false

    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: PickyHUDNoticeMetrics.cornerRadius, style: .continuous)
        content
            .background(
                PickyHUDMaterialFill(shape: shape, fallback: DS.Colors.surface1)
                    .overlay(shape.fill(DS.Colors.surface1.opacity(0.28)))
                    .overlay(shape.strokeBorder((emphasized ? tone.tint : DS.Colors.borderSubtle).opacity(0.55), lineWidth: 0.8))
            )
            .shadow(
                color: Color.black.opacity(PickyHUDNoticeMetrics.shadowOpacity),
                radius: PickyHUDNoticeMetrics.shadowRadius,
                y: PickyHUDNoticeMetrics.shadowYOffset
            )
    }
}

extension View {
    func pickyHUDNoticeChrome(tone: PickyHUDNoticeTone, emphasized: Bool = false) -> some View {
        modifier(PickyHUDNoticeChrome(tone: tone, emphasized: emphasized))
    }
}

/// One button of a card's action row. At most one per card is prominent
/// (Action Blue); it sits last, on the trailing side.
struct PickyHUDNoticeButton: Identifiable {
    let id: String
    let title: String
    var prominent = false
    var help: String?
    /// False while the action it stands for is under way: the button stays, dimmed, and does nothing.
    var isEnabled = true
    let perform: () -> Void

    init(_ title: String, prominent: Bool = false, help: String? = nil, isEnabled: Bool = true, perform: @escaping () -> Void) {
        self.id = title
        self.title = title
        self.prominent = prominent
        self.help = help
        self.isEnabled = isEnabled
        self.perform = perform
    }
}

private struct PickyHUDNoticeButtonView: View {
    let button: PickyHUDNoticeButton

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous)
        Button(action: button.perform) {
            Text(verbatim: button.title)
                .pickyFont(size: 11.5, weight: .semibold, design: .rounded)
                .foregroundColor(button.prominent ? DS.Colors.textOnAccent : DS.Colors.textPrimary)
                .lineLimit(1)
                .frame(maxWidth: .infinity, minHeight: PickyHUDNoticeMetrics.cardButtonMinHeight)
                .background(shape.fill(button.prominent ? DS.Colors.accent : DS.Colors.surface3))
                .contentShape(shape)
        }
        .buttonStyle(.plain)
        .disabled(!button.isEnabled)
        .opacity(button.isEnabled ? 1 : 0.5)
        .hoverAffordance()
        .help(button.help ?? "")
    }
}

/// A corner card: the toast headline, optional content under the text column,
/// then one row of buttons. Stays until the user acts or the cause clears.
struct PickyHUDNoticeCard<Content: View>: View {
    let tone: PickyHUDNoticeTone
    let glyph: PickyHUDNoticeGlyph
    let title: Text
    var titleLineLimit: Int?
    var detail: Text?
    var detailLineLimit: Int?
    /// A short count or countdown beside the title ("+2", "4초").
    var badge: Text?
    var emphasized = false
    var buttons: [PickyHUDNoticeButton] = []
    var onDismiss: (() -> Void)?
    @ViewBuilder var content: () -> Content

    var body: some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            HStack(alignment: .top, spacing: DS.Spacing.space1) {
                PickyHUDNoticeHeadline(
                    tone: tone,
                    glyph: glyph,
                    title: title,
                    titleLineLimit: titleLineLimit,
                    detail: detail,
                    detailLineLimit: detailLineLimit
                )
                if let badge {
                    badge
                        .pickyFont(size: 10.5, weight: .semibold, design: .rounded)
                        .monospacedDigit()
                        .foregroundColor(tone.tint)
                        .padding(.horizontal, PickyHUDNoticeMetrics.countBadgeHorizontalInset)
                        .padding(.vertical, PickyHUDNoticeMetrics.countBadgeVerticalInset)
                        .background(Capsule(style: .continuous).fill(tone.iconBackground))
                        .padding(.top, PickyHUDNoticeMetrics.badgeTopInset)
                        .accessibilityHidden(true)
                }
                if let onDismiss {
                    PickyHUDNoticeDismissButton(action: onDismiss)
                }
            }
            content()
                .padding(.leading, PickyHUDNoticeMetrics.textColumnLeading)
            if !buttons.isEmpty {
                HStack(spacing: DS.Spacing.space1) {
                    ForEach(buttons) { PickyHUDNoticeButtonView(button: $0) }
                }
                .padding(.leading, PickyHUDNoticeMetrics.textColumnLeading)
            }
        }
        .padding(.horizontal, PickyHUDNoticeMetrics.horizontalInset)
        .padding(.vertical, PickyHUDNoticeMetrics.statusVerticalInset)
        .frame(width: PickyHUDNoticeMetrics.cardContentWidth, alignment: .leading)
        .pickyHUDNoticeChrome(tone: tone, emphasized: emphasized)
        .accessibilityElement(children: .contain)
    }
}

extension PickyHUDNoticeCard where Content == EmptyView {
    init(
        tone: PickyHUDNoticeTone,
        glyph: PickyHUDNoticeGlyph,
        title: Text,
        titleLineLimit: Int? = nil,
        detail: Text? = nil,
        detailLineLimit: Int? = nil,
        badge: Text? = nil,
        emphasized: Bool = false,
        buttons: [PickyHUDNoticeButton] = [],
        onDismiss: (() -> Void)? = nil
    ) {
        self.init(
            tone: tone, glyph: glyph, title: title, titleLineLimit: titleLineLimit,
            detail: detail, detailLineLimit: detailLineLimit, badge: badge,
            emphasized: emphasized, buttons: buttons, onDismiss: onDismiss
        ) { EmptyView() }
    }
}
