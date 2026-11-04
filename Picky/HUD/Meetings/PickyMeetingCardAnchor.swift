//
//  PickyMeetingCardAnchor.swift
//  Picky
//
//  Where the meeting card attaches: the visible chrome of the dock (and any open conversation card) on the display the user
//  is working on. It only reads the overlay manager's state; the manager itself knows nothing about meetings.
//

import AppKit

enum PickyMeetingCardAnchor {
    /// The dock chrome of the display under the pointer when its dock is shown, otherwise the first display with a shown dock.
    /// Nil while every dock is hidden or minimized.
    @MainActor
    static func resolve(in manager: PickyHUDOverlayManager) -> PickyMeetingCardPanelController.Anchor? {
        let pointerDisplayID = manager.displayID(at: NSEvent.mouseLocation)
        let candidates = manager.panelsByDisplayID.keys.sorted { lhs, rhs in
            (lhs == pointerDisplayID ? 0 : 1, lhs) < (rhs == pointerDisplayID ? 0 : 1, rhs)
        }
        for displayID in candidates {
            guard manager.isDockShown(on: displayID), let entry = manager.panelsByDisplayID[displayID], let screen = manager.screen(for: displayID) else { continue }
            let rects = PickyHUDInkPassThroughPolicy.screenRects(swiftUIFrames: entry.visibleChromeFrames, panelFrame: entry.panel.frame)
            guard let first = rects.first else { continue }
            return PickyMeetingCardPanelController.Anchor(
                chrome: rects.dropFirst().reduce(first) { $0.union($1) },
                visibleFrame: screen.visibleFrame,
                dockSide: manager.position(for: displayID).side
            )
        }
        return nil
    }
}
