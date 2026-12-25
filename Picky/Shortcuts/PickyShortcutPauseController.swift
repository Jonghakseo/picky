//
//  PickyShortcutPauseController.swift
//  Picky
//
//  Owns whether Picky's global shortcuts are paused and why (`PickyShortcutPause.swift` holds the rules). It follows
//  the app in front for the automatic pause, tells the user about a pause they may not expect, and keeps the rules
//  the user chose. Those are about the apps on this Mac, so they are stored here and not in settings.json.
//

import AppKit
import Combine

@MainActor
final class PickyShortcutPauseController: ObservableObject {
    struct Environment {
        /// The app in front, or nil when there is none or it is Picky.
        var frontApp: () -> PickyShortcutPauseFrontApp?
        var now: () -> Date = Date.init
        var loadSettings: () -> PickyShortcutPauseSettings
        var saveSettings: (PickyShortcutPauseSettings) -> Void
        /// Whether the user has already been told that a game pauses shortcuts by itself.
        var hasExplainedAutomaticPause: () -> Bool
        var markAutomaticPauseExplained: () -> Void
    }

    /// The one the app uses. Tests make their own with a fake environment.
    static let shared = PickyShortcutPauseController()

    /// Why shortcuts are paused, nil while they work.
    @Published private(set) var cause: PickyShortcutPauseCause?
    /// When shortcuts pause by themselves.
    @Published private(set) var settings: PickyShortcutPauseSettings
    /// A shortcut was pressed during a pause the user made and may have forgotten.
    let reminders = PassthroughSubject<Void, Never>()
    /// The first automatic pause, with the name of the app that caused it.
    let automaticPauseExplanations = PassthroughSubject<String, Never>()

    var isPaused: Bool { cause != nil }

    private let environment: Environment
    private var state = PickyShortcutPauseState()
    private var lastReminderAt: Date?
    /// The app in front when it was last read. A pressed shortcut is judged against it, so a game that presses
    /// Picky's shortcuts many times a second never makes Picky read the window list.
    private var front: PickyShortcutPauseFrontApp?
    private var monitorCancellable: AnyCancellable?
    private var workspaceObservers: [NSObjectProtocol] = []
    private var fullScreenPoll: Timer?

    init(environment: Environment = .live) {
        self.environment = environment
        settings = environment.loadSettings()
    }

    /// Connects the pause to the shortcuts it stops and starts following the app in front. Push to Talk is dropped
    /// in the monitor, where its press and release are paired; Quick Input and Focus Pickle where they complete.
    func attach(monitor: GlobalPushToTalkShortcutMonitor, arbiter: PickyGlobalShortcutArbiter) {
        monitor.onBlockedPress = { [weak self] in
            MainActor.assumeIsolated { _ = self?.blocksShortcut() }
        }
        arbiter.blocksShortcut = { [weak self] in self?.blocksShortcut() ?? false }
        monitorCancellable = $cause
            .map { $0 != nil }
            .removeDuplicates()
            .sink { [weak monitor] in monitor?.isShortcutPaused = $0 }
        startObserving()
    }

    func pause() {
        state.pause()
        publish()
    }

    func resume() {
        state.resume()
        lastReminderAt = nil
        publish()
    }

    func toggle() {
        if isPaused { resume() } else { pause() }
    }

    func update(_ settings: PickyShortcutPauseSettings) {
        guard settings != self.settings else { return }
        self.settings = settings
        environment.saveSettings(settings)
        refreshFrontApp()
    }

    /// Reads the app in front again and applies the automatic rules to it.
    func refreshFrontApp() {
        front = environment.frontApp()
        let wasPaused = isPaused
        state.setAutomaticApp(PickyShortcutPausePolicy.automaticApp(front: front, settings: settings))
        publish()
        if !wasPaused, case .automatic(let appName) = cause, !environment.hasExplainedAutomaticPause() {
            environment.markAutomaticPauseExplained()
            automaticPauseExplanations.send(appName)
        }
        // A game can enter or leave full screen without an app or Space change, so it is watched while it is in front.
        setPollsFullScreen(workspaceObservers.isEmpty == false && settings.pausesDuringGames && front?.isGame == true)
    }

