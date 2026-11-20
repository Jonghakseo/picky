//
//  PickyHUDOverlayManager+Inbox.swift
//  Picky
//
//  Connects the mailbox's arrival notice to the docks: an arrival shows inside every dock that is on screen, and
//  becomes a macOS banner only while every dock is hidden or minimized.
//

import AppKit
import Combine

@MainActor
extension PickyHUDOverlayManager {
    func attachInbox(
        arrivals: AnyPublisher<PickyInboxItemSummary, Never>,
        isEnabled: @escaping () -> Bool,
        sourceLabel: @escaping (PickyInboxSource) -> String,
        postBanner: @escaping (PickyInboxArrivalBanner) -> Void,
        openItem: @escaping (String) -> Void
    ) {
        inboxArrivalNotices = PickyInboxArrivalNoticePresenter(
            environment: .init(
                arrivals: arrivals,
                isEnabled: isEnabled,
                isDockShown: { [weak self] in
                    guard let self else { return false }
                    return self.panelsByDisplayID.keys.contains { self.isDockShown(on: $0) }
                },
                sourceLabel: sourceLabel,
                postBanner: postBanner,
                openItem: openItem,
                isToldByDock: { [weak self] item in
                    guard let self, let meetingID = item.source.meetingId,
                          let row = self.noticePanels.dockMeetingState.presentation, row.meetingID == meetingID,
                          case .upcoming(_, _, let briefing, _) = row.phase else { return false }
                    // The row is about to say the briefing is ready (or already does); the post is that briefing.
                    return briefing == .ready || briefing == .preparing
                }
            ),
            state: dockMailState
        )
    }
}
