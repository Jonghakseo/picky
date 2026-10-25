//
//  PickyDeviceControlWindowOccluders.swift
//  Picky
//
//  Reads which windows cover a target window, so the mascot can tell whether an element is
//  visible without raising anything. AppKit side of `PickyDeviceControlMascotPlacement`.
//

import CoreGraphics
import Foundation

enum PickyDeviceControlWindowOccluders {
    /// Frames (AX global coordinates) of the normal windows stacked above `windowID`, or nil when that
    /// window is not on screen (minimized, on another Space, or gone): there is nowhere to show anything.
    /// Picky's own windows (the overlay, the ring) never count as covering.
    static func framesAbove(windowID: Int, excludingPID ownPID: Int32 = ProcessInfo.processInfo.processIdentifier) -> [CGRect]? {
        let id = CGWindowID(windowID)
        guard let own = CGWindowListCopyWindowInfo([.optionIncludingWindow], id) as? [[String: Any]],
              own.first?[kCGWindowIsOnscreen as String] as? Bool == true,
              let above = CGWindowListCopyWindowInfo([.optionOnScreenAboveWindow, .excludeDesktopElements], id) as? [[String: Any]]
        else { return nil }
        return above.compactMap { info in
            guard (info[kCGWindowLayer as String] as? Int) == 0,
                  (info[kCGWindowAlpha as String] as? Double ?? 1) > 0,
                  (info[kCGWindowOwnerPID as String] as? Int32) != ownPID,
                  let bounds = info[kCGWindowBounds as String] as? NSDictionary,
                  let frame = CGRect(dictionaryRepresentation: bounds)
            else { return nil }
            return frame
        }
    }
}
