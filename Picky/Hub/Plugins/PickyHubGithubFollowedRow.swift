//
//  PickyHubGithubFollowedRow.swift
//  Picky
//
//  One row of the GitHub card's "지켜보는 PR" list (docs/github-connector-plan.md 5.1): the pull request, the Pickle that follows
//  it, and the one thing worth saying about it now. A row opens its Pickle. Pure, so the choice of status can be checked directly.
//

import Foundation

struct PickyHubGithubFollowedRow: Equatable, Identifiable {
    enum Tone: Equatable { case neutral, warning, success }

    /// What the row says about the pull request. Each case has its own symbol, so none is color alone.
    struct Status: Equatable {
        let symbol: String
        let text: String
        let tone: Tone
    }

    let sessionID: String
    let number: Int
    let title: String
    /// "creatrip/api · 결제 캐시 정리 피클".
    let detail: String
    let status: Status
    let hasUnreadActivity: Bool

    var id: String { "\(sessionID)|\(number)" }

    /// What a screen reader says for the row: the pull request, where it is, what it says, and the new-activity mark in words.
    var accessibilityLabel: String {
        let base = L10n.t("hub.github.followed.row.accessibility", String(number), title, detail, status.text)
        return hasUnreadActivity ? "\(base), \(L10n.t("hud.github.pr.activity.new"))" : base
    }

    static func make(_ row: PickyGithubPullRequestStore.FollowedRow, pickleTitle: String) -> PickyHubGithubFollowedRow {
        PickyHubGithubFollowedRow(
            sessionID: row.sessionID,
            number: row.summary.number,
            title: row.summary.title,
            detail: "\(row.summary.repo) · \(pickleTitle)",
            status: status(row.summary, hasUnreadActivity: row.hasUnreadActivity),
            hasUnreadActivity: row.hasUnreadActivity
        )
    }

    /// A finished pull request says how it ended. An open one says what waits for the user first (new activity), then what blocks it.
    static func status(_ summary: PickyGithubPullRequestSummary, hasUnreadActivity: Bool) -> Status {
        // The account that is signed in now cannot see it: the Host keeps the last values and does not read it again (plan 4.5).
        if summary.isUnreadable { return Status(symbol: "eye.slash", text: L10n.t("hub.github.followed.unreadable"), tone: .warning) }
        switch summary.state {
        case .merged: return Status(symbol: "arrow.triangle.merge", text: L10n.t("hud.context.pr.state.merged"), tone: .neutral)
        case .closed: return Status(symbol: "xmark.circle", text: L10n.t("hud.context.pr.state.closed"), tone: .neutral)
        case .open: break
        }
        if hasUnreadActivity, let activity = summary.activity {
            switch activity.kind {
            case .ci: return Status(symbol: "xmark.octagon", text: L10n.t("hud.github.pr.ci.failing"), tone: .warning)
            case .review: return Status(symbol: "text.bubble", text: L10n.t("hud.github.pr.event.count.reviews", Int64(max(activity.counts.reviews, 1))), tone: .neutral)
            case .comment: return Status(symbol: "text.bubble", text: L10n.t("hud.github.pr.event.count.comments", Int64(max(activity.counts.comments, 1))), tone: .neutral)
            case .approval: return Status(symbol: "checkmark.circle", text: L10n.t("hud.github.pr.review.approved"), tone: .success)
            case .ciPassed: return Status(symbol: "checkmark.circle", text: L10n.t("hud.githubActivity.ciPassed"), tone: .success)
            case .conflict: return Status(symbol: "exclamationmark.triangle", text: L10n.t("hud.githubActivity.conflict"), tone: .warning)
            }
        }
        if summary.isDraft { return Status(symbol: "pencil.circle", text: L10n.t("hud.context.pr.state.draft"), tone: .neutral) }
        if summary.ci.state == .failing { return Status(symbol: "xmark.octagon", text: L10n.t("hud.github.pr.ci.failing"), tone: .warning) }
        switch PickyGithubChipPresentation.review(of: summary) {
        case .changesRequested: return Status(symbol: "arrow.uturn.backward.circle", text: L10n.t("hud.github.pr.review.changesRequested"), tone: .warning)
        case .approved: return Status(symbol: "checkmark.circle", text: L10n.t("hud.github.pr.review.approved"), tone: .success)
        case .waiting:
            let approvals = PickyGithubChipPresentation.approvals(of: summary)
            let text = PickyGithubChipPresentation.reviewLabel(.waiting, approvals: approvals) ?? L10n.t("hud.github.pr.review.waiting")
            return Status(symbol: (approvals?.approved ?? 0) > 0 ? "checkmark.circle" : "eye", text: text, tone: .neutral)
        case .none:
            if summary.ci.state == .running { return Status(symbol: "circle.dotted", text: L10n.t("hud.github.pr.ci.running"), tone: .neutral) }
            return Status(symbol: "arrow.triangle.pull", text: L10n.t("hud.context.pr.state.open"), tone: .neutral)
        }
    }
}
