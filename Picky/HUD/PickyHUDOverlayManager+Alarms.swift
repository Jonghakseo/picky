//
//  PickyHUDOverlayManager+Alarms.swift
//  Picky
//
//  Hands the notice panels what an alarm card needs to sit next to each
//  display's dock: the HUD panel frame while the dock shows, and its side.
//

import AppKit

@MainActor
extension PickyHUDOverlayManager {
    func attachAlarms(_ store: PickyAlarmStore) {
        noticePanels.attachAlarms(.init(
            store: store,
            hudPanelFrame: { [weak self] displayID in
                guard let entry = self?.panelsByDisplayID[displayID],
                      entry.panel.isVisible, !entry.placement.isMinimized
                else { return nil }
                return entry.panel.frame
            },
            dockSide: { [weak self] in self?.position(for: $0).side ?? .right }
        ))
    }
}
