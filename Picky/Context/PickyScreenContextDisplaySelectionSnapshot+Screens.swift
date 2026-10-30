//
//  PickyScreenContextDisplaySelectionSnapshot+Screens.swift
//  Picky
//

import AppKit

extension PickyScreenContextDisplaySelectionSnapshot {
    /// Freezes the effective display IDs while topology and AppKit pointer state
    /// are still synchronous. ScreenCaptureKit may enumerate later, but it must
    /// not widen this submitted turn's context. The display under the pointer is
    /// the focused one; `fallbackFocusedDisplayID` is used when none is.
    @MainActor
    static func captureCurrentScreens(
        scope: PickyScreenContextScope,
        onlyWhenInked: Bool,
        inkCapture: PickyInkCapture?,
        displayOverrides: PickyScreenContextDisplayOverrides,
        fallbackFocusedDisplayID: CGDirectDisplayID?
    ) -> Self {
        let pointerLocation = NSEvent.mouseLocation
        let screens = NSScreen.screens
        let pointerDisplayID = screens.first(where: { $0.frame.contains(pointerLocation) })?.pickyDisplayID
        let displays = screens.compactMap { screen -> Display? in
            guard let id = screen.pickyDisplayID else { return nil }
            return .init(id: id, frame: screen.frame)
        }
        let inkGlobalPoints = (inkCapture?.strokes ?? []).flatMap { stroke in
            stroke.points.map { CGPoint(x: $0.x, y: $0.y) }
        }
        return capture(
            scope: scope,
            onlyWhenInked: onlyWhenInked,
            displays: displays,
            pointerLocation: pointerLocation,
            focusedDisplayID: pointerDisplayID ?? fallbackFocusedDisplayID,
            inkGlobalPoints: inkGlobalPoints,
            displayOverrides: displayOverrides
        )
    }
}
