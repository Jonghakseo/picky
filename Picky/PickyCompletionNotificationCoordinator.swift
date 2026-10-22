//
//  PickyCompletionNotificationCoordinator.swift
//  Picky
//
//  The app's share of a finished Pickle's completion: the macOS banner.
//

import Foundation

/// The Host decides where a completion goes (the main agent, a macOS banner) and sends this app a notice only
/// when the macOS channel is on. What stays here is what only the app knows: whether the Pickle's card is open,
/// in which case no banner is shown.
@MainActor
final class PickyCompletionNotificationCoordinator {
    private let notificationCenter: PickyNotificationDelivering
    private let isConversationCardVisible: (String) -> Bool
    private var shownCompletionIds = Set<String>()

    init(
        notificationCenter: PickyNotificationDelivering = PickySystemNotificationCenter(),
        isConversationCardVisible: @escaping (String) -> Bool = { _ in false }
    ) {
        self.notificationCenter = notificationCenter
        self.isConversationCardVisible = isConversationCardVisible
    }

    /// Shows the banner for a completion once. The completion is consumed even when the card is open, so a
    /// notice the Host repeats after the card closes cannot emit a delayed banner.
    func show(_ notice: PickyCompletionNotice) {
        guard shownCompletionIds.insert(notice.completionId).inserted,
              !isConversationCardVisible(notice.sessionId) else { return }
        let notification = PickyCompletionNotificationRoutingPolicy.macOSNotification(for: notice)
        notificationCenter.deliver(
            title: notification.title,
            body: notification.body,
            identifier: notification.identifier
        )
    }
}
