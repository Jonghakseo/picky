//
//  PickyHUDVaultNoticePanel.swift
//  Picky
//
//  The corner card of a Vault use that waits out its seconds before it goes ahead (PickyVaultStore.notices): the item, who asked
//  and for what, a countdown, and the two answers. It is the same card as the one for Chrome's allow dialog, in the same corner,
//  so the user reads "something will happen unless I stop it" the same way. Every waiting use has its own card: one that was
//  hidden behind another could not be stopped.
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
    let onAction: (PickyVaultNoticeAction) -> Void

    var body: some View {
        TimelineView(.periodic(from: .now, by: 0.25)) { context in
            card(PickyVaultNoticePresentation(notice, now: context.date))
        }
    }

    private func card(_ presentation: PickyVaultNoticePresentation) -> some View {
        PickyHUDNoticeCard(
            tone: .info,
            glyph: .symbol("timer"),
            title: Text(verbatim: presentation.title),
            titleLineLimit: 2,
            detail: Text(verbatim: presentation.detail),
            detailLineLimit: 3,
            badge: Text(verbatim: L10n.t("vault.notice.badge", Int64(presentation.remainingSeconds))),
            buttons: [
                PickyHUDNoticeButton(L10n.t("vault.notice.cancel")) { onAction(.cancel) },
                PickyHUDNoticeButton(L10n.t("vault.notice.useNow"), prominent: true) { onAction(.useNow) },
            ]
        ) {
            progress(fractionLeft: presentation.fractionLeft)
        }
        .accessibilityLabel(L10n.t("vault.notice.accessibility"))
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
    let onAction: (String, PickyVaultNoticeAction) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: DS.Spacing.space2) {
            ForEach(notices) { notice in
                PickyHUDVaultNoticeCardView(notice: notice) { onAction(notice.id, $0) }
            }
        }
        .padding(PickyHUDVaultNoticePanelPolicy.inset)
        .fixedSize(horizontal: false, vertical: true)
    }
}
