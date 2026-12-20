//
//  PickyDeviceControlAppWindows.swift
//  Picky
//
//  The other windows of the app a step names: a popup or menu it opened (Telegram's attach menu is its own window, not
//  part of the chat window's tree), an alert, a floating panel. A snapshot shows them below the window, a selector
//  without a window looks in them first, and an input that opened one counts as a change (design 8.13).
//

import CoreGraphics
import Foundation

nonisolated enum PickyDeviceControlAppWindows {
    enum Kind: String, Sendable {
        case menu, dialog, panel, popup
    }

    struct Auxiliary: Equatable, Sendable {
        var window: PickyCuaWindowInfo
        var kind: Kind
    }

    /// At most this many are read for one step: an app rarely shows more than one popup at a time.
    static let maxAuxiliary = 3
    /// Smaller than this in either direction is a strip or a helper window, not something to read.
    private static let minSide: CGFloat = 24
    /// `NSStatusWindowLevel` and `NSMainMenuWindowLevel`: the app's menu bar extra, not a window of its own.
    private static let menuBarLayers: Set<Int> = [24, 25]

    /// The app's on-screen windows besides `mainID` that are not windows of their own to the user, front first: those
    /// above the normal level, popups and menus (`NSPopUpMenuWindowLevel`, 101), app-modal panels (8), floating panels
    /// (3), and untitled normal-level windows in front of the main one. An alert of an app in the background sits at the
    /// normal level with no title (measured 2026-12-16; in front it was at 8). A sheet is not one: it lives in its
    /// window's tree. Screen-wide levels (1000 and up) and the window-sharing indicator are not the app's.
    /// Without a main window in `candidates` (`mainID` -1), untitled normal-level windows count wherever they are.
    static func auxiliary(of candidates: [PickyCuaWindowInfo], besides mainID: Int) -> [Auxiliary] {
        let main = candidates.first { $0.windowID == mainID }
        return candidates
            .filter { window in
                guard window.windowID != mainID, window.isOnScreen, window.layer >= 0, window.layer < 1000,
                      !menuBarLayers.contains(window.layer), window.kind != "window_sharing_indicator" else { return false }
                guard let bounds = window.bounds, bounds.width >= minSide, bounds.height >= minSide else { return false }
                if window.layer > 0 { return true }
                return window.title.isEmpty && (main.map { window.pid == $0.pid && window.zIndex > $0.zIndex } ?? true)
            }
            .sorted { ($0.layer, $0.zIndex) > ($1.layer, $1.zIndex) }
            .prefix(maxAuxiliary)
            .map { Auxiliary(window: $0, kind: kind(layer: $0.layer)) }
    }

    static func kind(layer: Int) -> Kind {
        switch layer {
        case 100...: .menu
        case 8: .dialog
        case 0: .popup
        default: .panel
        }
    }

    /// The app's other normal windows, for a line that names them (an Open panel shown on its own is one).
    static func others(of candidates: [PickyCuaWindowInfo], besides mainID: Int) -> [PickyCuaWindowInfo] {
        candidates.filter { $0.windowID != mainID && $0.layer == 0 && $0.isOnScreen && !$0.title.isEmpty }
            .sorted { $0.zIndex > $1.zIndex }
    }

    /// `other windows: 129 "Open", 88 "Chat"`, or nil when there are none.
    static func othersLine(_ windows: [PickyCuaWindowInfo]) -> String? {
        guard !windows.isEmpty else { return nil }
        let shown = windows.prefix(5).map { "\($0.windowID) \"\($0.title.count > 60 ? String($0.title.prefix(59)) + "…" : $0.title)\"" }
        let more = windows.count > 5 ? ", …" : ""
        return "other windows: " + shown.joined(separator: ", ") + more + " (give one as --window)"
    }

    /// A real NSMenu's window has no tree of its own: its items sit under the control that opened it, in the main
    /// window's tree. A popup window whose area holds menu items the main tree already lists is that menu, shown once.
    static func isShownByMainTree(_ window: PickyCuaWindowInfo, mainElements: [PickyDeviceControlElement]) -> Bool {
        guard let bounds = window.bounds else { return false }
        return mainElements.contains { element in
            guard element.role == .menuitem, let frame = element.frame else { return false }
            return bounds.contains(CGPoint(x: frame.midX, y: frame.midY))
        }
    }
}

