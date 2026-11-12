//
//  PickyUsageAccountsPresentation.swift
//  Picky
//
//  What a Hub plan-limit card says about a provider's stored accounts.
//

import Foundation

/// What a plan-limit card says about the provider's stored accounts: whose limits the bars show,
/// which other accounts could take over, and which of them to offer first.
struct PickyUsageAccountsPresentation: Equatable {
    struct Other: Equatable, Identifiable {
        let account: PickyUsageLimitsAccount
        let name: String
        /// Offered first: the account in use is nearly out and this one has the most session left.
        let isSuggested: Bool
        var id: String { account.id }
    }

    /// Nil when the daemon reports no stored accounts.
    let activeName: String?
    let others: [Other]
    let noticeLine: NoticeLine?
    /// A switch is under way, or the limits of the account just switched to are still being read.
    let isSwitching: Bool

    struct NoticeLine: Equatable {
        let tone: PickyHubInlineStatusTone
        let message: String
    }

    /// An account with at most this share of its session left is not suggested as the one to switch to.
    static let suggestionMinimumRemainingPercent = 30

    /// `isRefreshing`: the limits are being read again, so the card may still show the account from before a switch.
    init(accounts: [PickyUsageLimitsAccount] = [], notice: PickyPiOAuthNotice? = nil, isSwitching: Bool = false, isRefreshing: Bool = false) {
        self.isSwitching = isSwitching || (isRefreshing && notice != nil)
        let name: (PickyUsageLimitsAccount) -> String = { account in
            if let given = account.name, !given.isEmpty { return given }
            if let label = account.label, !label.isEmpty { return label }
            let index = accounts.firstIndex { $0.accountId == account.accountId } ?? 0
            return L10n.t("settings.oauth.account.numbered", index + 1)
        }
        let active = accounts.first { $0.active }
        activeName = active.map(name)
        let waiting = accounts.filter { !$0.active }
        let activeIsNearlyOut = PickyUsageLimitTone(window: active?.session) == .danger
        let suggested = activeIsNearlyOut
            ? waiting
                .filter { !$0.needsLogin && ($0.session?.remainingPercent ?? 0) > Self.suggestionMinimumRemainingPercent }
                .max { ($0.session?.remainingPercent ?? 0) < ($1.session?.remainingPercent ?? 0) }
            : nil
        others = waiting.map { Other(account: $0, name: name($0), isSuggested: $0.accountId == suggested?.accountId) }
        switch notice {
        case .switched:
            // Until the limits are read again the card still shows the account from before the switch.
            noticeLine = isRefreshing ? nil : NoticeLine(tone: .success, message: L10n.t("usageLimits.accounts.switched"))
        case .failed(let message):
            noticeLine = NoticeLine(tone: .error, message: message)
        case .alreadyConnected, nil:
            noticeLine = active?.isSessionExhausted == true && !waiting.isEmpty
                ? NoticeLine(tone: .warning, message: L10n.t("usageLimits.accounts.limitReached"))
                : nil
        }
    }
}

