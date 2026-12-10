//
//  PickyBackgroundHostController.swift
//  Picky
//
//  "Keep running after Picky quits": registers the Host's LaunchAgent
//  (`SMAppService.agent`, Contents/Library/LaunchAgents/com.jonghakseo.picky.host.plist)
//  to match the `backgroundHost.enabled` setting, wakes a background Host that
//  is not running, restarts it, and stops it for good. Like
//  `PickyLoginItemController`, macOS owns the registration; tests pass a fake
//  service and never register anything. docs/host-background-mode.md, U3.
//

import Combine
import Darwin
import Foundation
import ServiceManagement

@MainActor
protocol PickyBackgroundHostAgentService: AnyObject {
    var status: PickyBackgroundHostAgentStatus { get }
    func register() throws
    func unregister() throws
    /// Starts the registered job when its Host is not running. Throws when launchd refuses.
    func start() async throws
}

/// The app's launcher, as far as turning background lifetime off and restarting it need (`PickyAgentDaemonLauncher`).
@MainActor
protocol PickyBackgroundHostLink: AnyObject {
    /// Lets go of the background Host first (the launcher watches it and would start it again), asks it to stop for good
    /// (`stopHost`, exit 0, so launchd does not start it again either), and waits until it is gone. True when no Host of this
    /// app is left running.
    func stopBackgroundHost() async -> Bool
    /// Lets go of the Host without stopping it, so the launcher's watch does not start it again.
    func stop()
    /// Attaches again, waking the Host through launchd.
    func start()
    /// For the rest of this run the Host is the app's own child.
    func continueAsAppChild()
}

extension PickyAgentDaemonLauncher: PickyBackgroundHostLink {}

@MainActor
final class PickySMAppServiceHostAgent: PickyBackgroundHostAgentService {
    static let label = "com.jonghakseo.picky.host"
    static let plistName = "\(label).plist"

    private let service = SMAppService.agent(plistName: PickySMAppServiceHostAgent.plistName)

    var status: PickyBackgroundHostAgentStatus {
        switch service.status {
        case .enabled: .enabled
        case .requiresApproval: .requiresApproval
        case .notRegistered: .notRegistered
        case .notFound: .notFound
        @unknown default: .notFound
        }
    }

    func register() throws { try service.register() }
    func unregister() throws { try service.unregister() }

    /// SMAppService has no call that starts a loaded job, so this asks launchd directly. The job is
    /// the one this app registered, in the user's own GUI domain. A job macOS lists as enabled but
    /// launchd has not loaded fails here, so the caller falls back instead of waiting.
    func start() async throws {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/bin/launchctl")
        process.arguments = ["kickstart", "gui/\(getuid())/\(Self.label)"]
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        let status: Int32 = try await withCheckedThrowingContinuation { continuation in
            process.terminationHandler = { continuation.resume(returning: $0.terminationStatus) }
            do { try process.run() } catch {
                process.terminationHandler = nil
                continuation.resume(throwing: error)
            }
        }
        guard status == 0 else { throw PickyBackgroundHostStartError(status: status) }
    }
}

struct PickyBackgroundHostStartError: LocalizedError, Equatable {
    let status: Int32
    var errorDescription: String? { "launchctl kickstart exited \(status)" }
}

enum PickyBackgroundHostWakeResult: Equatable {
    /// launchd is starting the Host; the launcher waits for its connection file.
    case starting
    /// launchd cannot run it; the launcher starts the Host as its own child for this run.
    case unavailable(PickyBackgroundHostAgentStatus)
    case failed(String)
}

@MainActor
final class PickyBackgroundHostController: ObservableObject {
    @Published private(set) var agentStatus: PickyBackgroundHostAgentStatus
    /// The user's choice (`backgroundHost.enabled`).
    @Published private(set) var isEnabled: Bool
    /// Whether this run's Host outlives the app. Decided at launch; false again once
    /// the user turns background lifetime off.
    @Published private(set) var hostRunsInBackground = false
    /// A turn-off or restart is waiting for the Host.
    @Published private(set) var isBusy = false
    /// A registration macOS refused.
    @Published private(set) var lastError: String?
    /// The background Host did not stop when turning off or restarting asked it to.
    @Published private(set) var stopFailed = false
    /// True once the launcher asked for this run's mode. Until a launcher can attach to a
    /// background Host, the switch stays hidden: turning it on would register a Host the app
    /// never uses.
    @Published private(set) var isWiredToLauncher = false

