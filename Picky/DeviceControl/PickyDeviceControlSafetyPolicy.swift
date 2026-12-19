//
//  PickyDeviceControlSafetyPolicy.swift
//  Picky
//
//  Pure rules the executor applies before it touches another app: which engine route a bundle
//  takes, which apps and key combos are never operated (docs/device-control-design.md 8.5).
//

import Foundation

enum PickyDeviceControlSafetyPolicy {
    /// Chromium browsers. Their pages do not answer accessibility input (plan 2.6); Chrome's go through picky chrome.
    static let browserBundleIDs: Set<String> = ["com.google.Chrome", "com.microsoft.edgemac", "com.brave.Browser"]

    /// Password managers and Apple's password and keychain apps, each by the identifier its maker ships in every edition we
    /// found (Mac App Store, direct download, Setapp; docs/device-control-design.md 8.5 lists the sources). An entry also
    /// covers the identifiers under it (`matches`), so a vendor that ships only password managers is listed by its prefix:
    /// that catches helpers, betas, and the next major version (`com.lastpass.helper`, `com.agilebits.onepassword8`), which
    /// an exact list let through (sur-cai/macos-computer-use-kit 557cba7d). A vendor that also ships other apps is listed
    /// by its password manager's own identifiers (Keeper, RoboForm, Secrets).
    static let passwordManagerBundleIDs: Set<String> = [
        "com.agilebits", "com.bitwarden", "com.lastpass", "com.dashlane",
        "com.nordpass", "com.nordsec.nordpass",
        "com.keepersecurity.safari", "com.callpod.keepermac",
        "in.sinew", "org.keepassxc", "org.keepassx", "com.markmcguill.strongbox", "me.proton.pass",
        "com.sibersystems.RoboForm", "com.sibersystems.RoboFormMac", "com.hicknhacksoftware.MacPass",
        "com.outercorner.Secrets", "com.outercorner.Secrets-safari", "com.keepassium", "com.mseven",
        "com.bitdefender.securepass", "com.kaspersky.kpm",
        "com.zoho.vault", "com.keepsolid.passwarden", "com.safeincloud", "com.pcloud.pcloudPass",
        "net.zetetic.Strip", "pw.buttercup", "net.antelle.keeweb", "app.padloc",
        "com.apple.keychainaccess",
        // One per line: GitGuardian takes a string that follows an id with the word password in it for a hardcoded password.
        "com.1password",
        "com.keepersecurity.passwordmanager",
        "com.symantec.NortonPasswordManager",
        "com.eset.passwordmanager",
        "com.avira.passwordmanager",
        "com.apple.Passwords",
    ]

    /// Terminals, password managers, and system authentication or permission surfaces.
    static let blockedBundleIDs: Set<String> = passwordManagerBundleIDs.union([
        "com.apple.Terminal", "com.googlecode.iterm2", "com.mitchellh.ghostty", "dev.warp.Warp-Stable",
        "net.kovidgoyal.kitty", "io.alacritty", "com.github.wez.wezterm", "org.tabby", "co.zeit.hyper",
        "com.apple.systempreferences", "com.apple.SecurityAgent", "com.apple.loginwindow",
        "com.apple.LocalAuthentication.UIAgent",
    ])

    /// Whether `bundleID` is one of `entries`, sits under one, or is one's Setapp edition: `com.lastpass` covers
    /// `com.lastpass.helper` but not `com.lastpassword`, and `com.hicknhacksoftware.MacPass` covers
    /// `com.hicknhacksoftware.MacPass-setapp` and its helpers, the names Setapp requires for an app it sells
    /// (docs.setapp.com "Set an app bundle ID"). Bundle identifiers are compared without case, as macOS treats them. The
    /// user's own block list is read the same way.
    static func matches(bundleID: String, anyOf entries: some Sequence<String>) -> Bool {
        let bundle = bundleID.lowercased()
        return entries.contains { entry in
            let needle = entry.lowercased()
            guard !needle.isEmpty else { return false }
            return [needle, needle + "-setapp"].contains { bundle == $0 || bundle.hasPrefix($0 + ".") }
        }
    }

    /// Why these files may not be uploaded, or nil. Each must be an absolute path to a regular file (not a folder or
    /// a link). Nothing hidden (a path part starting with "."), and nothing from keychains, browser profiles and
    /// cookies, or Picky's and the engine's own data: those hold sign-ins and keys, not documents a page asks for.
    /// The kind of each path is read with `lstat`, not `FileManager.attributesOfItem`: that also reads extended
    /// attributes, which in Downloads, Documents, or Desktop raises macOS's folder access question and holds the calling
    /// thread (the main actor) until the user answers it (measured 2026-12-16 in a VM: ten minutes). `lstat` asks nothing.
    static func uploadRefusal(_ files: [String], home: String = NSHomeDirectory()) -> String? {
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
            var info = stat()
            guard lstat(path, &info) == 0 else { return "\(path) does not exist." }
            guard info.st_mode & S_IFMT == S_IFREG else { return "\(path) is not a regular file (a folder or a link)." }
        }
        return nil
    }

    static func userBlockedDetail(_ bundleID: String) -> String {
        "You blocked \(bundleID) in Picky settings, so Picky does not operate it."
    }

    static func browserDetail(_ bundleID: String) -> String {
        bundleID == "com.google.Chrome"
            ? "Google Chrome pages are operated with picky chrome (list_pages, take_snapshot, click), not picky device."
            : "Picky does not operate pages in \(bundleID). Use Google Chrome through picky chrome, or Safari through picky device."
    }

    /// Picky itself is always blocked, whatever its bundle identifier is in this build.
    static func isBlocked(bundleID: String, pickyBundleID: String?) -> Bool {
        if matches(bundleID: bundleID, anyOf: blockedBundleIDs) { return true }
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

    /// Why an authorize or indicate step `picky chrome` sends cannot be allowed, apart from the turned-off setting and the
    /// block lists (design 8.10).
    static func surfaceCheckRefusal(_ step: PickyDeviceControlStep) -> (PickyDeviceControlNext, String)? {
        guard step.app != nil else { return (.correctRequest, "\(step.op.rawValue) needs an app.") }
        if step.op == .indicate, (step.title ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return (.correctRequest, "indicate needs the tab's title.")
        }
        if step.op == .consentWatch, step.active == nil {
            return (.correctRequest, "consent_watch needs active.")
        }
        if let files = step.files, !files.isEmpty, let refusal = uploadRefusal(files) {
            return (.blockedTarget, refusal)
        }
        return nil
    }
}
