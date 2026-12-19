import CoreGraphics
import Foundation
import Testing
@testable import Picky

/// The pure rules of device control: routes, deny list, selectors, receipts, grading, and the
/// readers for Cua Driver's answers (docs/device-control-design.md 8.5).
@MainActor
struct PickyDeviceControlPolicyTests {
    // MARK: Route and deny list

    @Test func chromiumBrowsersTakeTheBrowserRouteAndEverythingElseAccessibility() {
        #expect(PickyDeviceControlSafetyPolicy.browserBundleIDs == ["com.google.Chrome", "com.microsoft.edgemac", "com.brave.Browser"])
    }

    @Test(arguments: [
        "com.apple.Terminal", "com.googlecode.iterm2", "com.mitchellh.ghostty", "dev.warp.Warp-Stable",
        "com.1password.1password", "com.bitwarden.desktop", "com.apple.systempreferences",
        "com.apple.keychainaccess", "com.apple.SecurityAgent", "com.apple.loginwindow", "com.example.picky.dev",
        "com.apple.Passwords", "com.github.wez.wezterm", "org.tabby", "co.zeit.hyper",
    ])
    func blockedAppsIncludeThisBuildOfPicky(bundleID: String) {
        #expect(PickyDeviceControlSafetyPolicy.isBlocked(bundleID: bundleID, pickyBundleID: "com.example.picky.dev"))
    }

    @Test func ordinaryAppsAreNotBlocked() {
        #expect(!PickyDeviceControlSafetyPolicy.isBlocked(bundleID: "com.apple.TextEdit", pickyBundleID: "com.example.picky.dev"))
        #expect(!PickyDeviceControlSafetyPolicy.isBlocked(bundleID: "com.google.Chrome", pickyBundleID: nil))
    }

    /// A password manager's helper, beta, or next major version has its own bundle id under the vendor's prefix.
    @Test(arguments: [
        "com.lastpass.helper", "com.agilebits.onepassword8", "com.1password.1password-beta", "com.bitwarden.desktop",
        "com.dashlane.dashlanephonefinal", "com.nordpass.macos.NordPass", "com.apple.LocalAuthentication.UIAgent", "COM.LastPass.LastPass",
    ])
    func passwordManagersAreBlockedByVendor(bundleID: String) {
        #expect(PickyDeviceControlSafetyPolicy.isBlocked(bundleID: bundleID, pickyBundleID: nil))
    }

    @Test(arguments: ["com.lastpassword.app", "com.agilebitsy.notes", "org.lastpass.helper", "com.apple.LocalAuthentication", "com.apple.TerminalHelper"])
    func identifiersThatOnlyLookLikeABlockedOnePass(bundleID: String) {
        #expect(!PickyDeviceControlSafetyPolicy.isBlocked(bundleID: bundleID, pickyBundleID: nil))
    }

    /// Identifiers the makers ship (App Store lookup, Homebrew casks, the apps' Info.plist), including editions whose
    /// prefix differs from the vendor's main one: NordPass from its site, Keeper from the App Store, Apple's menu bar item.
    @Test(arguments: [
        "com.nordsec.nordpass", "com.lastpass.lastpassmacdesktop",
        "com.callpod.keepermac.lite", "com.keepersecurity.safari.keeperfill",
        "in.sinew.Enpass-Desktop", "in.sinew.Walletx", "org.keepassxc.keepassxc", "org.keepassx.keepassxc",
        "com.markmcguill.strongbox", "com.markmcguill.strongbox.mac.pro", "me.proton.pass.electron", "me.proton.pass.catalyst",
        "com.SiberSystems.RoboForm", "com.sibersystems.RoboFormMac", "com.hicknhacksoftware.MacPass",
        "com.outercorner.Secrets", "com.outercorner.Secrets-safari", "com.keepassium.ios.pro", "com.mseven.msecuremac",
        "com.bitdefender.securepass", "com.kaspersky.kpm",
        "com.zoho.vault.mac", "com.keepsolid.passwarden", "com.safeincloud.Safe-In-Cloud.OSX",
        "com.pcloud.pcloudPass", "net.zetetic.Strip.mac", "pw.buttercup.desktop", "net.antelle.keeweb", "app.padloc",
        "com.apple.keychainaccess",
        // One per line: GitGuardian takes a string that follows an id with the word password in it for a hardcoded password.
        "com.nordpass.safari.app.password.manager",
        "com.agilebits.onepassword7",
        "com.apple.Passwords.MenuBarExtra",
        "com.keepersecurity.passwordmanager",
        "com.symantec.NortonPasswordManager.combined",
        "com.eset.passwordmanager",
        "com.avira.passwordmanager.PWMSafari",
    ])
    func passwordManagersAreBlockedInEveryEdition(bundleID: String) {
        #expect(PickyDeviceControlSafetyPolicy.isBlocked(bundleID: bundleID, pickyBundleID: nil))
    }

    /// Setapp sells an app as `<identifier>-setapp`, with its helpers under that name.
    @Test(arguments: [
        "com.hicknhacksoftware.MacPass-setapp", "com.hicknhacksoftware.MacPass-setapp.Helper", "com.outercorner.Secrets-setapp",
        "in.sinew.Enpass-Desktop-setapp", "com.markmcguill.strongbox.mac-setapp",
    ])
    func setappEditionsOfPasswordManagersAreBlocked(bundleID: String) {
        #expect(PickyDeviceControlSafetyPolicy.isBlocked(bundleID: bundleID, pickyBundleID: nil))
    }

    /// Other apps from a password manager's maker, password generators, and names that only start like a listed one.
    @Test(arguments: [
        "com.keepersecurity.chat.mac", "com.sibersystems.gs-server", "com.outercorner.Stickers", "com.outercorner.Shopie",
        "com.nordvpn.NordVPN", "me.proton.simplelogin.macos", "co.kartens.pgm",
        "com.hicknhacksoftware.MacPass-setappx", "com.bjango.istatmenus-setapp", "com.apple.Notes",
        "com.ramdankorkelia.RandomPasswordGenerator",
        "com.hicknhacksoftware.MacPassword",
    ])
    func neighboursOfPasswordManagersPass(bundleID: String) {
        #expect(!PickyDeviceControlSafetyPolicy.isBlocked(bundleID: bundleID, pickyBundleID: nil))
    }

    @Test func anAppTheUserBlocksIsAlsoBlockedInItsSetappEdition() {
        let blocked = ["com.bjango.istatmenus"]
        #expect(PickyDeviceControlSafetyPolicy.matches(bundleID: "com.bjango.istatmenus-setapp", anyOf: blocked))
        #expect(PickyDeviceControlSafetyPolicy.matches(bundleID: "com.bjango.iStatMenus-setapp.status", anyOf: blocked))
        #expect(!PickyDeviceControlSafetyPolicy.matches(bundleID: "com.bjango.istatmenus-lite", anyOf: blocked))
    }

