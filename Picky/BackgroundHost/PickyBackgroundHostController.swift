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

/// The running Host, as far as turning background lifetime off and restarting it need.
@MainActor
protocol PickyBackgroundHostLink: AnyObject {
    var isHostRunning: Bool { get }
    /// Asks the Host to stop for good (exit 0, so launchd does not start it again) and
    /// waits up to `timeout` for it to be gone. Returns whether it is gone.
    func stopHost(timeout: TimeInterval) async -> Bool
}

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
    @Published private(set) var lastError: String?
    /// True once the launcher asked for this run's mode. Until a launcher can attach to a
    /// background Host, the switch stays hidden: turning it on would register a Host the app
    /// never uses.
    @Published private(set) var isWiredToLauncher = false

    let availability: PickyBackgroundHostAvailability
    var isAvailable: Bool { availability == .available }

    private let service: PickyBackgroundHostAgentService
    private let host: PickyBackgroundHostLink
    /// Writes `backgroundHost.enabled`. The app writes it through the Hub's settings view
    /// model, so the restart requirement sees the change at once.
    private let saveEnabled: (Bool) -> Void
    private let environment: [String: String]
    private let isRunningUnitTests: Bool
    static let stopTimeout: TimeInterval = 5

    init(
        service: PickyBackgroundHostAgentService? = nil,
        host: PickyBackgroundHostLink,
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

    /// The Host lifetime of this launch. Call once, before the launcher starts.
    func resolveLaunchMode() -> PickyHostLaunchMode {
        refresh()
        let mode = PickyHostLaunchModePolicy.mode(
            isRunningUnitTests: isRunningUnitTests,
            environment: environment,
            settingEnabled: isEnabled,
            availability: availability,
            agentStatus: agentStatus
        )
        hostRunsInBackground = mode.isBackground
        isWiredToLauncher = true
        return mode
    }

    /// The launcher gave up on the background Host (launchd did not start it in time, or waking
    /// it failed) and runs its own for this run: quitting now ends the Host with the app.
    func hostFellBackToAppChild() {
        hostRunsInBackground = false
    }

    /// At launch: a release whose setting is off removes a registration left from an
    /// earlier run, so launchd never starts a Host the user turned off.
    func applyLaunchPolicy() {
        guard isAvailable, !isRunningUnitTests else { return }
        // PICKY_BACKGROUND_HOST decides this run without changing what the user chose.
        guard PickyHostLaunchModePolicy.environmentOverride(environment) == nil else { return }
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
        if hostRunsInBackground, host.isHostRunning {
            _ = await host.stopHost(timeout: Self.stopTimeout)
        }
        hostRunsInBackground = false
        do {
            if service.status != .notRegistered { try service.unregister() }
        } catch {
            lastError = error.localizedDescription
        }
        refresh()
    }

    /// "Restart background": stops the background Host and has launchd start it again,
    /// so it picks up settings it reads only when it starts (such as the Pi folder).
    func restartHost() async {
        guard hostRunsInBackground, !isBusy else { return }
        isBusy = true
        defer { isBusy = false }
        lastError = nil
        if host.isHostRunning {
            _ = await host.stopHost(timeout: Self.stopTimeout)
        }
        switch await wakeHost() {
        case .starting: break
        case .unavailable(let status): lastError = Self.unavailableMessage(status)
        case .failed(let message): lastError = message
        }
    }

    /// Stops the background Host before Picky quits or relaunches, so nothing keeps
    /// running. True when nothing is left running (also when this run's Host ends with
    /// the app anyway); false when the Host did not stop in time.
    func stopBackgroundHostForQuit() async -> Bool {
        guard hostRunsInBackground, host.isHostRunning else { return true }
        isBusy = true
        defer { isBusy = false }
        return await host.stopHost(timeout: Self.stopTimeout)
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

    private static func unavailableMessage(_ status: PickyBackgroundHostAgentStatus) -> String {
        status == .requiresApproval
            ? L10n.t("settings.general.backgroundHost.requiresApproval")
            : L10n.t("settings.general.backgroundHost.notFound")
    }
}

/// For unit tests and renders of views that only show the controller: no agent, no Host.
@MainActor
final class PickyInertBackgroundHost: PickyBackgroundHostAgentService, PickyBackgroundHostLink {
    var status: PickyBackgroundHostAgentStatus { .notRegistered }
    func register() throws {}
    func unregister() throws {}
    func start() async throws {}
    var isHostRunning: Bool { false }
    func stopHost(timeout: TimeInterval) async -> Bool { true }
}

extension PickyBackgroundHostController {
    /// A development-build controller that never touches macOS or a Host.
    static func inert() -> PickyBackgroundHostController {
        let inert = PickyInertBackgroundHost()
        return PickyBackgroundHostController(
            service: inert,
            host: inert,
            isEnabled: false,
            saveEnabled: { _ in },
            availability: .developmentBuild,
            environment: [:],
            isRunningUnitTests: true
        )
    }
}

/// Reads the running Host from `agentd-connection.json` (its `pid`) and stops it with
/// SIGTERM, which the Host handles as its ordinary shutdown and ends with exit 0.
/// The Host's own `stopHost` command (docs/host-background-mode.md, section 7) replaces
/// the signal once the app's Host client speaks it.
@MainActor
final class PickyConnectionFileHostLink: PickyBackgroundHostLink {
    private let connectionFileURL: URL
    private let sleep: (TimeInterval) async -> Void

    init(
        appSupportRoot: URL,
        sleep: @escaping (TimeInterval) async -> Void = { try? await Task.sleep(nanoseconds: UInt64($0 * 1_000_000_000)) }
    ) {
        self.connectionFileURL = appSupportRoot.appendingPathComponent("agentd-connection.json")
        self.sleep = sleep
    }

    var isHostRunning: Bool {
        guard let pid = hostPid() else { return false }
        return Self.isNode(pid)
    }

    func stopHost(timeout: TimeInterval) async -> Bool {
        // A file a crashed Host left behind can name a pid macOS has given to another
        // process; only a Node process is signalled.
        guard let pid = hostPid(), Self.isNode(pid) else { return true }
        kill(pid, SIGTERM)
        let step: TimeInterval = 0.1
        var waited: TimeInterval = 0
        while waited < timeout {
            if kill(pid, 0) != 0 { return true }
            await sleep(step)
            waited += step
        }
        return kill(pid, 0) != 0
    }

    static func isNode(_ pid: pid_t) -> Bool {
        var buffer = [CChar](repeating: 0, count: Int(MAXPATHLEN) * 4)
        guard proc_pidpath(pid, &buffer, UInt32(buffer.count)) > 0 else { return false }
        return URL(fileURLWithPath: String(cString: buffer)).lastPathComponent == "node"
    }

    private func hostPid() -> pid_t? {
        guard let data = try? Data(contentsOf: connectionFileURL),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let pid = json["pid"] as? Int, pid > 1 else { return nil }
        return pid_t(pid)
    }
}
