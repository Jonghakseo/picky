//
//  PickyPanelWindowing.swift
//  Picky
//
//  Shows a kept panel on the Space the user is looking at, and replaces its window when the window server left it off that Space.
//

import AppKit

/// How a floating panel gets on and off the screen. Tests replace it so that no window reaches the desktop.
@MainActor
struct PickyPanelWindowing {
    var orderFront: (NSWindow) -> Void
    var orderOut: (NSWindow) -> Void = { $0.orderOut(nil) }
    var isVisible: (NSWindow) -> Bool = { $0.isVisible }
    /// Whether the window server put the window on the Space the user is looking at.
    var isOnActiveSpace: (NSWindow) -> Bool = { $0.isOnActiveSpace }
    var log: (String) -> Void = { Self.note($0) }

    /// Shows the panel and gives it the keyboard.
    static var takingKeyboard: Self {
        Self(orderFront: { window in
            window.makeKeyAndOrderFront(nil)
            window.orderFrontRegardless()
        })
    }

    /// Shows the panel and leaves the keyboard where it is.
    static var withoutFocus: Self {
        Self(orderFront: { $0.orderFrontRegardless() })
    }

    /// One line in the diagnostics bundle. Never pass anything the user wrote or a name the user chose.
    static func note(_ message: String) {
        PickyLog.notice(.panelVisibility, prefix: "🪟 Picky panel —", message: message)
    }

    /// Orders `panel` in. The window server can leave a reused panel out of a full-screen Space that already existed, even though the
    /// panel joins all Spaces: AppKit then calls it visible, nothing is drawn over the full-screen app, and ordering it in again does
    /// not help (seen 2026-12-01 over full-screen Slack). A new window joins every Space that exists, so the content moves to the
    /// window `rebuild` makes, with its views, their state, and the frame.
    ///
    /// `rebuild` returns an empty panel and has already made it the owner's panel, because laying out the moved content can call back
    /// into the owner. Pass nil to only order the panel in. Returns whether the window was replaced.
    @discardableResult
    func show(_ panel: NSPanel, rebuild: (() -> NSPanel)?) -> Bool {
        orderFront(panel)
        guard let rebuild, !isOnActiveSpace(panel) else { return false }
        let content = panel.contentView
        let focused = Self.focusedView(in: panel)
        let frame = panel.frame
        let replacement = rebuild()
        panel.contentView = nil
        replacement.contentView = content
        replacement.setFrame(frame, display: true)
        if let focused, focused.window === replacement { replacement.makeFirstResponder(focused) }
        orderFront(replacement)
        // After the new window is in, so that AppKit does not hand the keyboard to another Picky window in between.
        orderOut(panel)
        return true
    }

    func describe(_ panel: NSPanel?) -> String {
        guard let panel else { return "panel=none" }
        return "visible=\(isVisible(panel)) onActiveSpace=\(isOnActiveSpace(panel)) key=\(panel.isKeyWindow)"
    }

    /// The view with the cursor. A text field edits in the window's shared field editor, which stays with the old window.
    private static func focusedView(in panel: NSPanel) -> NSView? {
        if let editor = panel.firstResponder as? NSTextView, editor.isFieldEditor { return editor.delegate as? NSView }
        return panel.firstResponder as? NSView
    }
}