    let availability: PickyBackgroundHostAvailability
    var isAvailable: Bool { availability == .available }

    private let service: PickyBackgroundHostAgentService
    /// The launcher, which the app makes after this controller decided the launch mode (`connect`).
    private weak var host: PickyBackgroundHostLink?
    /// Writes `backgroundHost.enabled`. The app writes it through the Hub's settings view
    /// model, so the restart requirement sees the change at once.
    private let saveEnabled: (Bool) -> Void
    private let environment: [String: String]
    private let isRunningUnitTests: Bool
    init(
        service: PickyBackgroundHostAgentService? = nil,
        host: PickyBackgroundHostLink? = nil,
        isEnabled: Bool,
        saveEnabled: @escaping (Bool) -> Void,
        availability: PickyBackgroundHostAvailability,
        environment: [String: String] = ProcessInfo.processInfo.environment,
        isRunningUnitTests: Bool = PickyRuntimeEnvironment.isRunningUnitTests
    ) {
        let service = service ?? PickySMAppServiceHostAgent()
        self.service = service
        self.host = host
        self.saveEnabled = saveEnabled
        self.availability = availability
        self.environment = environment
        self.isRunningUnitTests = isRunningUnitTests
        // A development build never asks macOS about Picky's agent: its own bundle's
        // answer would be about a plist it does not register.
        self.agentStatus = availability == .available ? service.status : .notRegistered
        self.isEnabled = isEnabled
    }

    /// The Host lifetime of this launch (`PickyHostLifetimeMode.resolve`). Call once, before the launcher is made.
    func resolveLaunchMode(settings: PickyBackgroundHostSettings? = nil) -> PickyHostLifetimeMode {
        refresh()
        let mode = PickyHostLifetimeMode.resolve(
            environment: environment,
            settings: settings ?? PickyBackgroundHostSettings(enabled: isEnabled),
            availability: availability,
            agentStatus: agentStatus,
            isRunningUnitTests: isRunningUnitTests
        )
        hostRunsInBackground = mode == .background
        isWiredToLauncher = true
        return mode
    }

    /// How a background Host that is not running starts.
    var hostStart: PickyBackgroundHostStart { .resolve(availability) }

    /// The launcher this controller stops, restarts, and moves to an app-child Host.
    func connect(_ launcher: PickyBackgroundHostLink) {
        host = launcher
    }

    /// The launcher gave up on the background Host (launchd did not start it in time, or waking
    /// it failed) and runs its own for this run: quitting now ends the Host with the app.
    func hostFellBackToAppChild() {
        hostRunsInBackground = false
    }

    /// The switch is on, but this run's Host still ends with the app and a restart would move it to launchd.
    /// The quit button then reads Restart (`PickyRestartRequirement`).
    var needsRestartToRunInBackground: Bool {
        PickyBackgroundHostRestartPolicy.needsRestart(
            settingEnabled: isEnabled, availability: availability, agentStatus: agentStatus, hostRunsInBackground: hostRunsInBackground
        )
    }

    /// At launch: a release whose setting is off removes a registration left from an
    /// earlier run, so launchd never starts a Host the user turned off.
    func applyLaunchPolicy() {
        guard isAvailable, !isRunningUnitTests else { return }
        // PICKY_BACKGROUND_HOST decides this run without changing what the user chose.
        guard PickyHostLifetimeMode.environmentOverride(environment) == nil else { return }
        refresh()
        if !isEnabled, agentStatus == .enabled || agentStatus == .requiresApproval {
            do { try service.unregister() } catch { print("⚠️ Picky: Failed to unregister the background Host: \(error)") }
            refresh()
        }
    }

