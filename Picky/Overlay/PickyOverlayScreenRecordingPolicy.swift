//
//  PickyOverlayScreenRecordingPolicy.swift
//  Picky
//
//  Whether Picky's screen overlay (cursor buddy, bubbles, highlighter, capture
//  border, activity chips, cancel and guide pills, device-control frames) shows
//  up in screen recordings and screenshots taken by other apps.
//
//  These windows default to `sharingType = .none`: several of them are clear,
//  full-screen panels, and Screenshot's "selected window" mode would otherwise
//  pick one and save a black image holding only the Picky cursor. The setting
//  "Show overlay in screen recordings" switches them to `.readOnly` so a
//  recording of a conversation with Picky shows what the user saw.
//
//  Picky's own screenshots for the model do not depend on this: every window
//  here is also a `PickyScreenCaptureExcludedWindow`, which
//  `CompanionScreenCaptureUtility.contextCaptureExcludedWindowIDs` removes from
//  the ScreenCaptureKit filter whatever its sharing type.
//

import AppKit

/// A Picky overlay window whose sharing type follows the
/// "Show overlay in screen recordings" setting. Kept out of Picky's own context
/// capture by `PickyScreenCaptureExcludedWindow` in either state.
protocol PickyScreenRecordingOverlayWindow: PickyScreenCaptureExcludedWindow {}

@MainActor
enum PickyOverlayScreenRecordingPolicy {
    /// The value the running app last applied. Overlay windows read it when they are created.
    private(set) static var showsOverlayInScreenRecordings = false

    static func sharingType(showsOverlayInScreenRecordings: Bool) -> NSWindow.SharingType {
        showsOverlayInScreenRecordings ? .readOnly : .none
    }

    /// The sharing type a newly created overlay window starts with.
    static var currentSharingType: NSWindow.SharingType {
        sharingType(showsOverlayInScreenRecordings: showsOverlayInScreenRecordings)
    }

    /// Records the setting and updates every overlay window that is already open.
    ///
    /// macOS (checked on 27.2) lets a window that was `.none` become shareable again only while
    /// the app has Screen Recording permission; without it the setter is ignored, so an overlay
    /// that is already open stays out of recordings until it is created again. Turning the
    /// setting off always takes effect at once.
    static func apply(showsOverlayInScreenRecordings shows: Bool, to windows: [NSWindow] = NSApp.windows) {
        showsOverlayInScreenRecordings = shows
        let type = sharingType(showsOverlayInScreenRecordings: shows)
        for window in windows where window is PickyScreenRecordingOverlayWindow {
            if window.sharingType != type {
                window.sharingType = type
            }
        }
    }
}
