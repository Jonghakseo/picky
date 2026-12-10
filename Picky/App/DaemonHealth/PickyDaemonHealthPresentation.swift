//
//  PickyDaemonHealthPresentation.swift
//  Picky
//
//  What the HUD status panel and the Hub dashboard card say when the local
//  picky-agentd service is restarting or has stopped for good. Pure policy over
//  the launcher's published state so both surfaces show the same cause, copy,
//  and recovery actions.
//

import Foundation

/// The process listening on the daemon's port when Picky could not bind it.
struct PickyPortOwner: Equatable {
    let pid: Int32
    /// App name for GUI apps, otherwise the executable name.
    let name: String
}

enum PickyDaemonHealthAction: String, Equatable, CaseIterable {
    /// Stop the failed launcher and start a fresh run (restart counter reset).
    case retry
    /// Bundle files are missing; reinstalling is the only fix.
    case openDownloadPage
    case reportProblem
    case viewLogs
    /// Another Picky's background Host holds the support folder: stop it (after the user confirms) and start this app's.
    case stopOtherHostAndStart
    /// A Host of the previous build is finishing its work: stop that work and switch to this build at once.
    case switchNow

    var titleKey: String { "daemonHealth.action.\(rawValue)" }
}

struct PickyDaemonHealthPresentation: Equatable {
    enum Kind: Equatable {
        /// Informational. The launcher is still trying; no action is offered.
        case restarting
        /// Final. The launcher stopped trying until the user acts.
        case failed
        /// Informational. After an update the Host of the previous build finishes its work before this build's Host
        /// takes over (`PickyHostHandoverCoordinator`); "Switch now" is offered.
        case switchingVersion
    }

    let kind: Kind
    let title: String
    let detail: String
    /// One technical line for the Hub card (port, exit code, path). Never the only explanation.
    let technicalDetail: String?
    let primaryAction: PickyDaemonHealthAction?
    let secondaryActions: [PickyDaemonHealthAction]

    var allActions: [PickyDaemonHealthAction] { (primaryAction.map { [$0] } ?? []) + secondaryActions }

    /// Whether a notice the user closed is still the one shown. The version handover's wait changes only its count of work left
    /// every few seconds; that is the same notice, so it stays closed. A new step (another title) is a new notice.
    func isSameNotice(as other: PickyDaemonHealthPresentation) -> Bool {
        guard kind == .switchingVersion, other.kind == .switchingVersion else { return self == other }
        return title == other.title
    }

    static let downloadPageURL = URL(string: "https://picky.day")!

    /// The first restart usually completes within a second, so showing it only
    /// flashes a panel. The panel appears from the second consecutive restart.
    static let firstVisibleRestartAttempt = 2

    static func make(
        state: PickyDaemonLifecycleState,
        terminalFailure: PickyDaemonTerminalFailure?,
        nodeSource: PickyNodeSource,
        bundleShipsNodeRuntime: Bool = false,
        portOwner: PickyPortOwner? = nil
    ) -> PickyDaemonHealthPresentation? {
        switch state {
        case .restarting(let attempt, _):
            guard attempt >= firstVisibleRestartAttempt else { return nil }
            return PickyDaemonHealthPresentation(
                kind: .restarting,
                title: L10n.t("daemonHealth.restarting.title"),
                detail: L10n.t("daemonHealth.restarting.detail"),
                technicalDetail: nil,
                primaryAction: nil,
                secondaryActions: []
            )
        case .failedToStart(let message):
            let failure = terminalFailure
                ?? PickyDaemonTerminalFailure(cause: .launchFailed, message: message)
            return failed(failure, nodeSource: nodeSource, bundleShipsNodeRuntime: bundleShipsNodeRuntime, portOwner: portOwner)
        case .stopped, .starting, .running, .crashed:
            return nil
        }
    }

