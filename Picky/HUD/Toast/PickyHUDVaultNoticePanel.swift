//
//  PickyHUDVaultNoticePanel.swift
//  Picky
//
//  The corner card of a Vault use that waits out its seconds before it goes ahead (PickyVaultStore.notices): the item, who asked
//  and for what, a countdown, and the two answers. It is the same card as the one for Chrome's allow dialog, in the same corner,
//  so the user reads "something will happen unless I stop it" the same way. Every waiting use has its own card: one that was
//  hidden behind another could not be stopped. A card goes away only when the Host's snapshot says the use is settled; while
//  an answer is on its way the buttons wait, and when the Host did not take it the card says the use still goes ahead.
//

import AppKit
import SwiftUI

enum PickyHUDVaultNoticePanelPolicy {
    static let contentWidth = PickyHUDAlarmPanelPolicy.contentWidth
    static let inset = PickyHUDAlarmPanelPolicy.inset
    static var panelWidth: CGFloat { contentWidth + inset * 2 }
}

struct PickyHUDVaultNoticeCardView: View {
    let notice: PickyVaultNotice
    var resolution: PickyVaultNoticeResolution?
    let onAction: (PickyVaultNoticeAction) -> Void

    var body: some View {
        TimelineView(.periodic(from: .now, by: 0.25)) { context in
            card(PickyVaultNoticePresentation(notice, now: context.date))
        }
    }

    private func card(_ presentation: PickyVaultNoticePresentation) -> some View {
        let isResolving = resolution == .resolving
        return PickyHUDNoticeCard(
            tone: .info,
            glyph: .symbol("timer"),
            title: Text(verbatim: presentation.title),
            titleLineLimit: 2,
            detail: Text(verbatim: presentation.detail),
            detailLineLimit: 3,
            badge: Text(verbatim: L10n.t("vault.notice.badge", Int64(presentation.remainingSeconds))),
            buttons: [
                PickyHUDNoticeButton(L10n.t("vault.notice.cancel"), isEnabled: !isResolving) { onAction(.cancel) },
                PickyHUDNoticeButton(L10n.t("vault.notice.useNow"), prominent: true, isEnabled: !isResolving) { onAction(.useNow) },
            ]
        ) {
            VStack(alignment: .leading, spacing: DS.Spacing.space1) {
                progress(fractionLeft: presentation.fractionLeft)
                if case .failed(let action) = resolution {
                    Text(verbatim: L10n.t(action == .cancel ? "vault.notice.cancelFailed" : "vault.notice.useNowFailed"))
                        .pickyFont(size: 10.5, weight: .medium, design: .rounded)
                        .foregroundColor(DS.Colors.warningText)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .accessibilityLabel(L10n.t("vault.notice.accessibility"))
        .accessibilityValue(presentation.countdownSpoken)
    }

    private func progress(fractionLeft: Double) -> some View {
        GeometryReader { proxy in
            ZStack(alignment: .leading) {
                Capsule().fill(DS.Colors.surface3)
                Capsule().fill(DS.Colors.accent)
                    .frame(width: proxy.size.width * CGFloat(fractionLeft))
            }
        }
        .frame(height: 3)
        .accessibilityHidden(true)
    }
}

struct PickyHUDVaultNoticePanelRoot: View {
    let notices: [PickyVaultNotice]
    var resolutions: [String: PickyVaultNoticeResolution] = [:]
    let onAction: (String, PickyVaultNoticeAction) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            ForEach(notices) { notice in
                PickyHUDVaultNoticeCardView(notice: notice, resolution: resolutions[notice.id]) { onAction(notice.id, $0) }
            }
        }
        .padding(PickyHUDVaultNoticePanelPolicy.inset)
        .fixedSize(horizontal: false, vertical: true)
    }
}
