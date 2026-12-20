//
//  PickyChromeAutoAllow.swift
//  Picky
//
//  Answering Chrome's own "Allow remote debugging?" dialog for the user (docs/device-control-design.md 8.10,
//  auto-allow): pressing Allow, or Cancel when the user chose to deny. Chrome asks before every new DevTools connection and offers no way to remember the answer, so
//  each Chrome or Picky restart stopped `picky chrome` until the user pressed Allow. `picky chrome` tells the app
//  when a command may connect (a `consent_watch` step); only while one does, the app looks for that dialog, shows a
//  corner card with a countdown the user can stop, and then presses Allow (or Cancel) through Accessibility.
//
//  Chrome's dialog does not say which program asks, so a connection another program requests during that window
//  is allowed too. The Hub setting says so, and the user can turn this off.
//

import AppKit
import ApplicationServices

/// How Picky answers Chrome's dialog: Allow, or Cancel, which refuses the connection.
enum PickyChromeConsentAnswer: Equatable, Sendable {
    case allow, deny
}

/// The user's choice in Hub > Settings > Operate apps.
enum PickyChromeAutoAllowMode: String, Codable, CaseIterable, Equatable, Sendable {
    case off
    case after3 = "after3s"
    case after5 = "after5s"
    case after10 = "after10s"
    case instant
    case denyAfter3 = "denyAfter3s"
    case denyAfter5 = "denyAfter5s"
    case denyAfter10 = "denyAfter10s"

    static let standard: PickyChromeAutoAllowMode = .after5

    /// What Picky presses; nil when it leaves the dialog to the user.
    var answer: PickyChromeConsentAnswer? {
        switch self {
        case .off: nil
        case .after3, .after5, .after10, .instant: .allow
        case .denyAfter3, .denyAfter5, .denyAfter10: .deny
        }
    }

    /// Seconds the card counts down before Picky presses; nil when Picky does not count down.
    var countdownSeconds: Int? {
        switch self {
        case .after3, .denyAfter3: 3
        case .after5, .denyAfter5: 5
        case .after10, .denyAfter10: 10
        case .off, .instant: nil
        }
    }

    var titleKey: String {
        switch self {
        case .off: "settings.deviceControl.chromeAutoAllow.off"
        case .after3: "settings.deviceControl.chromeAutoAllow.after3"
        case .after5: "settings.deviceControl.chromeAutoAllow.after5"
        case .after10: "settings.deviceControl.chromeAutoAllow.after10"
        case .instant: "settings.deviceControl.chromeAutoAllow.instant"
        case .denyAfter3: "settings.deviceControl.chromeAutoAllow.denyAfter3"
        case .denyAfter5: "settings.deviceControl.chromeAutoAllow.denyAfter5"
        case .denyAfter10: "settings.deviceControl.chromeAutoAllow.denyAfter10"
        }
    }
}

// MARK: - The dialog

/// One "Allow remote debugging?" dialog on screen. The references are Chrome's accessibility elements; tests leave
/// them nil and tell dialogs apart by `id`.
nonisolated final class PickyChromeConsentDialog: @unchecked Sendable, Equatable {
    let id: UUID
    let pid: pid_t
    let sheet: AXUIElement?
    let allowButton: AXUIElement?
    /// Chrome's Cancel, which refuses the connection.
    let denyButton: AXUIElement?
    /// The sheet's frame in global top-left coordinates, to pick the display the card goes to.
    let frame: CGRect?

    init(id: UUID = UUID(), pid: pid_t = 0, sheet: AXUIElement? = nil, allowButton: AXUIElement? = nil,
         denyButton: AXUIElement? = nil, frame: CGRect? = nil) {
        self.id = id
        self.pid = pid
        self.sheet = sheet
        self.allowButton = allowButton
        self.denyButton = denyButton
        self.frame = frame
    }

    /// The same dialog seen by two scans: the same accessibility element, or the same test id.
    func isSameDialog(as other: PickyChromeConsentDialog) -> Bool {
        if let sheet, let otherSheet = other.sheet { return CFEqual(sheet, otherSheet) }
        return id == other.id
    }

    static func == (lhs: PickyChromeConsentDialog, rhs: PickyChromeConsentDialog) -> Bool { lhs.isSameDialog(as: rhs) }
}