    /// Called for every Picky shortcut the user presses. Returns true when it must not run.
    func blocksShortcut() -> Bool {
        guard isPaused else { return false }
        let now = environment.now()
        if PickyShortcutPausePolicy.remindsUser(cause: cause, front: front),
           PickyShortcutPausePolicy.isReminderDue(lastShownAt: lastReminderAt, now: now) {
            lastReminderAt = now
            reminders.send()
        }
        return true
    }

    /// Starts following the app in front. Without it only the manual pause works.
    func startObserving() {
        guard workspaceObservers.isEmpty, PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return }
        let center = NSWorkspace.shared.notificationCenter
        for name in [NSWorkspace.didActivateApplicationNotification, NSWorkspace.activeSpaceDidChangeNotification] {
            workspaceObservers.append(center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.refreshFrontApp() }
            })
        }
        refreshFrontApp()
    }

    func stopObserving() {
        workspaceObservers.forEach(NSWorkspace.shared.notificationCenter.removeObserver)
        workspaceObservers.removeAll()
        setPollsFullScreen(false)
    }

    private func publish() {
        if cause != state.cause { cause = state.cause }
    }

    private func setPollsFullScreen(_ polls: Bool) {
        guard polls != (fullScreenPoll != nil) else { return }
        fullScreenPoll?.invalidate()
        fullScreenPoll = polls ? Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.refreshFrontApp() }
        } : nil
    }
}

extension PickyShortcutPauseController.Environment {
    private static let explainedKey = "shortcutPause.didExplainAutomaticPause"
    private static let settingsKey = "shortcutPause.settings"

    /// `PickyRuntimeEnvironment.userDefaults` is a separate suite under unit tests.
    static var live: Self {
        let defaults = PickyRuntimeEnvironment.userDefaults
        return Self(
            // Unit tests and offscreen renders never read the desktop.
            frontApp: { PickyRuntimeEnvironment.allowsUserEnvironmentEffects ? PickyShortcutPauseFrontAppProbe.frontApp() : nil },
            loadSettings: {
                defaults.data(forKey: settingsKey).flatMap { try? JSONDecoder().decode(PickyShortcutPauseSettings.self, from: $0) } ?? .defaults
            },
            saveSettings: { settings in
                if let data = try? JSONEncoder().encode(settings) { defaults.set(data, forKey: settingsKey) }
            },
            hasExplainedAutomaticPause: { defaults.bool(forKey: explainedKey) },
            markAutomaticPauseExplained: { defaults.set(true, forKey: explainedKey) }
        )
    }
}

/// Reads the app in front from the system. Window bounds need no Screen Recording permission.
@MainActor
enum PickyShortcutPauseFrontAppProbe {
    private static var gameCategoryByBundleID: [String: Bool] = [:]

    static func frontApp() -> PickyShortcutPauseFrontApp? {
        guard let app = NSWorkspace.shared.frontmostApplication,
              let bundleID = app.bundleIdentifier,
              app.processIdentifier != ProcessInfo.processInfo.processIdentifier else { return nil }
        return PickyShortcutPauseFrontApp(
            bundleID: bundleID,
            name: app.localizedName ?? bundleID,
            isGame: isGame(bundleID: bundleID, bundleURL: app.bundleURL),
            isFullScreen: isFullScreen(processID: app.processIdentifier)
        )
    }

    static func app(at url: URL) -> PickyShortcutPauseApp? {
        guard let bundle = Bundle(url: url), let bundleID = bundle.bundleIdentifier else { return nil }
        return PickyShortcutPauseApp(bundleID: bundleID, name: FileManager.default.displayName(atPath: url.path))
    }

    private static func isGame(bundleID: String, bundleURL: URL?) -> Bool {
        if let known = gameCategoryByBundleID[bundleID] { return known }
        let category = bundleURL.flatMap(Bundle.init(url:))?.object(forInfoDictionaryKey: "LSApplicationCategoryType") as? String
        let isGame = PickyShortcutPausePolicy.isGameCategory(category)
        gameCategoryByBundleID[bundleID] = isGame
        return isGame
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
