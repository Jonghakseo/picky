//
//  PickyQuitCommands.swift
//  Picky
//
//  The quit and restart entries of the menu bar menu and the Hub sidebar. While
//  this run's Host outlives the app, quitting offers two ways: quit Picky and
//  leave the background work running, or stop the background work as well.
//  docs/host-background-mode.md, U3.
//

import AppKit

enum PickyQuitMenuItem: String, Equatable {
    /// The app and its Host end together.
    case quit
    /// Relaunch for a setting that applies only at start (`PickyRestartRequirement`).
    case restart
    /// Quit the app; the background Host keeps running.
    case quitKeepingBackground
    /// Stop the background Host, then quit.
    case quitStoppingBackground

    var titleKey: String {
        switch self {
        case .quit: "common.quit"
        case .restart: "common.restart"
        case .quitKeepingBackground: "hub.menu.quitKeepingBackground"
        case .quitStoppingBackground: "hub.menu.quitStoppingBackground"
        }
    }

    static func items(requiresRestart: Bool, hostRunsInBackground: Bool) -> [PickyQuitMenuItem] {
        guard hostRunsInBackground else { return [requiresRestart ? .restart : .quit] }
        // Leaving the Host running stays possible while a restart is pending: a background
        // Host applies such settings only when the user restarts it.
        return requiresRestart
            ? [.quitKeepingBackground, .restart, .quitStoppingBackground]
            : [.quitKeepingBackground, .quitStoppingBackground]
    }
}

@MainActor
final class PickyQuitCommands {
    private let backgroundHost: PickyBackgroundHostController
    private let terminate: () -> Void
    private let relaunch: () -> Void
    private let reportStopFailure: () -> Void

    init(
        backgroundHost: PickyBackgroundHostController,
        terminate: @escaping () -> Void = { NSApp.terminate(nil) },
        relaunch: @escaping () -> Void = { PickyRelauncher.relaunchAndTerminate() },
        reportStopFailure: @escaping () -> Void = PickyQuitCommands.showStopFailure
    ) {
        self.backgroundHost = backgroundHost
        self.terminate = terminate
        self.relaunch = relaunch
        self.reportStopFailure = reportStopFailure
    }

    /// Picky stays open when the Host it was asked to stop is still running: quitting
    /// would leave the work running against the user's choice, and a relaunch would
    /// attach to the old Host without the new settings.
    static func showStopFailure() {
        let alert = NSAlert()
        alert.messageText = L10n.t("hub.menu.stopBackgroundFailed.title")
        alert.informativeText = L10n.t("hub.menu.stopBackgroundFailed.body")
        alert.addButton(withTitle: L10n.t("common.ok"))
        alert.runModal()
    }

    func items(requiresRestart: Bool) -> [PickyQuitMenuItem] {
        PickyQuitMenuItem.items(requiresRestart: requiresRestart, hostRunsInBackground: backgroundHost.hostRunsInBackground)
    }

    /// While the background Host is being stopped or restarted, the quit choices wait.
    var isBusy: Bool { backgroundHost.isBusy }

    func perform(_ item: PickyQuitMenuItem) {
        guard !backgroundHost.isBusy else { return }
        switch item {
        case .quit, .quitKeepingBackground:
            terminate()
        case .quitStoppingBackground:
            Task { [backgroundHost, terminate, reportStopFailure] in
                guard await backgroundHost.stopBackgroundHostForQuit() else { return reportStopFailure() }
                terminate()
            }
        case .restart:
            // A setting that needs a restart is one the Host reads when it starts, so a
            // background Host is stopped first; the relaunched app wakes a new one.
            guard backgroundHost.hostRunsInBackground else {
                relaunch()
                return
            }
            Task { [backgroundHost, relaunch, reportStopFailure] in
                guard await backgroundHost.stopBackgroundHostForQuit() else { return reportStopFailure() }
                relaunch()
            }
        }
    }
}
