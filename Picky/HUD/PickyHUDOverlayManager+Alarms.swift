//
//  PickyHUDOverlayManager+Alarms.swift
//  Picky
//
//  Tells the notice panels which displays show their dock, so a ringing or
//  missed alarm appears inside the dock there and in a corner panel only
//  while every dock is hidden or minimized.
//

import AppKit

@MainActor
extension PickyHUDOverlayManager {
    func attachAlarms(_ store: PickyAlarmStore) {
        noticePanels.attachAlarms(.init(
            store: store,
            isDockShown: { [weak self] in self?.isDockShown(on: $0) ?? false }
        ))
    }

    /// True while the display shows its dock: visible and not minimized.
    func isDockShown(on displayID: CGDirectDisplayID) -> Bool {
        guard let entry = panelsByDisplayID[displayID] else { return false }
        return entry.panel.isVisible && !entry.placement.isMinimized
    }
}
