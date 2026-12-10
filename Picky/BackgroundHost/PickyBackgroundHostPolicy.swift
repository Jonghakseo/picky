//
//  PickyBackgroundHostPolicy.swift
//  Picky
//
//  Pure decisions for the background Host (docs/host-background-mode.md, U3):
//  whether this Picky may register the LaunchAgent at all, which Host lifetime
//  a launch uses, and how a missing background Host is brought up.
//

import Foundation

/// macOS's state of the Host's LaunchAgent (`SMAppService.Status`), kept as Picky's own
/// type so tests can drive every state with a fake service.
enum PickyBackgroundHostAgentStatus: Equatable {
    /// Registered and allowed: launchd runs the Host.
    case enabled
    /// Registered, but the user must allow it in System Settings > General > Login Items.
    case requiresApproval
    case notRegistered
    /// The plist is missing from this bundle.
    case notFound
}

/// Whether this copy of Picky may register the LaunchAgent. Only an installed
/// release runs the Host under launchd: a development build shares the support
/// folder and port 17631 with the release (docs/harness-upgrade-plan.md 4.5), and
/// its agentd may be the source tree it was started from.
enum PickyBackgroundHostAvailability: Equatable {
    case available
    case developmentBuild

    static let releaseBundleIdentifier = "com.jonghakseo.picky"
    /// The LaunchAgent's `BundleProgram`, which only scripts/package-signed-app.sh builds.
    static let programRelativePath = "Contents/Helpers/picky-host"

    static func resolve(
        bundleIdentifier: String?,
        bundleURL: URL,
        environment: [String: String],
        fileManager: FileManager = .default
    ) -> Self {
        guard bundleIdentifier == releaseBundleIdentifier else { return .developmentBuild }
        if let root = environment["PICKY_AGENTD_ROOT"], !root.isEmpty { return .developmentBuild }
        let program = bundleURL.appendingPathComponent(programRelativePath).path
        guard fileManager.isExecutableFile(atPath: program) else { return .developmentBuild }
        return .available
    }
}

/// How a launch in background lifetime starts the Host when none is running.
enum PickyBackgroundHostStart: Equatable {
    /// launchd runs it from the registered LaunchAgent (release builds).
    case launchAgent
    /// The app starts it in its own session, detached from the app (development builds).
    case detachedProcess
}

/// Which Host a launch of Picky uses (docs/host-background-mode.md, section 8).
enum PickyHostLaunchMode: Equatable {
    /// The app starts the Host as its child, and the Host ends with the app.
    case appChild
    /// The Host outlives the app; the app attaches to it.
    case background(PickyBackgroundHostStart)

    var isBackground: Bool {
        if case .background = self { return true }
        return false
    }
}

enum PickyHostLaunchModePolicy {
    /// `PICKY_BACKGROUND_HOST=1` or `0` overrides the setting, for development and checks.
    static let environmentOverrideKey = "PICKY_BACKGROUND_HOST"

    /// The variable's answer, when it is one of the two values it takes; anything else is no override.
    static func environmentOverride(_ environment: [String: String]) -> Bool? {
        switch environment[environmentOverrideKey] {
        case "1": true
        case "0": false
        default: nil
        }
    }

    static func mode(
        isRunningUnitTests: Bool,
        environment: [String: String],
        settingEnabled: Bool,
        availability: PickyBackgroundHostAvailability,
        agentStatus: PickyBackgroundHostAgentStatus
    ) -> PickyHostLaunchMode {
        guard !isRunningUnitTests else { return .appChild }
        // A development build stays in app lifetime unless the variable asks otherwise (decision D6).
        let wanted = environmentOverride(environment) ?? (settingEnabled && availability == .available)
        guard wanted else { return .appChild }
        guard availability == .available else { return .background(.detachedProcess) }
        switch agentStatus {
        // Not registered yet: waking the Host registers it, and RunAtLoad starts it.
        case .enabled, .notRegistered: return .background(.launchAgent)
        // launchd will not run it until the user allows it, so this run keeps its own Host.
        case .requiresApproval, .notFound: return .appChild
        }
    }
}

/// What waking a missing background Host does, by the LaunchAgent's state.
enum PickyBackgroundHostWakeAction: Equatable {
    /// Register the agent; launchd starts it at once (RunAtLoad).
    case register
    /// The agent is registered but its Host is not running: after `stopHost` (exit 0,
    /// which KeepAlive does not restart), after a crash loop launchd gave up on, or
    /// after the Host exited because another Host held the port. `launchctl kickstart`
    /// starts the loaded job again; it does nothing while the job runs.
    case kickstart
    /// launchd cannot run it now; the app runs its own Host for this run.
    case unavailable(PickyBackgroundHostAgentStatus)

    static func resolve(_ status: PickyBackgroundHostAgentStatus) -> Self {
        switch status {
        case .notRegistered: .register
        case .enabled: .kickstart
        case .requiresApproval, .notFound: .unavailable(status)
        }
    }
}
