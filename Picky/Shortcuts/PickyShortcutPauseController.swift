//
//  PickyShortcutPauseController.swift
//  Picky
//
//  Owns whether the user paused Picky's global shortcuts (`PickyShortcutPause.swift` holds the rules) and reminds
//  them of a pause they may have forgotten. The pause is not stored: Picky starts with its shortcuts on.
//

import AppKit
import Combine

@MainActor
final class PickyShortcutPauseController: ObservableObject {
    struct Environment {
        /// The app in front, or nil when there is none or it is Picky.
        var frontApp: () -> PickyShortcutPauseFrontApp?
        var now: () -> Date = Date.init
    }

    /// The one the app uses. Tests make their own with a fake environment.
    static let shared = PickyShortcutPauseController()

    @Published private(set) var isPaused = false
    /// A shortcut was pressed during a pause the user may have forgotten.
    let reminders = PassthroughSubject<Void, Never>()

    private let environment: Environment
    private var lastReminderCheckAt: Date?
    private var monitorCancellable: AnyCancellable?

    init(environment: Environment = .live) {
        self.environment = environment
    }

    /// Connects the pause to the shortcuts it stops. Push to Talk is dropped in the monitor, where its press and
    /// release are paired; Quick Input and Focus Pickle where they complete.
    func attach(monitor: GlobalPushToTalkShortcutMonitor, arbiter: PickyGlobalShortcutArbiter) {
        monitor.onBlockedPress = { [weak self] in
            MainActor.assumeIsolated { _ = self?.blocksShortcut() }
        }
        arbiter.blocksShortcut = { [weak self] in self?.blocksShortcut() ?? false }
        monitorCancellable = $isPaused
            .removeDuplicates()
            .sink { [weak monitor] in monitor?.isShortcutPaused = $0 }
    }

    func pause() {
        guard !isPaused else { return }
        lastReminderCheckAt = nil
        isPaused = true
    }

    func resume() {
        guard isPaused else { return }
        isPaused = false
    }

    func toggle() {
        if isPaused { resume() } else { pause() }
    }

    /// Called for every Picky shortcut the user presses. Returns true when it must not run.
    func blocksShortcut() -> Bool {
        guard isPaused else { return false }
        let now = environment.now()
        // The app in front is read at most once in the interval, reminder or not: a game can press these shortcuts
        // many times a second, and reading it lists the windows on screen.
        if PickyShortcutPausePolicy.isReminderDue(lastCheckedAt: lastReminderCheckAt, now: now) {
            lastReminderCheckAt = now
            if PickyShortcutPausePolicy.remindsUser(front: environment.frontApp()) { reminders.send() }
        }
        return true
    }
}

extension PickyShortcutPauseController.Environment {
    static var live: Self {
        // Unit tests and offscreen renders never read the desktop.
        Self(frontApp: { PickyRuntimeEnvironment.allowsUserEnvironmentEffects ? PickyShortcutPauseFrontAppProbe.frontApp() : nil })
    }
}

/// Reads the app in front from the system. Window bounds need no Screen Recording permission.
@MainActor
enum PickyShortcutPauseFrontAppProbe {
    static func frontApp() -> PickyShortcutPauseFrontApp? {
        guard let app = NSWorkspace.shared.frontmostApplication,
              app.processIdentifier != ProcessInfo.processInfo.processIdentifier else { return nil }
        let category = app.bundleURL.flatMap(Bundle.init(url:))?.object(forInfoDictionaryKey: "LSApplicationCategoryType") as? String
        return PickyShortcutPauseFrontApp(
            isGame: PickyShortcutPausePolicy.isGameCategory(category),
            isFullScreen: isFullScreen(processID: app.processIdentifier)
        )
    }

    private static func isFullScreen(processID: pid_t) -> Bool {
        guard let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
            as? [[String: Any]] else { return false }
        let frames = windows.compactMap { window -> CGRect? in
            guard (window[kCGWindowOwnerPID as String] as? pid_t) == processID,
                  let bounds = window[kCGWindowBounds as String] as? [String: CGFloat] else { return nil }
            return CGRect(dictionaryRepresentation: bounds as CFDictionary)
        }
        return !PickyHubPresentationDisplayPolicy.fullScreenDisplayIDs(
            displays: PickyHubDisplaySnapshot.displays(), externalWindowFrames: frames
        ).isEmpty
    }
}