    @Test(arguments: [
        "cmd+l", "ctrl+l", "cmd+1", "cmd+9", "cmd+[", "cmd+]", "cmd+option+left", "cmd+option+right", "ctrl+tab", "command+L",
        // The arrow spellings the dispatcher turns into left and right.
        "cmd+option+arrowleft", "cmd+alt+arrowright", "Command+Option+ArrowLeft",
        // Ctrl+PageUp/PageDown switch tabs in Chromium; the engine names these keys pageup and pagedown.
        "ctrl+pageup", "ctrl+pagedown", "control+page_down", "ctrl+shift+pageup",
    ])
    func addressBarAndTabSwitchingCombosAreRefused(combo: String) throws {
        let parsed = try #require(PickyDeviceControlSafetyPolicy.parseCombo(combo))
        #expect(PickyDeviceControlSafetyPolicy.refusalReason(forCombo: parsed) != nil)
    }

    @Test(arguments: ["enter", "cmd+s", "shift+tab", "tab", "cmd+c", "option+left", "option+arrowleft", "cmd+0", "escape", "pagedown", "cmd+pageup"])
    func ordinaryCombosAreAllowed(combo: String) throws {
        let parsed = try #require(PickyDeviceControlSafetyPolicy.parseCombo(combo))
        #expect(PickyDeviceControlSafetyPolicy.refusalReason(forCombo: parsed) == nil)
    }

    @Test func malformedCombosDoNotParse() {
        for combo in ["", "+", "cmd+", "cmd+shift", "hyper+s", "cmd++s"] {
            #expect(PickyDeviceControlSafetyPolicy.parseCombo(combo) == nil, "\(combo)")
        }
        #expect(PickyDeviceControlSafetyPolicy.parseCombo("Cmd+Alt+S") == .init(modifiers: ["cmd", "option"], key: "s"))
    }

    @Test func aKeyIsParsedUnderTheNameTheEngineGetsSoTheDenyListAndTheDispatcherAgree() {
        let spellings = ["enter": "return", "esc": "escape", "backspace": "delete", "arrowleft": "left", "arrowright": "right", "arrowup": "up", "arrowdown": "down"]
        for (spelling, engine) in spellings {
            #expect(PickyDeviceControlSafetyPolicy.parseCombo("cmd+\(spelling)")?.key == engine, "\(spelling)")
        }
        #expect(PickyDeviceControlSafetyPolicy.parseCombo("cmd+s")?.key == "s")
    }

    // MARK: Selectors

    private func element(_ row: Int, _ role: PickyDeviceControlRole, _ name: String?, value: String? = nil, id: String? = nil) -> PickyDeviceControlElement {
        PickyDeviceControlElement(row: row, role: role, name: name, value: value, identifier: id)
    }

    private var sampleElements: [PickyDeviceControlElement] {
        [
            element(0, .window, "Untitled"),
            element(1, .button, "Save"),
            element(2, .button, "Save As…"),
            element(3, .textbox, "Name", value: "draft", id: "name-field"),
            element(4, .button, "Cancel"),
            element(5, .button, "Cancel"),
            element(6, .statictext, nil, value: "3 items"),
        ]
    }

    @Test func nameMatchesExactlyWhileNameContainsIgnoresCase() {
        let exact = PickyDeviceControlSelectorResolver.resolve(.init(app: "a", role: .button, name: "Save"), in: sampleElements)
        #expect(exact == .match(sampleElements[1]))
        let contains = PickyDeviceControlSelectorResolver.resolve(.init(app: "a", role: .button, nameContains: "save as"), in: sampleElements)
        #expect(contains == .match(sampleElements[2]))
        let notExact = PickyDeviceControlSelectorResolver.resolve(.init(app: "a", role: .button, name: "save"), in: sampleElements)
        #expect(notExact == .none)
    }

    @Test func idSelectsTheElementWhoseIdentifierMatches() {
        let result = PickyDeviceControlSelectorResolver.resolve(.init(app: "a", id: "name-field"), in: sampleElements)
        #expect(result == .match(sampleElements[3]))
    }

    @Test func twoMatchesAreAmbiguousUnlessIndexChoosesOne() {
        let selector = PickyDeviceControlSelector(app: "a", role: .button, name: "Cancel")
        #expect(PickyDeviceControlSelectorResolver.resolve(selector, in: sampleElements) == .ambiguous([sampleElements[4], sampleElements[5]]))
        var second = selector
        second.index = 2
        #expect(PickyDeviceControlSelectorResolver.resolve(second, in: sampleElements) == .match(sampleElements[5]))
        second.index = 3
        #expect(PickyDeviceControlSelectorResolver.resolve(second, in: sampleElements) == .indexOutOfRange(matches: 2))
    }

    @Test func noMatchAndStaticTextByItsValue() {
        #expect(PickyDeviceControlSelectorResolver.resolve(.init(app: "a", role: .checkbox), in: sampleElements) == .none)
        #expect(PickyDeviceControlSelectorResolver.resolve(.init(app: "a", role: .statictext, name: "3 items"), in: sampleElements) == .match(sampleElements[6]))
    }

    @Test func axAndCdpRolesMapToTheSameNeutralNames() {
        let pairs: [(String, PickyDeviceControlRole)] = [
            ("AXButton", .button), ("button", .button), ("AXTextField", .textbox), ("textbox", .textbox),
            ("AXCheckBox", .checkbox), ("checkbox", .checkbox), ("AXPopUpButton", .combobox), ("combobox", .combobox),
            ("AXLink", .link), ("link", .link), ("AXHeading", .heading), ("heading", .heading), ("AXSheet", .sheet),
            ("AXWindow", .window), ("AXRadioButton", .radio), ("AXGroup", .other),
        ]
        for (native, role) in pairs {
            #expect(PickyDeviceControlRoleMap.role(forNative: native) == role, "\(native)")
        }
    }

    // MARK: Receipts

    @Test func aRefOfTheNewestSnapshotResolvesAndOneInputEndsEveryRefOfThatWindow() {
        var store = PickyDeviceControlReceiptStore()
        let rows = sampleElements
        store.issue(windowID: 7, snapshotID: "s00000001", bundleID: "com.apple.TextEdit", elements: rows)
        #expect(store.resolve("w7:s00000001:1", latest: rows) == .valid(element: rows[1], bundleID: "com.apple.TextEdit"))

        store.invalidate(windowID: 7)
        guard case .stale = store.resolve("w7:s00000001:1", latest: rows) else {
            Issue.record("A ref must be stale after an input in its window")
            return
        }
        // A new snapshot gives new refs; the old ones stay finished.
        store.issue(windowID: 7, snapshotID: "s00000002", bundleID: "com.apple.TextEdit", elements: rows)
        #expect(store.resolve("w7:s00000002:1", latest: rows) == .valid(element: rows[1], bundleID: "com.apple.TextEdit"))
        guard case .stale = store.resolve("w7:s00000001:1", latest: rows) else {
            Issue.record("A finished ref must stay stale")
            return
        }
    }

