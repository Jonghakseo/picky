//
//  PickyHUDOverlayManager+ReportSidePanel.swift
//  Picky
//
//  Where the report side panel attaches: the open card's frame on screen.
//

import AppKit

@MainActor
extension PickyHUDOverlayManager {
    /// Where `sessionID`'s card is on screen, for the report side panel.
    func reportSidePanelAnchor(for sessionID: String) -> PickyReportSidePanelController.Anchor {
        for (displayID, entry) in panelsByDisplayID
        where actualPanelVisibilityStore.openedSessionID(for: displayID) == sessionID {
            guard entry.panel.isVisible,
                  !entry.placement.isMinimized,
                  let cardFrame = entry.conversationCardFrame,
                  let screen = screen(for: displayID),
                  let screenCardFrame = PickyHUDInkPassThroughPolicy.screenRects(
                      swiftUIFrames: [cardFrame],
                      panelFrame: entry.panel.frame
                  ).first
            else { return .hidden }
            return .visible(
                cardFrame: screenCardFrame,
                visibleFrame: screen.visibleFrame,
                dockSide: position(for: displayID).side
            )
        }
        return .unavailable
    }
}