    /// The launcher found no Host while this run uses the LaunchAgent.
    func wakeHost() async -> PickyBackgroundHostWakeResult {
        refresh()
        do {
            switch PickyBackgroundHostWakeAction.resolve(agentStatus) {
            case .register:
                try service.register()
                refresh()
                // A first registration can need the user's approval before launchd runs it.
                if agentStatus != .enabled { return .unavailable(agentStatus) }
            case .kickstart:
                try await service.start()
            case .unavailable(let status):
                return .unavailable(status)
            }
            return .starting
        } catch {
            return .failed(error.localizedDescription)
        }
    }

    /// The Hub switch. Turning on registers the agent now, so macOS's notice and any
    /// approval show beside the switch; the Host moves to launchd the next time Picky
    /// starts (`PickyRestartRequirement`), so running work is not cut. Turning off stops
    /// the background Host now and removes the agent; the launcher then starts the Host
    /// as the app's child again.
    func setEnabled(_ enabled: Bool) async {
        guard isAvailable, !isBusy, enabled != isEnabled else { return }
        lastError = nil
        stopFailed = false
        if enabled {
            do {
                try service.register()
                save(enabled: true)
            } catch {
                lastError = error.localizedDescription
            }
            refresh()
            return
        }
        isBusy = true
        defer { isBusy = false }
        save(enabled: false)
        let wasBackground = hostRunsInBackground
        // Let go first (the launcher's watch would start the Host again), then remove the agent before the slow stop: if
        // Picky ends during the stop, launchd still never starts a Host the user turned off.
        if wasBackground { host?.stop() }
        do {
            if service.status != .notRegistered { try service.unregister() }
        } catch {
            lastError = error.localizedDescription
        }
        refresh()
        if wasBackground, await host?.stopBackgroundHost() == false { stopFailed = true }
        hostRunsInBackground = false
        // The rest of this run starts the Host as the app's child; later runs choose it from the setting.
        if wasBackground { host?.continueAsAppChild() }
    }

    /// "Restart background": stops the background Host and has launchd start it again,
    /// so it picks up settings it reads only when it starts (such as the Pi folder).
    func restartHost() async {
        guard hostRunsInBackground, !isBusy else { return }
        isBusy = true
        defer { isBusy = false }
        lastError = nil
        stopFailed = false
        guard let host else { return }
        if await host.stopBackgroundHost() == false { stopFailed = true }
        // The launcher attaches again: no Host runs, so it wakes the LaunchAgent (or runs its own if launchd will not).
        host.start()
    }

    /// Stops the background Host before Picky quits or relaunches, so nothing keeps
    /// running. True when nothing is left running (also when this run's Host ends with
    /// the app anyway); false when the Host did not stop in time.
    func stopBackgroundHostForQuit() async -> Bool {
        guard hostRunsInBackground, !isBusy, let host else { return true }
        isBusy = true
        defer { isBusy = false }
        return await host.stopBackgroundHost()
    }

    /// Re-reads macOS's state, for example after the user returns from System Settings.
    func refresh() {
        guard isAvailable else { return }
        let current = service.status
        if current != agentStatus { agentStatus = current }
    }

    func openSystemLoginItems() {
        SMAppService.openSystemSettingsLoginItems()
    }

    private func save(enabled: Bool) {
        isEnabled = enabled
        saveEnabled(enabled)
    }
}

/// For unit tests and renders of views that only show the controller: no agent, no Host.
@MainActor
final class PickyInertBackgroundHost: PickyBackgroundHostAgentService {
    var status: PickyBackgroundHostAgentStatus { .notRegistered }
    func register() throws {}
    func unregister() throws {}
    func start() async throws {}
}

extension PickyBackgroundHostController {
    /// A development-build controller that never touches macOS or a Host.
    static func inert() -> PickyBackgroundHostController {
        PickyBackgroundHostController(
            service: PickyInertBackgroundHost(),
            isEnabled: false,
            saveEnabled: { _ in },
            availability: .developmentBuild,
            environment: [:],
            isRunningUnitTests: true
        )
    }
}