    @Test func aRefFromAnEarlierSnapshotWorksWhileTheRowStillShowsTheSameElement() {
        var store = PickyDeviceControlReceiptStore()
        let rows = sampleElements
        store.issue(windowID: 7, snapshotID: "s00000001", bundleID: "b", elements: rows)
        store.issue(windowID: 7, snapshotID: "s00000002", bundleID: "b", elements: rows)
        #expect(store.resolve("w7:s00000001:3", latest: rows) == .valid(element: rows[3], bundleID: "b"))

        var changed = rows
        changed[3] = element(3, .textbox, "Other name")
        guard case .stale = store.resolve("w7:s00000001:3", latest: changed) else {
            Issue.record("A row that now shows another element must be stale")
            return
        }
    }

    @Test func theOldestIssuedSnapshotIsDroppedFirstWhateverItsIdSaysAboutOrder() {
        var store = PickyDeviceControlReceiptStore()
        let rows = sampleElements
        // The first one issued has the highest id text; seven snapshots are one more than a window keeps.
        let ids = ["s00000010", "s00000001", "s00000002", "s00000003", "s00000004", "s00000005", "s00000006"]
        for id in ids { store.issue(windowID: 7, snapshotID: id, bundleID: "b", elements: rows) }
        #expect(store.resolve("w7:s00000010:1", latest: rows) == .unknown)
        for id in ids.dropFirst() {
            #expect(store.resolve("w7:\(id):1", latest: rows) == .valid(element: rows[1], bundleID: "b"), "\(id)")
        }
    }

    @Test func refsThatNoSnapshotPrintedAreUnknown() {
        var store = PickyDeviceControlReceiptStore()
        store.issue(windowID: 7, snapshotID: "s00000001", bundleID: "b", elements: sampleElements)
        #expect(store.resolve("w7:s00000001:99", latest: sampleElements) == .unknown)
        #expect(store.resolve("w8:s00000001:1", latest: sampleElements) == .unknown)
        #expect(store.resolve("not-a-ref", latest: sampleElements) == .unknown)
        #expect(PickyDeviceControlReceiptStore.parse("w123:s0000002a:4") == .init(windowID: 123, snapshotID: "s0000002a", row: 4))
        #expect(PickyDeviceControlReceiptStore.parse("e4") == nil)
    }

    // MARK: Grading

    @Test func gradingTurnsTheEngineVerdictAndTheRereadIntoTheContractFields() {
        typealias G = PickyDeviceControlGrading
        // Confirmed stays confirmed; only a value write may be repeated.
        #expect(G.grade(op: .set, engine: .confirmed, diff: .unchanged) == .init(effect: .confirmed, evidence: .verifiedChange, retrySafe: true, next: PickyDeviceControlNext.none))
        #expect(G.grade(op: .click, engine: .confirmed, diff: .changed).retrySafe == false)
        // Unverifiable plus a visible change is `changed`.
        #expect(G.grade(op: .click, engine: .unverifiable, diff: .changed) == .init(effect: .changed, evidence: .diffChange, retrySafe: false, next: PickyDeviceControlNext.none))
        // Unverifiable and nothing changed: the click probably did nothing.
        #expect(G.grade(op: .click, engine: .unverifiable, diff: .unchanged) == .init(effect: .suspectedNoop, evidence: .deliveryAccepted, retrySafe: false, next: .observeBeforeRetry))
        // A key or menu command often acts outside the window, so no change is not a failure.
        #expect(G.grade(op: .key, engine: .unverifiable, diff: .unchanged).effect == .unverifiable)
        #expect(G.grade(op: .menu, engine: .unverifiable, diff: .unchanged).effect == .unverifiable)
        // Could not compare: say so, keep going.
        #expect(G.grade(op: .click, engine: .unverifiable, diff: .unavailable).effect == .unverifiable)
        // The engine's own refusal and partial result are never softened.
        #expect(G.grade(op: .click, engine: .refused, diff: .changed).effect == .refused)
        #expect(G.grade(op: .type, engine: .partial, diff: .changed) == .init(effect: .partial, evidence: .deliveryAccepted, retrySafe: false, next: .observeBeforeRetry))
        // A replace type is a write, so repeating it is safe.
        #expect(G.grade(op: .type, replace: true, engine: .unverifiable, diff: .unchanged).retrySafe == true)
        #expect(G.grade(op: .type, replace: false, engine: .unverifiable, diff: .unchanged).retrySafe == false)
    }

    @Test func diffCountsValueNameAndStateChangesButIgnoresFramesAndRowOrder() {
        let a = PickyDeviceControlElement(row: 1, role: .button, name: "Go", frame: CGRect(x: 0, y: 0, width: 10, height: 10))
        let b = PickyDeviceControlElement(row: 2, role: .textbox, name: "Name", value: "x")
        var moved = a
        moved.frame = CGRect(x: 50, y: 50, width: 10, height: 10)
        #expect(PickyDeviceControlGrading.diff(before: [a, b], after: [b, moved], truncated: false) == .unchanged)
        var typed = b
        typed.value = "xy"
        #expect(PickyDeviceControlGrading.diff(before: [a, b], after: [a, typed], truncated: false) == .changed)
        #expect(PickyDeviceControlGrading.diff(before: [a], after: [a, b], truncated: false) == .changed)
        #expect(PickyDeviceControlGrading.diff(before: [a], after: [a], truncated: true) == .unavailable)
    }

    @Test func engineCodesDecideTheNextAction() {
        #expect(PickyDeviceControlGrading.next(forEngineCode: "select_menu_would_raise_window") == .needsTakeover)
        #expect(PickyDeviceControlGrading.next(forEngineCode: "background_unavailable") == .needsTakeover)
        #expect(PickyDeviceControlGrading.next(forEngineCode: "target_focus_unconfirmed") == .needsTakeover)
        // Codes that mean background delivery cannot work for this window.
        for code in ["window_not_key", "background_occluded", "would_require_activation", "same_pid_keyboard_ambiguity", "minimized_or_hidden_window"] {
            #expect(PickyDeviceControlGrading.next(forEngineCode: code) == .needsTakeover, "\(code)")
        }
        #expect(PickyDeviceControlGrading.next(forEngineCode: "menu_path_unavailable") == .correctRequest)
        #expect(PickyDeviceControlGrading.next(forEngineCode: "stale_element_token") == .observeBeforeRetry)
        #expect(PickyDeviceControlGrading.next(forEngineCode: nil) == .observeBeforeRetry)
    }

