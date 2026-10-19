//
//  PickyCursorOwningView.swift
//  Picky
//
//  The one way Picky shows a cursor over an AppKit view inside SwiftUI.
//
//  A cursor rect alone loses to `NSHostingView`: SwiftUI handles
//  `cursorUpdate(with:)` for its whole tree and sets the arrow, and it gets
//  one whenever it reinstalls its tracking areas, which a hover state change
//  does. The resize handles in the review window showed their cursor for a
//  moment and then the arrow (2026-10). This view keeps the cursor rect for
//  the first frame and also owns a cursor-update tracking area, setting its
//  cursor on every cursor update and pointer move inside its bounds.
//
//  `addCursorRect` and `resetCursorRects` outside this file are rejected by
//  scripts/check-architecture-rules.js.
//

import AppKit

class PickyCursorOwningView: NSView {
    /// The cursor a subclass always shows.
    class var defaultCursor: NSCursor? { nil }

    /// Replaces `defaultCursor` for this view. Nil falls back to it.
    var cursorOverride: NSCursor? {
        didSet {
            guard cursorOverride !== oldValue else { return }
            window?.invalidateCursorRects(for: self)
            if isPointerInside { ownedCursor?.set() }
        }
    }

    /// Shown while the pointer is over the view. Nil leaves the cursor alone.
    var ownedCursor: NSCursor? { cursorOverride ?? Self.defaultCursor }

    private var cursorArea: NSTrackingArea?

    override func resetCursorRects() {
        super.resetCursorRects()
        if let ownedCursor { addCursorRect(bounds, cursor: ownedCursor) }
    }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let cursorArea { removeTrackingArea(cursorArea) }
        let area = NSTrackingArea(
            rect: .zero,
            options: [.cursorUpdate, .mouseMoved, .activeAlways, .inVisibleRect],
            owner: self,
            userInfo: nil
        )
        addTrackingArea(area)
        cursorArea = area
    }

    override func cursorUpdate(with event: NSEvent) {
        guard let ownedCursor else { return super.cursorUpdate(with: event) }
        ownedCursor.set()
    }

    override func mouseMoved(with event: NSEvent) {
        super.mouseMoved(with: event)
        // After super: a responder up the chain (the hosting view) may set its own cursor.
        if isPointerInside { ownedCursor?.set() }
    }

    /// Call from drag handlers whose drag should keep the cursor.
    func reassertOwnedCursor() {
        ownedCursor?.set()
    }

    private var isPointerInside: Bool {
        guard let window else { return false }
        return visibleRect.contains(convert(window.mouseLocationOutsideOfEventStream, from: nil))
    }
}
