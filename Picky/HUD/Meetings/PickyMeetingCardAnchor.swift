//
//  PickyMeetingCardAnchor.swift
//  Picky
//
//  Where the meeting card attaches: the visible chrome of the dock (and any open conversation card) on the display the card
//  was opened on. Like a Pickle's conversation card it belongs to that one display and does not follow the pointer to another
//  screen. It only reads the overlay manager's state; the manager itself knows nothing about meetings.
//

import AppKit

enum PickyMeetingCardAnchor {
    /// The display a newly opened card belongs to: the one under the pointer when its dock is shown (the dock the user
    /// clicked), otherwise the first display with a shown dock. Nil while every dock is hidden or minimized. The same rule as
    /// the HUD's notice cards (`PickyHUDNoticeDisplayPolicy.cardDisplay`); the card controller keeps an open card in place.
    @MainActor
    static func openingDisplay(in manager: PickyHUDOverlayManager) -> CGDirectDisplayID? {
        let shown = manager.panelsByDisplayID.keys.sorted().filter {
            if case .shown = lookup(displayID: $0, in: manager) { true } else { false }
        }
        return PickyHUDNoticeDisplayPolicy.cardDisplay(
            preferredDisplayID: manager.displayID(at: NSEvent.mouseLocation), noticeDisplays: shown
        )
    }

    /// The dock chrome on `displayID`.
    @MainActor
    static func lookup(displayID: CGDirectDisplayID, in manager: PickyHUDOverlayManager) -> PickyMeetingCardPanelController.AnchorLookup {
        guard let entry = manager.panelsByDisplayID[displayID], let screen = manager.screen(for: displayID) else { return .disconnected }
        guard manager.isDockShown(on: displayID) else { return .hidden }
        let rects = PickyHUDInkPassThroughPolicy.screenRects(swiftUIFrames: entry.panel.anchorChromeFrames, panelFrame: entry.panel.frame)
        guard let first = rects.first else { return .hidden }
        return .shown(PickyMeetingCardPanelController.Anchor(
            chrome: rects.dropFirst().reduce(first) { $0.union($1) },
            visibleFrame: screen.visibleFrame,
            dockSide: manager.position(for: displayID).side
        ))
    }
}