/// How the controller reaches Chrome's dialog; tests replace it.
struct PickyChromeConsentDialogAccess {
    /// The consent dialog Chrome shows now, if any.
    var find: @Sendable () async -> PickyChromeConsentDialog?
    /// Whether that dialog is still on screen. A dialog the user answered is gone.
    var isShowing: @Sendable (PickyChromeConsentDialog) async -> Bool
    /// Presses Allow and answers whether the dialog went away.
    var allow: @Sendable (PickyChromeConsentDialog) async -> Bool
    /// Presses Cancel and answers whether the dialog went away.
    var deny: @Sendable (PickyChromeConsentDialog) async -> Bool

    static let live = PickyChromeConsentDialogAccess(
        find: { await Task.detached { PickyChromeConsentDialogAX.find() }.value },
        isShowing: { dialog in await Task.detached { PickyChromeConsentDialogAX.isShowing(dialog) }.value },
        allow: { dialog in await PickyChromeConsentDialogAX.press(dialog.allowButton, in: dialog) },
        deny: { dialog in await PickyChromeConsentDialogAX.press(dialog.denyButton, in: dialog) }
    )
}

/// Finds and answers the dialog through Accessibility. Measured on Chrome 156 (Korean, 2026-11-02), the dialog is
/// a sheet on a browser window:
///
///     AXWindow "<tab> - Chrome - <profile>"
///       AXSheet title="원격 디버깅을 허용하시겠습니까?" (AXDefaultButton set only while in front)
///         AXGroup subrole=AXApplicationAlertDialog
///           … AXHeading, then AXButton "설정에서 사용 중지" | "취소" | "허용"
///
/// It is matched by that shape, not by its words, so any Chrome language works: an alert sheet with exactly three
/// buttons, Allow last and Cancel before it. A page's own alert or a "Leave site?" sheet has two buttons. Only the sheet's own subtree is
/// searched, never the page. AXDefaultButton names Allow only while the window is in front; behind another window
/// (measured the same day, after a Picky restart) the attribute is there but empty, so it is checked only when set.
nonisolated enum PickyChromeConsentDialogAX {
    static let chromeBundleIDs = ["com.google.Chrome", "com.google.Chrome.beta", "com.google.Chrome.dev", "com.google.Chrome.canary"]
    /// Chrome drops input that reaches a security dialog within about 500 ms of it showing (Chromium's
    /// InputEventActivationProtector, measured by yes-dev on Chrome 154). Presses wait at least this long.
    static let activationGuard: Duration = .milliseconds(650)
    static let verifyWait: Duration = .milliseconds(500)

    static func find() -> PickyChromeConsentDialog? {
        for bundleID in chromeBundleIDs {
            for app in NSRunningApplication.runningApplications(withBundleIdentifier: bundleID) {
                let pid = app.processIdentifier
                let element = AXUIElementCreateApplication(pid)
                AXUIElementSetMessagingTimeout(element, 0.4)
                for window in elements(element, kAXWindowsAttribute) {
                    let candidates = elements(window, "AXSheets") + elements(window, kAXChildrenAttribute)
                    for sheet in candidates where string(sheet, kAXRoleAttribute) == "AXSheet" {
                        if let buttons = answerButtons(in: sheet) {
                            return PickyChromeConsentDialog(pid: pid, sheet: sheet, allowButton: buttons.allow,
                                                            denyButton: buttons.deny, frame: frame(sheet))
                        }
                    }
                }
            }
        }
        return nil
    }

    /// Allow and Cancel, when `sheet` has the consent dialog's shape.
    static func answerButtons(in sheet: AXUIElement) -> (allow: AXUIElement, deny: AXUIElement)? {
        guard containsAlertDialog(sheet, depth: 0) else { return nil }
        let buttons = collectButtons(sheet, depth: 0)
        let defaultButton = element(sheet, kAXDefaultButtonAttribute)
        let defaultIndex = defaultButton.flatMap { candidate in buttons.firstIndex { CFEqual($0, candidate) } }
        guard let index = allowButtonIndex(buttonCount: buttons.count, defaultButtonIndex: defaultIndex,
                                           hasDefaultButton: defaultButton != nil) else { return nil }
        // Cancel sits just before Allow ("Disable in settings" | "Cancel" | "Allow").
        return (buttons[index], buttons[index - 1])
    }

    /// Which of the sheet's buttons is Allow, by shape alone: the last of exactly three, and when Chrome names a
    /// default button, that same one. Nil for any other sheet.
    static func allowButtonIndex(buttonCount: Int, defaultButtonIndex: Int?, hasDefaultButton: Bool) -> Int? {
        guard buttonCount == 3 else { return nil }
        if hasDefaultButton, defaultButtonIndex != buttonCount - 1 { return nil }
        return buttonCount - 1
    }

    static func isShowing(_ dialog: PickyChromeConsentDialog) -> Bool {
        guard let sheet = dialog.sheet else { return false }
        var role: CFTypeRef?
        let result = AXUIElementCopyAttributeValue(sheet, kAXRoleAttribute as CFString, &role)
        // A dismissed sheet answers every read with "invalid element". No answer (Chrome busy) proves nothing.
        if result == .invalidUIElement { return false }
        if result != .success { return true }
        if let size = frame(sheet)?.size, size.width <= 0 || size.height <= 0 { return false }
        return true
    }

    /// Presses `button` (Allow or Cancel) and answers whether the sheet went away. AXPress first. Chrome 153 and later
    /// can acknowledge it without running Allow (yes-dev's measurements), so when the sheet stays, the button gets
    /// keyboard focus and Space goes to Chrome's process alone: no pointer moves and no app comes forward. A second
    /// AXPress is never sent; it closes the sheet without allowing.
    static func press(_ button: AXUIElement?, in dialog: PickyChromeConsentDialog) async -> Bool {
        guard let button else { return false }
        _ = await Task.detached { AXUIElementPerformAction(button, kAXPressAction as CFString) }.value
        try? await Task.sleep(for: verifyWait)
        if !isShowing(dialog) { return true }
        let focused = await Task.detached { () -> Bool in
            AXUIElementSetAttributeValue(button, kAXFocusedAttribute as CFString, kCFBooleanTrue)
            return (attribute(button, kAXFocusedAttribute) as? Bool) == true
        }.value
        guard focused, isShowing(dialog) else { return !isShowing(dialog) }
        await MainActor.run {
            let start = ProcessInfo.processInfo.systemUptime
            for keyDown in [true, false] {
                CGEvent(keyboardEventSource: nil, virtualKey: 0x31, keyDown: keyDown)?.postToPid(dialog.pid)
            }
            // A key posted to a process resets the HID idle time (VM 2026-12-20): it is Picky's, for device control and
            // the phone push rule alike (`PickyMacUserActivity`).
            PickyMacUserActivity.shared.pickySentInput(from: start, to: ProcessInfo.processInfo.systemUptime)
        }
        try? await Task.sleep(for: verifyWait)
        return !isShowing(dialog)
    }

    // MARK: AX reads

    private static func attribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
        var value: CFTypeRef?
        return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
    }

    private static func string(_ element: AXUIElement, _ name: String) -> String? {
        attribute(element, name) as? String
    }

    private static func element(_ parent: AXUIElement, _ name: String) -> AXUIElement? {
        guard let value = attribute(parent, name), CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
        return (value as! AXUIElement)
    }

    private static func elements(_ parent: AXUIElement, _ name: String) -> [AXUIElement] {
        (attribute(parent, name) as? [AnyObject])?.compactMap { item in
            CFGetTypeID(item) == AXUIElementGetTypeID() ? (item as! AXUIElement) : nil
        } ?? []
    }

    private static func containsAlertDialog(_ element: AXUIElement, depth: Int) -> Bool {
        if string(element, kAXSubroleAttribute) == "AXApplicationAlertDialog" { return true }
        guard depth < 2 else { return false }
        return elements(element, kAXChildrenAttribute).prefix(4).contains { containsAlertDialog($0, depth: depth + 1) }
    }

    /// Buttons inside the sheet in tree order. The dialog's buttons sit six levels down; a page is never inside a sheet.
    private static func collectButtons(_ element: AXUIElement, depth: Int) -> [AXUIElement] {
        if string(element, kAXRoleAttribute) == kAXButtonRole { return [element] }
        guard depth < 8 else { return [] }
        return elements(element, kAXChildrenAttribute).prefix(12).flatMap { collectButtons($0, depth: depth + 1) }
    }

    private static func frame(_ element: AXUIElement) -> CGRect? {
        var origin = CGPoint.zero
        var size = CGSize.zero
        guard let position = attribute(element, kAXPositionAttribute), CFGetTypeID(position) == AXValueGetTypeID(),
              let extent = attribute(element, kAXSizeAttribute), CFGetTypeID(extent) == AXValueGetTypeID(),
              AXValueGetValue(position as! AXValue, .cgPoint, &origin),
              AXValueGetValue(extent as! AXValue, .cgSize, &size) else { return nil }
        return CGRect(origin: origin, size: size)
    }
}