    private static func failed(
        _ failure: PickyDaemonTerminalFailure,
        nodeSource: PickyNodeSource,
        bundleShipsNodeRuntime: Bool,
        portOwner: PickyPortOwner?
    ) -> PickyDaemonHealthPresentation {
        let attempts = failure.restartAttempts > 0
            ? L10n.t("daemonHealth.meta.attempts", failure.restartAttempts)
            : nil
        switch failure.cause {
        case .portInUse:
            // Ports and exit codes are identifiers: pass them as strings so no locale adds digit grouping.
            let port = String(failure.port ?? 0)
            return PickyDaemonHealthPresentation(
                kind: .failed,
                title: L10n.t("daemonHealth.portInUse.title", port),
                // Naming the process lets the user find and quit it instead of guessing.
                detail: portOwner.map { L10n.t("daemonHealth.portInUse.detailWithOwner", $0.name, String($0.pid)) }
                    ?? L10n.t("daemonHealth.portInUse.detail"),
                technicalDetail: join(L10n.t("daemonHealth.meta.port", port), attempts),
                primaryAction: .retry,
                secondaryActions: [.viewLogs]
            )
        case .repeatedCrash:
            let exitCode = failure.lastExitCode.map { L10n.t("daemonHealth.meta.exitCode", String($0)) }
            return PickyDaemonHealthPresentation(
                kind: .failed,
                title: L10n.t("daemonHealth.repeatedCrash.title"),
                detail: L10n.t("daemonHealth.repeatedCrash.detail", failure.restartAttempts),
                technicalDetail: join(exitCode, attempts),
                primaryAction: .retry,
                secondaryActions: [.reportProblem, .viewLogs]
            )
        case .nodeMissing, .nodeUnsupported, .agentdMissing:
            // Only the shipped bundle can be repaired by reinstalling. When the bundle
            // ships its own Node, a launch that fell back to PATH node still means the
            // shipped runtime is broken. A developer override (PICKY_NODE_PATH, PATH node
            // with no bundled runtime, source checkout) gets the launcher's own message,
            // which names the variable or version to fix.
            let shippedRuntimeBroken = nodeSource == .bundled || (bundleShipsNodeRuntime && nodeSource != .override)
            if shippedRuntimeBroken || (failure.cause == .agentdMissing && nodeSource != .override) {
                return PickyDaemonHealthPresentation(
                    kind: .failed,
                    title: L10n.t("daemonHealth.reinstall.title"),
                    detail: L10n.t("daemonHealth.reinstall.detail"),
                    technicalDetail: nil,
                    primaryAction: .openDownloadPage,
                    secondaryActions: [.viewLogs]
                )
            }
            return PickyDaemonHealthPresentation(
                kind: .failed,
                title: L10n.t("daemonHealth.developerNode.title"),
                detail: L10n.t("daemonHealth.developerNode.detail"),
                technicalDetail: failure.message,
                primaryAction: nil,
                secondaryActions: [.viewLogs]
            )
        case .otherHostRunning:
            // Never retried on its own: the other Host runs the user's Pickles, so only the user decides to stop it.
            let holder = failure.otherHost
            let technicalDetail = join(
                holder?.buildId.map { L10n.t("daemonHealth.meta.hostBuild", $0) },
                holder?.pid.map { L10n.t("daemonHealth.meta.pid", String($0)) }
            )
            guard holder?.isBackground == true else {
                // Another app's own Host ends with that app; stopping it here would only have that app start it again.
                return PickyDaemonHealthPresentation(
                    kind: .failed,
                    title: L10n.t("daemonHealth.otherApp.title"),
                    detail: L10n.t("daemonHealth.otherApp.detail"),
                    technicalDetail: technicalDetail,
                    primaryAction: .retry,
                    secondaryActions: [.viewLogs]
                )
            }
            return PickyDaemonHealthPresentation(
                kind: .failed,
                title: L10n.t("daemonHealth.otherHost.title"),
                detail: L10n.t("daemonHealth.otherHost.detail"),
                technicalDetail: technicalDetail,
                primaryAction: .stopOtherHostAndStart,
                secondaryActions: [.viewLogs]
            )
        case .hostStopped:
            return PickyDaemonHealthPresentation(
                kind: .failed,
                title: L10n.t("daemonHealth.hostStopped.title"),
                detail: L10n.t("daemonHealth.hostStopped.detail"),
                technicalDetail: nil,
                primaryAction: .retry,
                secondaryActions: [.viewLogs]
            )
        case .launchFailed:
            return PickyDaemonHealthPresentation(
                kind: .failed,
                title: L10n.t("daemonHealth.launchFailed.title"),
                detail: L10n.t("daemonHealth.launchFailed.detail"),
                technicalDetail: attempts,
                primaryAction: .retry,
                secondaryActions: [.reportProblem, .viewLogs]
            )
        }
    }

    private static func join(_ parts: String?...) -> String? {
        let present = parts.compactMap { $0 }
        return present.isEmpty ? nil : present.joined(separator: " · ")
    }
}