    // MARK: Snapshot text

    @Test func snapshotTextPrintsFullRefsAndSkipsMenuBarAndUnlabeledGroups() {
        let rows = [
            PickyDeviceControlElement(row: 0, nativeRole: "AXWindow", role: .window, name: "Fixture"),
            PickyDeviceControlElement(row: 1, nativeRole: "AXButton", role: .button, name: "Increment", actions: ["AXPress"]),
            PickyDeviceControlElement(row: 2, nativeRole: "AXCheckBox", role: .checkbox, name: "Agree", isChecked: true),
            PickyDeviceControlElement(row: 3, nativeRole: "AXGroup", role: .other),
            PickyDeviceControlElement(row: 4, nativeRole: "AXMenuBarItem", role: .other, name: "File"),
            PickyDeviceControlElement(row: 5, nativeRole: "AXTextField", role: .textbox, name: "Name", value: "Ada", isEnabled: false),
        ]
        let text = PickyDeviceControlSnapshotRenderer.render(windowID: 9, snapshotID: "s00000003", title: "Fixture", elements: rows, query: nil, max: nil, truncated: false)
        #expect(text.contains("w9:s00000003:1 button \"Increment\""))
        #expect(text.contains("w9:s00000003:2 checkbox \"Agree\" [checked]"))
        #expect(text.contains("w9:s00000003:5 textbox \"Name\" value=\"Ada\" [disabled]"))
        #expect(!text.contains("File"))
        #expect(!text.contains(":3 "))
        let filtered = PickyDeviceControlSnapshotRenderer.render(windowID: 9, snapshotID: "s00000003", title: nil, elements: rows, query: "agree", max: nil, truncated: false)
        #expect(filtered.contains("Agree") && !filtered.contains("Increment"))
    }