/// Engine answers rewritten in the words of `picky device`: the engine's tool names, element tokens, and its
/// foreground delivery (which the executor alone chooses, while the user is away, design 8.5.6) mean nothing to a
/// caller of the CLI (design 8.13).
nonisolated enum PickyDeviceControlEngineWording {
    /// The refusal or error text to show for an engine answer.
    static func detail(_ message: String, code: String?, appName: String? = nil) -> String {
        let code = code?.lowercased() ?? ""
        let app = appName ?? "The app"
        if code.contains("window_not_key") {
            if let window = focusedWindowID(in: message) {
                return "Nothing was sent: \(app)'s window \(window) holds the keyboard (an alert, a dialog, or a menu). Take a snapshot of it with --window \(window) and answer it first, or send the key there with \"window\": \"\(window)\"."
            }
            return "Nothing was sent: another window of \(app) holds the keyboard (an alert, a dialog, or a menu). Take a snapshot without --window: it lists the app's popups and other windows."
        }
        if code.contains("target_occluded") || message.contains("covers that point") {
            if let window = coveringWindowID(in: message) {
                return "Nothing was sent: a popup or menu of \(app) (window \(window)) covers that point. Choose its item by ref or by role and name (a snapshot lists it below the window), or close it with key escape."
            }
            return "Nothing was sent: another window covers that point. Act on the element instead (snapshot, then its ref)."
        }
        if code.contains("background_unavailable"), message.contains("would raise its window") {
            // Cua 0.74 on (trycua/cua#9263): a popup in a background app is chosen without opening its menu where it can be,
            // and refused where only opening the menu would do, since that brings the app's window above the user's.
            // Up to 0.78.0 a background click in the same app makes every later choice fail this way (trycua/cua#9823),
            // so the detail tells the caller to choose popups before clicking until the engine fixes it.
            return "Nothing was sent: choosing this item needs its menu open, and while \(app) is behind the user's window, opening the menu brings \(app)'s window above theirs. Ask the user to bring \(app) to the front or to choose the item themselves, then take a new snapshot. A popup in \(app) can be chosen from behind before any click in \(app): next time, set its popups first and click afterwards. This order works around a known engine issue (trycua/cua#9823) until the engine fixes it."
        }
        if code.contains("macos_cursor_overlay") || message.contains("cursor overlay") {
            return hoverUnavailable
        }
        return cliTerms(message)
    }

    static let hoverUnavailable = "Picky cannot hover in another app: it does not move a pointer there. A row whose controls show only on hover: click it with \"action\": \"show_alternate_ui\"."

    /// The engine's own words replaced by the CLI's, and its advice to deliver in the foreground dropped.
    static func cliTerms(_ message: String) -> String {
        var text = message
        let sentences = text.components(separatedBy: ". ")
        let kept = sentences.filter { !$0.contains("delivery_mode") && !$0.contains("next_call") }
        if !kept.isEmpty, kept.count < sentences.count { text = kept.joined(separator: ". ") }
        let clauses: [(String, String)] = [
            (#",? or (?:use|retry with|act with|click this item with) `?delivery_mode:? ?\"?foreground\"?`?"#, ""),
            (#"`?get_window_state`?(?: \(?with `?since[^)]*\)?)?"#, "a snapshot"),
            (#"`?list_windows`?"#, "a snapshot"),
            (#"`?element_token`?s?"#, "ref"),
            (#"`?(?:press_key|hotkey)`?"#, "a key step"),
            (#"`?type_text`?"#, "a type step"),
            (#"`?set_value`?"#, "a set step"),
            (#"`?invoke_menu`?"#, "a menu step"),
            (#"`?launch_app`?"#, "an open step"),
            (#"`?move_cursor`?"#, "a pointer hover"),
            (#"`?window_id`?"#, "window"),
        ]
        for (pattern, replacement) in clauses {
            text = text.replacingOccurrences(of: pattern, with: replacement, options: .regularExpression)
        }
        return text.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// The window the engine says holds the keyboard: `focused=Some(101862)`.
    static func focusedWindowID(in message: String) -> Int? {
        firstNumber(after: #"focused=Some\((\d+)\)"#, in: message) ?? firstNumber(after: #"window (\d+) holds focus"#, in: message)
    }

    /// The popup the engine says is over the point: `A popup or menu of this app (window 102040) covers that point`.
    static func coveringWindowID(in message: String) -> Int? {
        firstNumber(after: #"\(window (\d+)\) covers"#, in: message)
    }

    private static func firstNumber(after pattern: String, in text: String) -> Int? {
        guard let regex = try? NSRegularExpression(pattern: pattern),
              let match = regex.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)),
              let range = Range(match.range(at: 1), in: text) else { return nil }
        return Int(text[range])
    }

    /// What to say when `launch_app` failed in its launcher, or nil for any other failure. Since Cua 0.74.1 (trycua/cua#9300)
    /// the launch is made by a short-lived copy of the engine's own executable, so the app never inherits the engine's
    /// environment. When that copy does not start or answer (`error: "LAUNCH_HELPER_FAILED"`) nothing was asked of macOS,
    /// and asking again meets the same engine, so the user opens the app.
    static func launcherFailure(_ result: PickyCuaToolResult, appName: String) -> String? {
        guard case .string("LAUNCH_HELPER_FAILED")? = result.structured["error"] else { return nil }
        return "Nothing was launched: Picky's device control engine could not start its launcher. Ask the user to open \(appName), then take a snapshot."
    }

    /// `kAXErrorCannotComplete`: the app did not answer the press in time, which is what an app does while a menu it
    /// opened tracks the mouse or a modal alert runs. The press reached it.
    static func isAppBusyAnswer(_ message: String) -> Bool {
        message.contains("-25204")
    }
}
