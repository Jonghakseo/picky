//
//  PickyHUDChromeAutoAllowPanel.swift
//  Picky
//
//  The corner card for Chrome's "Allow remote debugging?" dialog (PickyChromeAutoAllowController): a countdown
//  the user can stop before Picky presses Allow, then what happened. It sits apart from Chrome's own dialog, in the
//  alarm card's corner and chrome, so the user can tell Picky's card from Chrome's question.
//

import AppKit
import SwiftUI

enum PickyHUDChromeAutoAllowPanelPolicy {
    static let contentWidth = PickyHUDAlarmPanelPolicy.contentWidth
    static let inset = PickyHUDAlarmPanelPolicy.inset
    static var panelWidth: CGFloat { contentWidth + inset * 2 }
}

struct PickyHUDChromeAutoAllowCardView: View {
    let presentation: PickyChromeAutoAllowPresentation
    let onAction: (PickyChromeAutoAllowAction) -> Void

    private var shape: RoundedRectangle {
        RoundedRectangle(cornerRadius: PickyHUDNoticeMetrics.cornerRadius, style: .continuous)
    }

    private var isCountdown: Bool {
        if case .countdown = presentation.phase { return true }
        return false
    }

    private var tone: Color {
        switch presentation.phase {
        case .countdown: DS.Colors.accent
        case .allowed, .allowedInstantly: DS.Colors.successText
        case .cancelled: DS.Colors.textSecondary
        case .failedPermission, .failedPress: DS.Colors.warningText
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            header
            if let message {
                Text(verbatim: message)
                    .pickyFont(size: 12, weight: .regular)
                    .foregroundColor(DS.Colors.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if case .countdown(let remaining, let total) = presentation.phase {
                progress(remaining: remaining, total: total)
            }
            buttons
            if isCountdown { alwaysButton }
        }
        .padding(.horizontal, PickyHUDNoticeMetrics.horizontalInset)
        .padding(.vertical, PickyHUDNoticeMetrics.statusVerticalInset)
        .frame(width: PickyHUDChromeAutoAllowPanelPolicy.contentWidth, alignment: .leading)
        .background(
            PickyHUDMaterialFill(shape: shape, fallback: DS.Colors.surface1)
                .overlay(shape.fill(tone.opacity(isCountdown ? 0.10 : 0.05)))
                .overlay(shape.strokeBorder(tone.opacity(0.45), lineWidth: 0.8))
        )
        .shadow(color: Color.black.opacity(PickyHUDNoticeMetrics.shadowOpacity), radius: PickyHUDNoticeMetrics.shadowRadius, y: PickyHUDNoticeMetrics.shadowYOffset)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(L10n.t("chromeAutoAllow.card.accessibility"))
    }

    private var title: String {
        switch presentation.phase {
        case .countdown: L10n.t("chromeAutoAllow.card.countdown.title")
        case .allowed: L10n.t("chromeAutoAllow.card.allowed.title")
        case .allowedInstantly: L10n.t("chromeAutoAllow.card.allowedInstantly.title")
        case .cancelled: L10n.t("chromeAutoAllow.card.cancelled.title")
        case .failedPermission, .failedPress: L10n.t("chromeAutoAllow.card.failed.title")
        }
    }

    private var requesterLine: String {
        presentation.requester.map { L10n.t("chromeAutoAllow.card.requester.pickle", $0) } ?? L10n.t("chromeAutoAllow.card.requester.picky")
    }

    private var message: String? {
        switch presentation.phase {
        case .countdown(let remaining, _):
            requesterLine + " " + L10n.t("chromeAutoAllow.card.countdown.detail", remaining)
        case .allowed: nil
        case .allowedInstantly: L10n.t("chromeAutoAllow.card.allowedInstantly.detail")
        case .cancelled: L10n.t("chromeAutoAllow.card.cancelled.detail")
        case .failedPermission: L10n.t("chromeAutoAllow.card.failed.permission")
        case .failedPress: L10n.t("chromeAutoAllow.card.failed.press")
        }
    }

    private var symbol: String {
        switch presentation.phase {
        case .countdown: "timer"
        case .allowed, .allowedInstantly: "checkmark.circle.fill"
        case .cancelled: "hand.raised"
        case .failedPermission, .failedPress: "exclamationmark.triangle.fill"
        }
    }

    private var header: some View {
        HStack(spacing: DS.Spacing.space1) {
            Image(systemName: symbol)
                .pickyFont(size: 11.5, weight: .semibold)
                .foregroundColor(tone)
                .accessibilityHidden(true)
            Text(verbatim: title)
                .pickyFont(size: 12, weight: .semibold, design: .rounded)
                .foregroundColor(presentation.phase == .cancelled ? DS.Colors.textPrimary : tone)
                .lineLimit(2)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            if case .countdown(let remaining, _) = presentation.phase {
                Text(verbatim: L10n.t("chromeAutoAllow.card.countdown.badge", remaining))
                    .pickyFont(size: 12, weight: .bold, design: .rounded)
                    .monospacedDigit()
                    .foregroundColor(DS.Colors.accent)
                    .padding(.horizontal, 6) // design-token-exception: compact countdown capsule sized to the 12pt header line
                    .padding(.vertical, 1) // design-token-exception: keeps the countdown capsule inside the header line height
                    .background(Capsule(style: .continuous).fill(DS.Colors.accent.opacity(0.14)))
                    .accessibilityHidden(true)
            }
        }
    }

    private func progress(remaining: Int, total: Int) -> some View {
        GeometryReader { proxy in
            ZStack(alignment: .leading) {
                Capsule().fill(DS.Colors.surface3)
                Capsule().fill(DS.Colors.accent)
                    .frame(width: proxy.size.width * CGFloat(remaining) / CGFloat(max(total, 1)))
            }
        }
        .frame(height: 3)
        .accessibilityHidden(true)
    }

    @ViewBuilder private var buttons: some View {
        switch presentation.phase {
        case .countdown:
            HStack(spacing: DS.Spacing.space1) {
                button(L10n.t("chromeAutoAllow.card.cancel"), prominent: false, action: .cancel)
                button(L10n.t("chromeAutoAllow.card.allowNow"), prominent: true, action: .allowNow)
            }
        case .allowedInstantly:
            HStack(spacing: DS.Spacing.space1) {
                button(L10n.t("chromeAutoAllow.card.openSettings"), prominent: false, action: .openSettings)
                button(L10n.t("chromeAutoAllow.card.close"), prominent: false, action: .dismiss)
            }
        case .failedPermission:
            HStack(spacing: DS.Spacing.space1) {
                button(L10n.t("chromeAutoAllow.card.openPermission"), prominent: false, action: .openPermission)
                button(L10n.t("chromeAutoAllow.card.close"), prominent: false, action: .dismiss)
            }
        case .failedPress:
            button(L10n.t("chromeAutoAllow.card.close"), prominent: false, action: .dismiss)
        case .allowed, .cancelled:
            EmptyView()
        }
    }

    private var alwaysButton: some View {
        Button { onAction(.allowAlways) } label: {
            HStack(spacing: 6) {
                Image(systemName: "square")
                    .pickyFont(size: 12, weight: .regular)
                    .foregroundColor(DS.Colors.textTertiary)
                Text(verbatim: L10n.t("chromeAutoAllow.card.always"))
                    .pickyFont(size: 11, weight: .regular)
                    .foregroundColor(DS.Colors.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .hoverAffordance()
        .help(L10n.t("chromeAutoAllow.card.always.help"))
    }

    private func button(_ title: String, prominent: Bool, action: PickyChromeAutoAllowAction) -> some View {
        Button { onAction(action) } label: {
            Text(verbatim: title)
                .pickyFont(size: 11.5, weight: .semibold, design: .rounded)
                .foregroundColor(prominent ? DS.Colors.textOnAccent : DS.Colors.textPrimary)
                .frame(maxWidth: .infinity, minHeight: 24)
                .background(
                    RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous)
                        .fill(prominent ? DS.Colors.accent : DS.Colors.surface3)
                )
                .contentShape(RoundedRectangle(cornerRadius: DS.CornerRadius.control, style: .continuous))
        }
        .buttonStyle(.plain)
        .hoverAffordance()
    }
}

struct PickyHUDChromeAutoAllowPanelRoot: View {
    let presentation: PickyChromeAutoAllowPresentation
    let onAction: (PickyChromeAutoAllowAction) -> Void

    var body: some View {
        PickyHUDChromeAutoAllowCardView(presentation: presentation, onAction: onAction)
            .padding(PickyHUDChromeAutoAllowPanelPolicy.inset)
            .fixedSize(horizontal: false, vertical: true)
    }
}