    /// 2026-10-30: a window title changed under the agent (Chrome's followed its tab) and it could not name the window again. The
    /// first line now always carries the window id, query or not.
    @Test func snapshotTextStartsWithTheWindowIdAndTitle() {
        let rows = [PickyDeviceControlElement(row: 1, nativeRole: "AXButton", role: .button, name: "Apps", actions: ["AXPress"])]
        let titled = PickyDeviceControlSnapshotRenderer.render(windowID: 140350, snapshotID: "s00000008", title: "Admin", elements: rows, query: "nothing matches", max: nil, truncated: false)
        #expect(titled.split(separator: "\n").first == "window 140350 \"Admin\"")
        let untitled = PickyDeviceControlSnapshotRenderer.render(windowID: 9, snapshotID: "s00000003", title: nil, elements: rows, query: nil, max: nil, truncated: false)
        #expect(untitled.split(separator: "\n").first == "window 9")
        #expect(PickyDeviceControlWindowPicker.pick(from: [
            PickyCuaWindowInfo(windowID: 140350, pid: 1, title: "Apps", bounds: nil, isOnScreen: true, layer: 0, zIndex: 1),
        ], matching: "140350") != .none)
    }

    @Test func uploadsTakeOnlyRegularFilesOutsideHiddenAndKeyFolders() throws {
        let home = FileManager.default.temporaryDirectory.appendingPathComponent("picky-home-\(UUID().uuidString)", isDirectory: true).path
        defer { try? FileManager.default.removeItem(atPath: home) }
        func make(_ relative: String) throws -> String {
            let path = (home as NSString).appendingPathComponent(relative)
            try FileManager.default.createDirectory(atPath: (path as NSString).deletingLastPathComponent, withIntermediateDirectories: true)
            try Data("x".utf8).write(to: URL(fileURLWithPath: path))
            return path
        }
        let refusal = { (files: [String]) in PickyDeviceControlSafetyPolicy.uploadRefusal(files, home: home) }
        #expect(refusal([try make("Documents/report.pdf")]) == nil)
        #expect(refusal([try make(".ssh/id_ed25519")]) != nil)
        #expect(refusal([try make("Documents/.env")]) != nil)
        #expect(refusal([try make("Library/Application Support/Google/Chrome/Default/Cookies")]) != nil)
        #expect(refusal([try make("Library/Keychains/login.keychain-db")]) != nil)
        #expect(refusal([home + "/Documents"]) != nil, "a folder")
        #expect(refusal([home + "/missing.pdf"]) != nil)
        #expect(refusal(["Documents/report.pdf"]) != nil, "relative")
        let link = home + "/link.pdf"
        try FileManager.default.createSymbolicLink(atPath: link, withDestinationPath: home + "/Documents/report.pdf")
        #expect(refusal([link]) != nil, "a link")
    }

    // MARK: Engine answers measured in docs/device-control-plan.md 2.6

    private func result(_ json: String) throws -> PickyCuaToolResult {
        try PickyCuaDriverClient.decodeReply(Data(json.utf8))
    }

    @Test func readsAxWindowStateElementsAsMeasuredOnTheFixtureApp() throws {
        let reply = try result("""
        {"ok":true,"result":{"content":[{"type":"text","text":"window_id=99789 pid=22291 elements=4 snapshot_id=s00000001"}],
        "structuredContent":{"snapshot_id":"s00000001","window_title":"AXPOC Native","truncated":false,"elements":[
          {"element_index":0,"role":"AXWindow","label":"AXPOC Native","frame":{"x":40,"y":809,"w":360,"h":228},"actions":["AXRaise"]},
          {"element_index":1,"role":"AXButton","label":"Increment","enabled":true,"frame":{"x":51,"y":872,"w":83,"h":22},"actions":["AXPress"]},
          {"element_index":3,"role":"AXCheckBox","label":"Agree","value":"0","selected":false,"enabled":true,"actions":["AXPress"]},
          {"element_index":6,"role":"AXMenuBar","actions":["AXCancel"]}]}}}
        """)
        let state = try #require(PickyCuaEngineParsing.windowState(from: reply))
        #expect(state.snapshotID == "s00000001")
        #expect(state.elements.map(\.row) == [0, 1, 3, 6])
        #expect(state.elements[1].role == .button && state.elements[1].name == "Increment")
        #expect(state.elements[1].frame == CGRect(x: 51, y: 872, width: 83, height: 22))
        #expect(state.elements[2].role == .checkbox && state.elements[2].isChecked == false && state.elements[2].value == nil)
        #expect(state.elements[3].role == .other)
    }

    @Test func toolRefusalsExposeTheirCodeAndMessage() throws {
        let refused = try result("""
        {"ok":true,"result":{"content":[{"type":"text","text":"x"}],"isError":true,"structuredContent":{"status":"refused",
        "refusal":{"code":"stale_element_token","message":"element_token is stale"}}}}
        """)
        #expect(refused.isError && refused.code == "stale_element_token" && refused.message == "element_token is stale")
        // Measured 2026-10-30: a browser bind refusal without `isError`. Read as a success, the executor found no tab.
        let unflagged = try result("""
        {"ok":true,"result":{"content":[],"structuredContent":{"status":"refused",
        "refusal":{"code":"browser_consent_required","message":"Cua is not attached to this browser window yet."}}}}
        """)
        #expect(unflagged.isError && unflagged.code == "browser_consent_required")
        // Measured 2026-10-30: a click that opened a page dialog came back with only `effect` and `error`.
        let unfinished = try result("""
        {"ok":true,"result":{"content":[],"structuredContent":{"effect":"refused","error":{"code":"browser_input_trust_unavailable",
        "hint":"trusted Input route failed (CDP Input.dispatchMouseEvent timed out after 20s)"}}}}
        """)
        #expect(unfinished.isError && unfinished.code == "browser_input_trust_unavailable" && unfinished.message.contains("timed out"))
        let plain = try result(#"{"ok":true,"result":{"content":[],"isError":true,"structuredContent":{"code":"window_id_not_found"}}}"#)
        #expect(plain.code == "window_id_not_found")
        #expect(throws: PickyCuaDriverError.engineError("boom")) { try PickyCuaDriverClient.decodeReply(Data(#"{"ok":false,"error":"boom"}"#.utf8)) }
        #expect(throws: (any Error).self) { try PickyCuaDriverClient.decodeReply(Data("nope".utf8)) }
    }

    @Test func windowPickerUsesTheTitleFilterOrTheFrontmostVisibleWindow() {
        let windows = [
            PickyCuaWindowInfo(windowID: 1, pid: 5, title: "AXPOC Native", bounds: nil, isOnScreen: true, layer: 0, zIndex: 359),
            PickyCuaWindowInfo(windowID: 2, pid: 5, title: "AXPOC Web", bounds: nil, isOnScreen: true, layer: 0, zIndex: 14),
            PickyCuaWindowInfo(windowID: 3, pid: 5, title: "Hidden", bounds: nil, isOnScreen: false, layer: 0, zIndex: 1),
        ]
        #expect(PickyDeviceControlWindowPicker.pick(from: windows, matching: nil) == .one(windows[0]))
        #expect(PickyDeviceControlWindowPicker.pick(from: windows, matching: "native") == .one(windows[0]))
        #expect(PickyDeviceControlWindowPicker.pick(from: windows, matching: "3") == .one(windows[2]))
        #expect(PickyDeviceControlWindowPicker.pick(from: windows, matching: "AXPOC") == .ambiguous([windows[0], windows[1]]))
        #expect(PickyDeviceControlWindowPicker.pick(from: windows, matching: "nope") == .none)
    }

    /// Measured 2026-10-30 on the user's Chrome (pid 160): a 22-point untitled strip was the visible window with the
    /// lowest `z_index`, the picker took it for the front window, and the browser bind failed. Cua's front is the
    /// maximum, and on two displays the maximum was the other display's window, so the main window decides first.
    @Test func windowPickerTakesTheMainWindowThenTheFrontmostTitledOne() {
        func window(_ id: Int, _ title: String, z: Int, on: Bool = true, height: Double = 1084) -> PickyCuaWindowInfo {
            PickyCuaWindowInfo(windowID: id, pid: 160, title: title, bounds: CGRect(x: 0, y: 0, width: 1728, height: height), isOnScreen: on, layer: 0, zIndex: z)
        }
        let chrome = [
            window(135729, "", z: 60, on: false, height: 84),
            window(139993, "", z: 95, height: 22),
            window(133136, "Notifications", z: 117),
            window(140350, "general | Orbitlab Inc. Slack", z: 284),
            window(140412, "Orbitlab Inc. - Calendar - October 2026", z: 288),
        ]
        let slack = "general | Orbitlab Inc. Slack - Chrome - Alex (orbitlab.example)"
        #expect(PickyDeviceControlWindowPicker.pick(from: chrome, matching: nil, mainWindowTitles: [160: slack]) == .one(chrome[3]))
        #expect(PickyDeviceControlWindowPicker.pick(from: chrome, matching: nil) == .one(chrome[4]))
        #expect(PickyDeviceControlWindowPicker.pick(from: chrome, matching: nil, mainWindowTitles: [160: "Something else"]) == .one(chrome[4]))
        // A second Chrome process (another tool's --user-data-dir) has its own main window; the front app's wins.
        let other = PickyCuaWindowInfo(windowID: 139900, pid: 3412, title: "pr-6215.excalidraw · Excalidraw", bounds: nil, isOnScreen: true, layer: 0, zIndex: 300)
        let both = chrome + [other]
        let titles = [160: slack, 3412: "pr-6215.excalidraw · Excalidraw"]
        #expect(PickyDeviceControlWindowPicker.pick(from: both, matching: nil, mainWindowTitles: titles, frontPID: 160) == .one(chrome[3]))
        #expect(PickyDeviceControlWindowPicker.pick(from: both, matching: nil, mainWindowTitles: titles, frontPID: 3412) == .one(other))
    }

    // MARK: Launch plan and locator

    @Test func launchPlanPinsTheArgumentsAndPrivacyEnvironmentOfTheDesign() {
        let root = URL(fileURLWithPath: "/Users/me/Library/Application Support/Picky")
        let plan = PickyCuaDriverLaunchPlan(
            executableURL: URL(fileURLWithPath: "/opt/cua-driver"), supportRoot: root, hostBundleID: "com.example.picky",
            baseEnvironment: ["PATH": "/usr/bin", "DO_NOT_TRACK": "0"], userID: 501
        )
        #expect(plan.arguments == [
            "serve", "--embedded", "--socket", "/Users/me/Library/Application Support/Picky/cua/cua.sock",
            "--no-overlay", "--no-permissions-gate", "--host-bundle-id", "com.example.picky",
            "--parent-liveness-stdio",
        ])
        // The flag alone is undocumented and an engine ignores a flag it does not know; the variable is the documented switch.
        #expect(plan.environment["CUA_DRIVER_PARENT_LIVENESS_STDIN"] == "1")
        #expect(plan.environment["CUA_DRIVER_EMBEDDED"] == "1")
        #expect(plan.environment["DO_NOT_TRACK"] == "1")
        #expect(plan.environment["CUA_DRIVER_RS_TELEMETRY_ENABLED"] == "false")
        #expect(plan.environment["CUA_DRIVER_RS_UPDATE_CHECK"] == "false")
        #expect(plan.environment["CUA_DRIVER_TELEMETRY_HOME"] == "/Users/me/Library/Application Support/Picky/cua")
        #expect(plan.environment["PATH"] == "/usr/bin")
        #expect(String(decoding: PickyCuaDriverLaunchPlan.telemetryConfig, as: UTF8.self).contains("\"telemetry_enabled\":false"))
    }

    @Test func aSocketPathOverTheUnixLimitFallsBackToTmp() {
        let long = URL(fileURLWithPath: "/" + String(repeating: "a", count: 120))
        #expect(PickyCuaDriverLaunchPlan.socketPath(in: long, userID: 501) == "/tmp/picky-cua-501.sock")
        #expect(PickyCuaDriverLaunchPlan.socketPath(in: URL(fileURLWithPath: "/tmp/p/cua"), userID: 501) == "/tmp/p/cua/cua.sock")
    }

    @Test func locatorPrefersTheEnvironmentPathThenTheBundledHelperAndNothingElse() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("picky-locator-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let helper = dir.appendingPathComponent("Fake.app/Contents/Helpers/cua-driver")
        try FileManager.default.createDirectory(at: helper.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data("#!/bin/sh\n".utf8).write(to: helper)
        try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: helper.path)
        let bundle = try #require(Bundle(url: dir.appendingPathComponent("Fake.app")) ?? Bundle(path: dir.appendingPathComponent("Fake.app").path))

        #expect(PickyCuaDriverLocator.locate(environment: [:], bundle: bundle)?.path.hasSuffix("Fake.app/Contents/Helpers/cua-driver") == true)
        #expect(PickyCuaDriverLocator.locate(environment: [PickyCuaDriverLocator.environmentKey: helper.path], bundle: .main) == helper)
        #expect(PickyCuaDriverLocator.locate(environment: [PickyCuaDriverLocator.environmentKey: "/nonexistent/cua-driver"], bundle: bundle) == nil)
        #expect(PickyCuaDriverLocator.locate(environment: [:], bundle: .main) == nil)
    }

    // MARK: Menu window refusal

    @Test func theEngineNamesTheKeyWindowOnlyWhenFocusedAndMainAgree() {
        func refusal(_ context: String) -> PickyCuaToolResult {
            let reason = "invoke_menu: requested window 7 is not the confirmed document menu context (\(context)); no menu action was dispatched"
            return PickyCuaToolResult(isError: true, text: "Background input refused (window_not_key): \(reason)", structured: [
                "code": .string("window_not_key"), "reason": .string(reason),
            ])
        }
        #expect(PickyCuaEngineParsing.menuKeyWindowID(from: refusal("focused=Some(8), main=Some(8)")) == 8)
        #expect(PickyCuaEngineParsing.menuKeyWindowID(from: refusal("focused=Some(8), main=Some(9)")) == nil)
        #expect(PickyCuaEngineParsing.menuKeyWindowID(from: refusal("focused=None, main=Some(8)")) == nil)
        #expect(PickyCuaEngineParsing.menuKeyWindowID(from: refusal("focused=Some(8), main=None")) == nil)
        #expect(PickyCuaEngineParsing.menuKeyWindowID(from: PickyCuaToolResult(isError: true, text: "nope", structured: [:])) == nil)
    }

    // MARK: Engine connection

    /// A Unix socket server that answers one connection: reads the request line, then sends `reply` (if any) and closes.
    final class OneShotSocketServer: @unchecked Sendable {
        let path = "/tmp/pk-\(UUID().uuidString.prefix(8)).sock"
        private var listener: Int32 = -1

        init(reply: Data?) throws {
            listener = socket(AF_UNIX, SOCK_STREAM, 0)
            var address = sockaddr_un()
            address.sun_family = sa_family_t(AF_UNIX)
            withUnsafeMutableBytes(of: &address.sun_path) { $0.copyBytes(from: Array(path.utf8) + [0]) }
            let bound = withUnsafePointer(to: &address) {
                $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(listener, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
            }
            guard bound == 0, listen(listener, 1) == 0 else { throw POSIXError(.EADDRINUSE) }
            let descriptor = listener
            DispatchQueue.global().async {
                let client = accept(descriptor, nil, nil)
                guard client >= 0 else { return }
                var byte: UInt8 = 0
                while read(client, &byte, 1) == 1, byte != 0x0A {}
                if let reply { _ = reply.withUnsafeBytes { write(client, $0.baseAddress, $0.count) } }
                close(client)
            }
        }

        deinit {
            close(listener)
            unlink(path)
        }
    }

    @Test func aMissingSocketIsReportedAsNotConnectedSoTheCallMayBeRepeated() async {
        let client = PickyCuaDriverClient(socketPath: "/tmp/pk-missing-\(UUID().uuidString.prefix(8)).sock")
        do {
            _ = try await client.call("list_apps", arguments: [:], timeout: 2)
            Issue.record("expected a connection failure")
        } catch let error as PickyCuaDriverError {
            guard case .connectFailed = error else { Issue.record("expected connectFailed, got \(error)"); return }
        } catch {
            Issue.record("unexpected \(error)")
        }
    }

    @Test func aConnectionThatBreaksAfterTheRequestWasWrittenIsNeverReportedAsNotConnected() async throws {
        let server = try OneShotSocketServer(reply: nil)
        do {
            _ = try await PickyCuaDriverClient(socketPath: server.path).call("click", arguments: [:], timeout: 2)
            Issue.record("expected a connection failure")
        } catch let error as PickyCuaDriverError {
            // The engine had the request and may have acted: the process must not replay it.
            guard case .connectionFailed = error else { Issue.record("expected connectionFailed, got \(error)"); return }
        }
    }

    @Test func onlyTheFirstLineOfAReplyIsDecoded() async throws {
        let line = #"{"ok":true,"result":{"content":[{"type":"text","text":"hi"}],"structuredContent":{"effect":"confirmed"}}}"#
        let server = try OneShotSocketServer(reply: Data((line + "\n" + "trailing junk that is not json\n").utf8))
        let result = try await PickyCuaDriverClient(socketPath: server.path).call("list_apps", arguments: [:], timeout: 2)
        #expect(result.text == "hi" && result.effect == "confirmed")
    }

    // MARK: Intervention

    @Test func interventionStopsOnlyOnHardwareClicksInTheTargetWindowAndKeysInTheTargetApp() {
        typealias P = PickyDeviceControlInterventionPolicy
        let watch = P.Watch(pids: [100, 200], frames: [CGRect(x: 0, y: 0, width: 200, height: 100)])
        #expect(P.interruption(for: .leftMouseDown(point: CGPoint(x: 10, y: 10), origin: .hardware), watch: watch) == .userInteractedWithTarget)
        #expect(P.interruption(for: .leftMouseDown(point: CGPoint(x: 500, y: 500), origin: .hardware), watch: watch) == nil)
        #expect(P.interruption(for: .keyDown(frontmostPID: 100, origin: .hardware), watch: watch) == .userInteractedWithTarget)
        #expect(P.interruption(for: .keyDown(frontmostPID: 7, origin: .hardware), watch: watch) == nil)
        #expect(P.interruption(for: .keyDown(frontmostPID: nil, origin: .hardware), watch: watch) == nil)
    }

    @Test func clicksAndKeysTheEnginePostsDoNotStopTheRun() {
        typealias P = PickyDeviceControlInterventionPolicy
        let watch = P.Watch(pids: [100], frames: [CGRect(x: 0, y: 0, width: 200, height: 100)])
        #expect(P.interruption(for: .leftMouseDown(point: CGPoint(x: 10, y: 10), origin: .synthetic), watch: watch) == nil)
        #expect(P.interruption(for: .keyDown(frontmostPID: 100, origin: .synthetic), watch: watch) == nil)
    }

    // MARK: Front app restore

    @Test func onlyTheAppAStepPulledForwardIsGivenBackAndOnlyWhenTheUserDidNothing() {
        typealias P = PickyDeviceControlFrontRestorePolicy
        let user = P.App(pid: 7, bundleID: "com.example.editor")
        let target = P.App(pid: 100, bundleID: "com.example.target")

        // Recorded only when something other than the target was in front.
        #expect(P.appToRecord(front: user, targetPIDs: [100], op: .click) == user)
        #expect(P.appToRecord(front: target, targetPIDs: [100], op: .click) == nil)
        #expect(P.appToRecord(front: nil, targetPIDs: [100], op: .click) == nil)

        // The target came forward and the user's hardware stayed quiet: restore.
        #expect(P.appToRestore(recorded: user, current: target, targetPIDs: [100], userInputSeen: false, op: .click) == user)
        // The target is not in front (yet): nothing to restore.
        #expect(P.appToRestore(recorded: user, current: user, targetPIDs: [100], userInputSeen: false, op: .click) == nil)
        // The user typed or clicked in between: they may have switched on purpose.
        #expect(P.appToRestore(recorded: user, current: target, targetPIDs: [100], userInputSeen: true, op: .click) == nil)
        // Nothing was recorded, because the target was in front to begin with.
        #expect(P.appToRestore(recorded: nil, current: target, targetPIDs: [100], userInputSeen: false, op: .click) == nil)
    }

    @Test func openNeverRestoresBecauseItsPurposeIsToBringSomethingUp() {
        typealias P = PickyDeviceControlFrontRestorePolicy
        let user = P.App(pid: 7, bundleID: nil)
        let target = P.App(pid: 100, bundleID: nil)
        #expect(P.appToRecord(front: user, targetPIDs: [100], op: .open) == nil)
        #expect(P.appToRestore(recorded: user, current: target, targetPIDs: [100], userInputSeen: false, op: .open) == nil)
        for op in [PickyDeviceControlOp.click, .set, .type, .key, .menu] {
            #expect(P.appToRestore(recorded: user, current: target, targetPIDs: [100], userInputSeen: false, op: op) == user)
        }
    }

    @Test func anEventIsHardwareOnlyWhenItComesFromTheHIDSystemWithNoPostingProcess() {
        typealias Origin = PickyDeviceControlInterventionPolicy.Origin
        let hid = Int64(CGEventSourceStateID.hidSystemState.rawValue)
        #expect(Origin.classify(sourceStateID: hid, sourceUnixProcessID: 0) == .hardware)
        // Posted by a process with a HID-system source (the poster's pid stays on the event).
        #expect(Origin.classify(sourceStateID: hid, sourceUnixProcessID: 4242) == .synthetic)
        // Posted from a combined-session or private source.
        #expect(Origin.classify(sourceStateID: Int64(CGEventSourceStateID.combinedSessionState.rawValue), sourceUnixProcessID: 4242) == .synthetic)
        #expect(Origin.classify(sourceStateID: Int64(CGEventSourceStateID.privateState.rawValue), sourceUnixProcessID: 0) == .synthetic)
    }

    @Test func anElementThatHasNoActionIsToldApartFromOtherEngineFailures() {
        typealias G = PickyDeviceControlGrading
        #expect(G.isUnsupportedAction(code: nil, message: "AXOpen returned -25205 for element [12]"))
        #expect(G.isUnsupportedAction(code: "ax_action_unsupported", message: "x"))
        #expect(!G.isUnsupportedAction(code: "not_pressable", message: "AXPress returned -25204"))
        #expect(G.unsupportedActionDetail(action: .showMenu) == "This element has no show_menu action. Use a plain click, or another way to reach it.")
    }

    @Test func globalFramesMapToAppKitWindowCoordinates() {
        let rect = PickyDeviceControlPresenter.appKitRect(forGlobalFrame: CGRect(x: 40, y: 100, width: 80, height: 20), primaryScreenHeight: 900)
        #expect(rect == CGRect(x: 40, y: 780, width: 80, height: 20))
    }

    /// Real `tree_markdown` of the PoC fixture's native window (cua-driver 0.38.0, plan 2.6; the Name field as 0.77.0
    /// writes it, its hint apart from the value): the counter is static text without a row number, so only the tree
    /// text shows that a click changed it.
    @Test func unnumberedStaticTextIsReadableAndCountsAsAChange() {
        func tree(_ count: Int) -> String {
            """
            - [0] AXWindow "AXPOC Native" [actions=[raise]]
              - AXStaticText = "count=\(count)"
              - [1] AXButton "Increment" [id=inc actions=[press]]
              - [2] AXTextField [id=name placeholder="Name" actions=[confirm]]
            """
        }
        let rows = PickyCuaEngineParsing.textRows(fromTreeMarkdown: tree(1))
        #expect(rows.count == 1)
        #expect(rows.first?.role == .statictext && rows.first?.matchName == "count=1" && (rows.first?.row ?? 0) < 0)

        let before = PickyCuaEngineParsing.contentSignature(fromTreeMarkdown: tree(0))
        let after = PickyCuaEngineParsing.contentSignature(fromTreeMarkdown: tree(1))
        let renumbered = PickyCuaEngineParsing.contentSignature(fromTreeMarkdown: tree(0).replacingOccurrences(of: "[1]", with: "[7]"))
        #expect(before == renumbered, "row numbers alone are not a change")
        let button = PickyDeviceControlElement(row: 1, role: .button, name: "Increment", actions: ["AXPress"])
        #expect(PickyDeviceControlGrading.diff(before: [button], after: [button], truncated: false, contentBefore: before, contentAfter: after) == .changed)
        #expect(PickyDeviceControlGrading.diff(before: [button], after: [button], truncated: false, contentBefore: before, contentAfter: renumbered) == .unchanged)
    }

    /// Cua 0.77.0 reports an empty field's hint as `placeholder`, apart from its `value` (trycua/cua#8996), and its
    /// AXIdentifier as `automation_id` (trycua/cua#9021). Row 2 is the PoC fixture's Name field as 0.77.0 sent it.
    @Test func anEmptyFieldIsNamedByItsHintAndFoundByItsAutomationID() throws {
        let tree = """
        - [0] AXWindow "AXPOC Native" [actions=[raise]]
          - [1] AXButton "Increment" [id=inc actions=[press]]
          - [2] AXTextField [id=name placeholder="Name" actions=[confirm]]
        """
        let result = PickyCuaToolResult(isError: false, text: "", structured: [
            "snapshot_id": .string("s00000002"), "tree_markdown": .string(tree),
            "elements": .array([
                .object(["element_index": .number(0), "role": .string("AXWindow"), "label": .string("AXPOC Native")]),
                .object(["element_index": .number(1), "role": .string("AXButton"), "label": .string("Increment"), "automation_id": .string("inc"), "actions": .array([.string("AXPress")])]),
                .object(["element_index": .number(2), "role": .string("AXTextField"), "label": .string("Name"), "placeholder": .string("Name"), "automation_id": .string("name"), "actions": .array([.string("AXConfirm")])]),
            ]),
        ])
        let state = try #require(PickyCuaEngineParsing.windowState(from: result))
        let field = try #require(state.elements.first { $0.row == 2 })
        #expect(field.matchName == "Name" && field.value == nil, "the hint names the field and is not its value")
        #expect(PickyDeviceControlSelectorResolver.resolve(.init(app: "a", role: .textbox, name: "Name"), in: state.elements) == .match(field))
        #expect(PickyDeviceControlSelectorResolver.resolve(.init(app: "a", id: "name"), in: state.elements) == .match(field))
        #expect(PickyDeviceControlSelectorResolver.resolve(.init(app: "a", id: "inc"), in: state.elements) == .match(state.elements.first { $0.row == 1 }!))
    }

    /// A chat list like KakaoTalk's: the rows are unnamed cells and the room name, unread count, and time are
    /// static texts inside each one. A text goes to the numbered row that holds it.
    @Test func textsInsideAnUnnamedRowNameThatRowAndOrphansStayAtTheEnd() throws {
        let tree = """
        - [0] AXWindow "KakaoTalk" [actions=[raise]]
          - AXStaticText = "3 chats"
          - [1] AXButton "Pin" [actions=[press]]
            - AXStaticText = "Pinned chats"
            - AXStaticText = "Pin"
          - [2] AXCell [actions=[press]]
            - AXStaticText = "도연누나, 은미누나, 은지누나"
            - AXStaticText = "4"
            - AXStaticText = "오후 4:58"
          - [3] AXCell [actions=[press]]
            - AXStaticText = "민수"
            - [4] AXTextField = "draft" [actions=[confirm]]
              - AXStaticText = "Message"
            - AXStaticText = "오후 3:10"
          - [5] AXCell [actions=[press]]
            - AXStaticText = "도연누나 방"
        """
        func item(_ row: Int, _ role: String, _ label: String?) -> JSONValue {
            var object: [String: JSONValue] = ["element_index": .number(Double(row)), "role": .string(role), "actions": .array([.string("AXPress")])]
            if let label { object["label"] = .string(label) }
            return .object(object)
        }
        let result = PickyCuaToolResult(isError: false, text: "", structured: [
            "snapshot_id": .string("s00000001"), "tree_markdown": .string(tree),
            "elements": .array([item(0, "AXWindow", "KakaoTalk"), item(1, "AXButton", "Pin"), item(2, "AXCell", nil), item(3, "AXCell", nil), item(4, "AXTextField", nil), item(5, "AXCell", nil)]),
        ])
        let state = try #require(PickyCuaEngineParsing.windowState(from: result))
        let byRow = Dictionary(uniqueKeysWithValues: state.elements.map { ($0.row, $0) })
        #expect(byRow[2]?.matchName == "도연누나, 은미누나, 은지누나 · 4 · 오후 4:58")
        #expect(byRow[3]?.matchName == "민수 · 오후 3:10", "the textbox child's text is not the cell's")
        #expect(byRow[4]?.matchName == "Message")
        #expect(byRow[1]?.matchName == "Pin", "a real name always wins")
        #expect(byRow[0]?.ownedText.isEmpty == true, "the window holds nothing")
        #expect(state.textRows.count == 10, "every text stays readable and waitable")

        let cells = PickyDeviceControlSelector(app: "a", role: .cell, nameContains: "도연누나")
        guard case .ambiguous(let found) = PickyDeviceControlSelectorResolver.resolve(cells, in: state.elements) else {
            Issue.record("two chats mention 도연누나"); return
        }
        #expect(found.map(\.row) == [2, 5])
        #expect(PickyDeviceControlSelectorResolver.describeCandidates(found) == "1. cell \"도연누나, 은미누나, 은지누나 · 4 · 오후 4:58\"\n2. cell \"도연누나 방\"")
        #expect(PickyDeviceControlSelectorResolver.resolve(.init(app: "a", role: .cell, nameContains: "은미"), in: state.elements) == .match(byRow[2]!))
        #expect(PickyDeviceControlSelectorResolver.resolve(.init(app: "a", name: "민수 · 오후 3:10"), in: state.elements) == .match(byRow[3]!))

        let lines = PickyDeviceControlSnapshotRenderer.render(
            windowID: 9, snapshotID: "s00000001", title: nil, elements: state.elements, query: nil, max: nil, truncated: false, textRows: state.textRows
        ).split(separator: "\n").map(String.init)
        #expect(lines.contains("w9:s00000001:2 cell \"도연누나, 은미누나, 은지누나 · 4 · 오후 4:58\""))
        #expect(lines.contains("w9:s00000001:1 button \"Pin\" text=\"Pinned chats\""), "named rows keep their name and show the rest")
        #expect(lines.last == "- statictext \"3 chats\"", "texts no row holds stay at the end")
        #expect(!lines.contains { $0.hasPrefix("- ") && $0.contains("오후") }, "owned texts are not repeated at the end")

        let filtered = PickyDeviceControlSnapshotRenderer.render(
            windowID: 9, snapshotID: "s00000001", title: nil, elements: state.elements, query: "오후 4:58", max: nil, truncated: false, textRows: state.textRows
        )
        #expect(filtered.contains("도연누나, 은미누나, 은지누나") && !filtered.contains("민수"))
    }

}