// MARK: - The card

/// What the corner card shows.
struct PickyChromeAutoAllowPresentation: Equatable {
    enum Phase: Equatable {
        case countdown(remaining: Int, total: Int)
        case allowed
        case allowedInstantly
        case denied
        case cancelled
        case failedPermission
        case failedPress
    }

    var phase: Phase
    /// What the countdown ends in, or what Picky tried to press.
    var answer: PickyChromeConsentAnswer = .allow
    /// The Pickle that connects, by its title; nil for Picky itself or a caller with no title.
    var requester: String?
    /// The dialog's frame, so the card goes to that display.
    var dialogFrame: CGRect?
}

enum PickyChromeAutoAllowAction: Equatable {
    case cancel, allowNow, denyNow, allowAlways, openSettings, openPermission, dismiss
}

/// `picky chrome`'s signal, as the executor passes it on.
@MainActor
protocol PickyChromeConsentWatching: AnyObject {
    func setWatching(_ active: Bool, caller: PickyDeviceControlCaller)
}

// MARK: - The controller

/// Watches for the dialog while a `picky chrome` command can connect, and answers it as the user set.
@MainActor
final class PickyChromeAutoAllowController: PickyChromeConsentWatching {
    struct Environment {
        var mode: () -> PickyChromeAutoAllowMode
        var setMode: (PickyChromeAutoAllowMode) -> Void
        var isAccessibilityTrusted: () -> Bool = { AXIsProcessTrusted() }
        var dialogs: PickyChromeConsentDialogAccess = .live
        var openSettings: () -> Void = {}
        var openPermission: () -> Void = {
            if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility") {
                NSWorkspace.shared.open(url)
            }
        }
        var now: () -> TimeInterval = { ProcessInfo.processInfo.systemUptime }
        var sleep: (Duration) async -> Void = { try? await Task.sleep(for: $0) }
        /// How often Chrome's windows are checked for the dialog while watching.
        var pollInterval: Duration = .milliseconds(300)
        /// A command that never says it is done (the CLI was killed) stops counting after this long. picky chrome's
        /// first connection waits up to 200 seconds for Allow.
        var watchLimit: TimeInterval = 210
        var allowedCardDuration: Duration = .seconds(2)
        var allowedInstantlyCardDuration: Duration = .seconds(6)
        var cancelledCardDuration: Duration = .seconds(3)
        var deniedCardDuration: Duration = .seconds(3)
    }

    private struct Watch {
        let caller: PickyDeviceControlCaller
        let expiresAt: TimeInterval
    }

    private let environment: Environment
    private var watches: [Watch] = []
    private var loop: Task<Void, Never>?
    private var pendingAction: PickyChromeAutoAllowAction?
    /// The user stopped the countdown; dialogs are left to them until no command watches any more.
    private var declined = false
    private var cardTask: Task<Void, Never>?

    /// The card, or nil when none shows. The HUD draws it.
    private(set) var presentation: PickyChromeAutoAllowPresentation? {
        didSet { if presentation != oldValue { onPresentationChange?(presentation) } }
    }
    var onPresentationChange: ((PickyChromeAutoAllowPresentation?) -> Void)?

    init(environment: Environment) {
        self.environment = environment
    }

    // MARK: Signals

    func setWatching(_ active: Bool, caller: PickyDeviceControlCaller) {
        dropExpiredWatches()
        if active {
            watches.append(Watch(caller: caller, expiresAt: environment.now() + environment.watchLimit))
            startLoopIfNeeded()
        } else if let index = watches.firstIndex(where: { $0.caller.sessionId == caller.sessionId }) ?? watches.indices.first {
            watches.remove(at: index)
        }
    }

    /// The card's buttons.
    func perform(_ action: PickyChromeAutoAllowAction) {
        switch action {
        case .openSettings:
            environment.openSettings()
            hideCard()
        case .openPermission:
            environment.openPermission()
            hideCard()
        case .dismiss:
            hideCard()
        case .cancel, .allowNow, .denyNow, .allowAlways:
            pendingAction = action
        }
    }

    func stop() {
        loop?.cancel()
        loop = nil
        watches.removeAll()
        hideCard()
    }

    var isWatching: Bool {
        dropExpiredWatches()
        return !watches.isEmpty
    }

    // MARK: Loop

    private func dropExpiredWatches() {
        let now = environment.now()
        watches.removeAll { $0.expiresAt <= now }
    }

    /// The setting is read when a watch starts and again when a dialog shows, not on every poll.
    private func startLoopIfNeeded() {
        guard loop == nil, environment.mode().answer != nil else { return }
        loop = Task { [weak self] in
            await self?.run()
            self?.loop = nil
        }
    }

    private func run() async {
        var failedDialog: PickyChromeConsentDialog?
        while !Task.isCancelled, isWatching {
            if !declined, let dialog = await environment.dialogs.find(), failedDialog != dialog {
                if await answer(dialog) == false { failedDialog = dialog }
            }
            await environment.sleep(environment.pollInterval)
        }
        declined = false
        // A countdown never outlives the commands it was for.
        if case .countdown = presentation?.phase { hideCard() }
    }

    /// Answers one dialog. False when Picky could not press it; the user then does.
    private func answer(_ dialog: PickyChromeConsentDialog) async -> Bool {
        let requester = watches.last?.caller.label
        let mode = environment.mode()
        guard let answer = mode.answer else { return true }
        guard environment.isAccessibilityTrusted() else {
            show(.failedPermission, answer: answer, requester: requester, dialog: dialog, for: nil)
            return false
        }
        pendingAction = nil
        if let total = mode.countdownSeconds {
            switch await countDown(dialog, total: total, answer: answer, requester: requester) {
            case .press: break
            case .pressAndRemember: environment.setMode(.instant)
            case .stop: return true
            }
        } else {
            await environment.sleep(PickyChromeConsentDialogAX.activationGuard)
            guard await environment.dialogs.isShowing(dialog) else { return true }
        }
        if answer == .deny {
            if await environment.dialogs.deny(dialog) {
                show(.denied, answer: answer, requester: requester, dialog: dialog, for: environment.deniedCardDuration)
                return true
            }
        } else {
            let instantly = mode == .instant
            if await environment.dialogs.allow(dialog) {
                show(instantly ? .allowedInstantly : .allowed, answer: answer, requester: requester, dialog: dialog,
                     for: instantly ? environment.allowedInstantlyCardDuration : environment.allowedCardDuration)
                return true
            }
        }
        show(.failedPress, answer: answer, requester: requester, dialog: dialog, for: nil)
        return false
    }

    private enum CountdownEnd { case press, pressAndRemember, stop }

    /// Ticks once a second, checking the user's buttons and the dialog every tenth of one.
    private func countDown(_ dialog: PickyChromeConsentDialog, total: Int, answer: PickyChromeConsentAnswer,
                           requester: String?) async -> CountdownEnd {
        for remaining in stride(from: total, to: 0, by: -1) {
            show(.countdown(remaining: remaining, total: total), answer: answer, requester: requester, dialog: dialog, for: nil)
            for _ in 0..<10 {
                if let action = pendingAction {
                    pendingAction = nil
                    switch action {
                    case .cancel:
                        declined = true
                        show(.cancelled, answer: answer, requester: requester, dialog: dialog, for: environment.cancelledCardDuration)
                        return .stop
                    case .allowNow where answer == .allow, .denyNow where answer == .deny: return .press
                    case .allowAlways where answer == .allow: return .pressAndRemember
                    // A button the card does not show for this answer.
                    case .allowNow, .denyNow, .allowAlways, .openSettings, .openPermission, .dismiss: break
                    }
                }
                // The user answered Chrome's dialog, or the command ended: nothing is left to press.
                let stillShowing = await environment.dialogs.isShowing(dialog)
                if Task.isCancelled || !isWatching || !stillShowing {
                    hideCard()
                    return .stop
                }
                await environment.sleep(.milliseconds(100))
            }
        }
        return .press
    }

    // MARK: Card

    private func show(_ phase: PickyChromeAutoAllowPresentation.Phase, answer: PickyChromeConsentAnswer, requester: String?,
                      dialog: PickyChromeConsentDialog, for duration: Duration?) {
        cardTask?.cancel()
        cardTask = nil
        presentation = PickyChromeAutoAllowPresentation(phase: phase, answer: answer, requester: requester, dialogFrame: dialog.frame)
        guard let duration else { return }
        cardTask = Task { [weak self, environment] in
            await environment.sleep(duration)
            guard !Task.isCancelled else { return }
            self?.hideCard()
        }
    }

    private func hideCard() {
        cardTask?.cancel()
        cardTask = nil
        presentation = nil
    }
}
