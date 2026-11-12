//
//  PickyHUDChromeAutoAllowPanel.swift
//  Picky
//
//  The corner card for Chrome's "Allow remote debugging?" dialog (PickyChromeAutoAllowController): a countdown
//  the user can stop before Picky presses Allow (or Cancel, when the user chose to deny), then what happened. It sits apart from Chrome's own dialog, in the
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

    private var tone: PickyHUDNoticeTone {
        switch presentation.phase {
        case .countdown: .info
        case .allowed, .allowedInstantly: .success
        case .denied, .cancelled: .neutral
        case .failedPermission, .failedPress: .warning
        }
    }

    private var isFailure: Bool {
        switch presentation.phase {
        case .failedPermission, .failedPress: true
        default: false
        }
    }

    var body: some View {
        PickyHUDNoticeCard(
            tone: tone,
            glyph: .symbol(symbol),
            title: Text(verbatim: title),
            titleLineLimit: 2,
            detail: message.map { Text(verbatim: $0) },
            badge: countdownBadge,
            emphasized: isFailure,
            buttons: buttons
        ) {
            if case .countdown(let remaining, let total) = presentation.phase {
                VStack(alignment: .leading, spacing: DS.Spacing.space2) {
                    progress(remaining: remaining, total: total)
                    if !denies { alwaysButton }
                }
            }
        }
        .accessibilityLabel(L10n.t("chromeAutoAllow.card.accessibility"))
    }

    private var denies: Bool { presentation.answer == .deny }

    private var title: String {
        switch presentation.phase {
        case .countdown: L10n.t(denies ? "chromeAutoAllow.card.countdown.deny.title" : "chromeAutoAllow.card.countdown.title")
        case .allowed: L10n.t("chromeAutoAllow.card.allowed.title")
        case .allowedInstantly: L10n.t("chromeAutoAllow.card.allowedInstantly.title")
        case .denied: L10n.t("chromeAutoAllow.card.denied.title")
        case .cancelled: L10n.t(denies ? "chromeAutoAllow.card.cancelled.deny.title" : "chromeAutoAllow.card.cancelled.title")
        case .failedPermission, .failedPress: L10n.t(denies ? "chromeAutoAllow.card.failed.deny.title" : "chromeAutoAllow.card.failed.title")
        }
    }

    private var requesterLine: String {
        presentation.requester.map { L10n.t("chromeAutoAllow.card.requester.pickle", $0) } ?? L10n.t("chromeAutoAllow.card.requester.picky")
    }

    private var message: String? {
        switch presentation.phase {
        case .countdown(let remaining, _):
            requesterLine + " " + L10n.t(denies ? "chromeAutoAllow.card.countdown.deny.detail" : "chromeAutoAllow.card.countdown.detail", remaining)
        case .allowed, .denied: nil
        case .allowedInstantly: L10n.t("chromeAutoAllow.card.allowedInstantly.detail")
        case .cancelled: L10n.t("chromeAutoAllow.card.cancelled.detail")
        case .failedPermission: L10n.t(denies ? "chromeAutoAllow.card.failed.deny.permission" : "chromeAutoAllow.card.failed.permission")
        // Pressing Cancel failed: the user still picks either answer in Chrome.
        case .failedPress: L10n.t(denies ? "chromeAutoAllow.card.cancelled.detail" : "chromeAutoAllow.card.failed.press")
        }
    }

    private var symbol: String {
        switch presentation.phase {
        case .countdown: "timer"
        case .allowed, .allowedInstantly: "checkmark.circle.fill"
        case .denied: "xmark.circle.fill"
        case .cancelled: "hand.raised"
        case .failedPermission, .failedPress: "exclamationmark.triangle.fill"
        }
    }

    private var countdownBadge: Text? {
        guard case .countdown(let remaining, _) = presentation.phase else { return nil }
        return Text(verbatim: L10n.t("chromeAutoAllow.card.countdown.badge", remaining))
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

    /// Cancel or secondary actions first; the one prominent action last.
    private var buttons: [PickyHUDNoticeButton] {
        func button(_ key: String, prominent: Bool = false, _ action: PickyChromeAutoAllowAction) -> PickyHUDNoticeButton {
            PickyHUDNoticeButton(L10n.t(key), prominent: prominent) { onAction(action) }
        }
        switch presentation.phase {
        case .countdown where denies:
            return [button("chromeAutoAllow.card.cancelDeny", .cancel), button("chromeAutoAllow.card.denyNow", prominent: true, .denyNow)]
        case .countdown:
            return [button("chromeAutoAllow.card.cancel", .cancel), button("chromeAutoAllow.card.allowNow", prominent: true, .allowNow)]
        case .allowedInstantly:
            return [button("chromeAutoAllow.card.openSettings", .openSettings), button("chromeAutoAllow.card.close", .dismiss)]
        case .failedPermission:
            return [button("chromeAutoAllow.card.openPermission", .openPermission), button("chromeAutoAllow.card.close", .dismiss)]
        case .failedPress:
            return [button("chromeAutoAllow.card.close", .dismiss)]
        case .allowed, .denied, .cancelled:
            return []
        }
    }

    private var alwaysButton: some View {
        Button { onAction(.allowAlways) } label: {
            HStack(spacing: DS.Spacing.space1) {
                Image(systemName: "square")
                    .pickyFont(size: 11, weight: .regular)
                    .foregroundColor(DS.Colors.textTertiary)
                Text(verbatim: L10n.t("chromeAutoAllow.card.always"))
                    .pickyFont(size: 10.5, weight: .regular)
                    .foregroundColor(DS.Colors.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .hoverAffordance()
        .help(L10n.t("chromeAutoAllow.card.always.help"))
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
