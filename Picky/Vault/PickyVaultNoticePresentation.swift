//
//  PickyVaultNoticePresentation.swift
//  Picky
//
//  The corner card of a use that waits out its "notify, then use" seconds (docs/vault-implementation.md 5.3): which item, who
//  asked and for what, and how long is left. The card counts down against the Host's `firesAt`, so the number and the bar need no
//  message from the Host between its snapshots. The seconds show once, in the badge, and are spoken through the card's value.
//

import Foundation

struct PickyVaultNoticePresentation: Equatable, Sendable {
    let id: String
    let title: String
    let detail: String
    /// The time left as a sentence, for VoiceOver (the badge is the sighted reading).
    let countdownSpoken: String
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
        // The main agent is named by its role: its own name is the user's text, and the sentence reads the same either way.
        let who = notice.requester.kind == .pickle
            ? PickyVaultRequesterText.name(notice.requester)
            : notice.requester.taskTitle.map { L10n.t("vault.notice.requester.task", $0) } ?? L10n.t("vault.notice.requester.main")
        detail = Self.detail(who: who, notice: notice)
        countdownSpoken = L10n.t("vault.notice.countdown", Int64(remainingSeconds))
    }

    /// Who asked and what for: a request keeps its `GET host/path`; a login and an OTP registration name the page and the act in
    /// words, because the Host gives only the page. A login the Host sent without its secrets keeps the page as it is.
    private static func detail(who: String, notice: PickyVaultNotice) -> String {
        switch notice.route {
        case .browser?:
            guard let secrets = notice.secrets else { break }
            return L10n.t("vault.notice.detail.browser", who, notice.target, PickyVaultSecretText.typed(secrets))
        case .otpEnroll?:
            return L10n.t("vault.notice.detail.otpEnroll", who, notice.target)
        case .command?:
            return L10n.t("vault.notice.detail.command", who, notice.target)
        default:
            break
        }
        return L10n.t("vault.notice.detail", who, notice.target)
    }
}
