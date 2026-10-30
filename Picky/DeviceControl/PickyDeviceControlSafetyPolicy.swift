//
//  PickyDeviceControlSafetyPolicy.swift
//  Picky
//
//  Pure rules the executor applies before it touches another app: which engine route a bundle
//  takes, which apps and key combos are never operated (docs/device-control-design.md 8.5).
//

import Foundation

enum PickyDeviceControlRoute: Equatable, Sendable {
    /// Accessibility tools: `get_window_state`, `click`, `set_value`, `type_text`, ...
    case accessibility
    /// Chromium page tools over CDP: `get_browser_state`, `browser_click`, ...
    case browser
}

enum PickyDeviceControlSafetyPolicy {
    static let browserBundleIDs: Set<String> = ["com.google.Chrome", "com.microsoft.edgemac", "com.brave.Browser"]

    /// Terminals, password managers, and system authentication or permission surfaces.
    static let blockedBundleIDs: Set<String> = [
        "com.apple.Terminal", "com.googlecode.iterm2", "com.mitchellh.ghostty", "dev.warp.Warp-Stable",
        "net.kovidgoyal.kitty", "io.alacritty", "com.github.wez.wezterm", "org.tabby", "co.zeit.hyper",
        "com.1password.1password", "com.agilebits.onepassword7", "com.bitwarden.desktop", "com.apple.Passwords",
        "com.apple.systempreferences", "com.apple.keychainaccess", "com.apple.SecurityAgent", "com.apple.loginwindow",
    ]

    /// Why these files may not be uploaded, or nil. Each must be an absolute path to a regular file (not a folder or
    /// a link). Nothing hidden (a path part starting with "."), and nothing from keychains, browser profiles and
    /// cookies, or Picky's and the engine's own data: those hold sign-ins and keys, not documents a page asks for.
    static func uploadRefusal(_ files: [String], home: String = NSHomeDirectory(), fileManager: FileManager = .default) -> String? {
        let guarded = [
            "Library/Keychains", "Library/Cookies", "Library/Application Support/Google/Chrome",
            "Library/Application Support/BraveSoftware", "Library/Application Support/Microsoft Edge",
            "Library/Application Support/Picky", "Library/Application Support/CuaDriver",
        ].map { (home as NSString).appendingPathComponent($0) + "/" }
        for file in files {
            guard file.hasPrefix("/") else { return "\(file) is not an absolute path." }
            let path = (file as NSString).standardizingPath
            if path.split(separator: "/").contains(where: { $0.hasPrefix(".") }) || guarded.contains(where: { path.hasPrefix($0) }) {
                return "Picky does not upload \(path): it is hidden, or holds sign-ins or keys (keychains, browser profiles, Picky's own data)."
            }
            guard let type = try? fileManager.attributesOfItem(atPath: path)[.type] as? FileAttributeType else { return "\(path) does not exist." }
            guard type == .typeRegular else { return "\(path) is not a regular file (a folder or a link)." }
        }
        return nil
    }

    static func route(forBundleID bundleID: String) -> PickyDeviceControlRoute {
        browserBundleIDs.contains(bundleID) ? .browser : .accessibility
    }

    /// Picky itself is always blocked, whatever its bundle identifier is in this build.
    static func isBlocked(bundleID: String, pickyBundleID: String?) -> Bool {
        if blockedBundleIDs.contains(bundleID) { return true }
        if let pickyBundleID, bundleID == pickyBundleID { return true }
        return false
    }

    /// A key combo split into modifiers and one key. `nil` for an empty or malformed combo.
    struct KeyCombo: Equatable, Sendable {
        var modifiers: [String]
        var key: String
    }

    private static let modifierAliases: [String: String] = [
        "cmd": "cmd", "command": "cmd", "meta": "cmd", "super": "cmd",
        "ctrl": "ctrl", "control": "ctrl",
        "alt": "option", "option": "option", "opt": "option",
        "shift": "shift", "fn": "fn",
    ]

    /// Spellings of one key, mapped to the name the engine takes. The deny list reads the parsed
    /// combo, so it sees the same name the dispatcher sends.
    private static let keyAliases: [String: String] = [
        "enter": "return", "esc": "escape", "backspace": "delete",
        "arrowleft": "left", "arrowright": "right", "arrowup": "up", "arrowdown": "down",
        "page_up": "pageup", "page-up": "pageup", "pgup": "pageup",
        "page_down": "pagedown", "page-down": "pagedown", "pgdn": "pagedown",
    ]

    /// `key` is already canonical (what `parseCombo` returns); other spellings map to the engine's name.
    static func engineKeyName(_ key: String) -> String { keyAliases[key] ?? key }

    static func parseCombo(_ combo: String) -> KeyCombo? {
        let parts = combo.lowercased().split(separator: "+", omittingEmptySubsequences: false)
            .map { $0.trimmingCharacters(in: .whitespaces) }
        guard let last = parts.last, !last.isEmpty, !parts.contains(where: \.isEmpty) else { return nil }
        var modifiers: [String] = []
        for part in parts.dropLast() {
            guard let modifier = modifierAliases[part] else { return nil }
            if !modifiers.contains(modifier) { modifiers.append(modifier) }
        }
        guard modifierAliases[last] == nil else { return nil }
        return KeyCombo(modifiers: modifiers, key: engineKeyName(last))
    }

    /// Address bar and tab switching are how a page ends up somewhere the user did not ask for.
    /// The reason is user-readable English for the step detail.
    static func refusalReason(forCombo combo: KeyCombo) -> String? {
        let mods = Set(combo.modifiers)
        let key = engineKeyName(combo.key)
        let command = mods.contains("cmd")
        let control = mods.contains("ctrl")
        if (command || control), key == "l" { return "Address bar shortcuts are not sent." }
        if command, !mods.contains("option"), !mods.contains("ctrl"), key.count == 1, ("1"..."9").contains(key) {
            return "Tab switching shortcuts are not sent."
        }
        if command, mods.isDisjoint(with: ["option", "ctrl"]), key == "[" || key == "]" {
            return "Tab switching shortcuts are not sent."
        }
        if command, mods.contains("option"), key == "left" || key == "right" {
            return "Tab switching shortcuts are not sent."
        }
        if control, key == "tab" || key == "pageup" || key == "pagedown" { return "Tab switching shortcuts are not sent." }
        return nil
    }
}
