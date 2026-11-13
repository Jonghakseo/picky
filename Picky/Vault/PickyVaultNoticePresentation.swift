//
//  PickyVaultNoticePresentation.swift
//  Picky
//
//  The corner card of a use that waits out its "notify, then use" seconds (docs/vault-implementation.md 5.3): which item, who
//  asked and for what, and how long is left. The card counts down against the Host's `firesAt`, so the number and the bar need no
//  message from the Host between its snapshots.
//

import Foundation

struct PickyVaultNoticePresentation: Equatable, Sendable {
    let id: String
    let title: String
    let detail: String
    /// Whole seconds left, rounded up, never below zero.
    let remainingSeconds: Int
    /// The share of the wait that is left, 1 at the start and 0 when the time is up.
    let fractionLeft: Double

    init(_ notice: PickyVaultNotice, now: Date) {
        id = notice.id
        let remaining = max(0, notice.firesAt.timeIntervalSince(now))
        remainingSeconds = Int(remaining.rounded(.up))
        let total = notice.firesAt.timeIntervalSince(notice.startedAt)
        fractionLeft = total > 0 ? min(1, remaining / total) : 0
        title = L10n.t("vault.notice.title", notice.itemName)
        detail = L10n.t("vault.notice.detail", PickyVaultRequesterText.name(notice.requester), notice.target)
            + "\n" + L10n.t("vault.notice.countdown", Int64(remainingSeconds))
    }
}
