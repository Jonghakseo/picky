//
//  PickyHostRemoteAccess.swift
//  Picky
//
//  Remote access when the Host runs in the background lifetime
//  (docs/host-background-mode.md, U6). The Host then runs the gateway and the
//  temporary Cloudflare tunnel itself, following `remoteAccess` in
//  settings.json, so a phone keeps working after Picky quits. The app does not
//  start either process: it reads what the Host runs from
//  `Remote/host-remote-access.json`, connects its hub with the token in
//  `Remote/hub-token`, touches `Remote/restart-request` for "try again", and
//  `Remote/quick-tunnel-restart-request` for a new temporary address.
//  The wire shape is `agentd/src/remote/host-remote-access.ts`.
//

import Combine
import Foundation

/// `HostRemoteAccessState` in `agentd/src/remote/host-remote-access.ts`.
struct PickyHostRemoteAccessState: Decodable, Equatable {
    struct Gateway: Decodable, Equatable {
        var state: String
        var port: Int?
        var reason: String?
        var exitStatus: Int?
    }

    struct QuickTunnel: Decodable, Equatable {
        var state: String
        var url: String?
        var message: String?
        var exitStatus: Int?
    }

    var version: Int
    var hostPid: Int32
    var gateway: Gateway
    var quickTunnel: QuickTunnel
    var publicUrl: String?

    var gatewayState: PickyRemoteGatewayState {
        switch gateway.state {
        case "starting": return .starting
        case "running": return gateway.port.map { .running(port: $0) } ?? .starting
        case "failed":
            switch gateway.reason {
            case "portInUse": return .failed(L10n.t("settings.remote.error.portInUse", String(gateway.port ?? 0)))
            case "notBuilt": return .failed(L10n.t("settings.remote.error.notBuilt"))
            // The Host could not start Node at all: no exit status to tell.
            case "spawnFailed": return .failed(L10n.t("settings.remote.error.missingExecutable", "node"))
            default: return .failed(L10n.t("settings.remote.error.exited", String(gateway.exitStatus ?? 1)))
            }
        default: return .stopped
        }
    }

    var quickTunnelState: PickyQuickTunnelState {
        switch quickTunnel.state {
        case "starting": return .starting
        case "running": return quickTunnel.url.map { .running(url: $0) } ?? .starting
        case "notInstalled": return .notInstalled
        case "failed":
            return .failed(quickTunnel.message ?? L10n.t("settings.remote.cloudflare.quick.error.exited", String(quickTunnel.exitStatus ?? 1)))
        default: return .stopped
        }
    }
}

/// The files the Host shares with the app.
struct PickyHostRemoteAccessFiles {
    let remoteDirectory: URL
    var isProcessAlive: (Int32) -> Bool = { pid in kill(pid, 0) == 0 || errno == EPERM }

    init(appSupportRoot: URL) {
        remoteDirectory = appSupportRoot.appendingPathComponent("Remote", isDirectory: true)
    }

    var stateURL: URL { remoteDirectory.appendingPathComponent("host-remote-access.json") }
    var hubTokenURL: URL { remoteDirectory.appendingPathComponent("hub-token") }
    var restartRequestURL: URL { remoteDirectory.appendingPathComponent("restart-request") }
    var quickTunnelRestartRequestURL: URL { remoteDirectory.appendingPathComponent("quick-tunnel-restart-request") }

    /// Nil while no Host runs remote access: no file, an unreadable one, or one whose Host is gone.
    func readState() -> PickyHostRemoteAccessState? {
        guard let data = try? Data(contentsOf: stateURL),
              let state = try? JSONDecoder().decode(PickyHostRemoteAccessState.self, from: data),
              state.version == 1,
              isProcessAlive(state.hostPid)
        else { return nil }
        return state
    }

    func readHubToken() -> String? {
        guard let text = try? String(contentsOf: hubTokenURL, encoding: .utf8) else { return nil }
        let token = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return token.isEmpty ? nil : token
    }

    /// The app's "try again": the Host starts a failed gateway or tunnel now.
    func requestRestart() {
        touch(restartRequestURL)
    }

    /// The Host starts `cloudflared` again even while it runs, for a new temporary address. A Host from before this
    /// file ignores it; `requestRestart` still starts a failed tunnel there.
    func requestNewQuickTunnel() {
        touch(quickTunnelRestartRequestURL)
        requestRestart()
    }

    private func touch(_ url: URL) {
        try? FileManager.default.createDirectory(at: remoteDirectory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        try? "\(Date().timeIntervalSince1970)\n".write(to: url, atomically: true, encoding: .utf8)
    }
}

/// Reads the Host's state file once a second while someone is interested,
/// and tells both mirrors what changed.
@MainActor
final class PickyHostRemoteAccessMonitor {
    private static let pollInterval: Duration = .seconds(1)

    let files: PickyHostRemoteAccessFiles
    @Published private(set) var state: PickyHostRemoteAccessState?
    /// No state file for `silenceLimit` while someone watches: the Host reads the settings every 2 s, and a Host
    /// from before U6 (one being replaced after an update) never writes one. Then the page says so instead of
    /// "starting" forever.
    @Published private(set) var hostSilent = false
    private let silenceLimit: Duration
    private let clock = ContinuousClock()
    private var silentSince: ContinuousClock.Instant?
    private var pollTask: Task<Void, Never>?
    private var interest = 0

    init(files: PickyHostRemoteAccessFiles, silenceLimit: Duration = .seconds(20)) {
        self.files = files
        self.silenceLimit = silenceLimit
    }

    func retain() {
        interest += 1
        refresh()
        guard pollTask == nil else { return }
        pollTask = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: min(Self.pollInterval, self?.silenceLimit ?? Self.pollInterval))
                guard !Task.isCancelled else { return }
                self?.refresh()
            }
        }
    }

    func release() {
        interest = max(0, interest - 1)
        guard interest == 0 else { return }
        pollTask?.cancel()
        pollTask = nil
        silentSince = nil
        hostSilent = false
    }

    func refresh() {
        let next = files.readState()
        if next != state { state = next }
        if next != nil {
            silentSince = nil
            if hostSilent { hostSilent = false }
        } else {
            let since = silentSince ?? clock.now
            silentSince = since
            let silent = clock.now - since >= silenceLimit
            if silent != hostSilent { hostSilent = silent }
        }
    }
}

/// The gateway as the Host runs it. `start` and `stop` follow interest only:
/// the Host starts and stops the process from the settings file, which the
/// app has already saved by the time it calls them.
@MainActor
final class PickyHostRemoteGateway: PickyRemoteGatewayControlling {
    private(set) var state: PickyRemoteGatewayState = .stopped {
        didSet { if state != oldValue { onStateChange?(state) } }
    }
    var onStateChange: ((PickyRemoteGatewayState) -> Void)?
    private let monitor: PickyHostRemoteAccessMonitor
    private var subscription: AnyCancellable?
    /// The port the app asked for: a state the Host wrote for another port (before it read the new settings) is not this one.
    private var requestedPort: Int?

    init(monitor: PickyHostRemoteAccessMonitor) {
        self.monitor = monitor
    }

    /// The Host's own token: the app's hub must present it to the Host's gateway.
    var hubToken: String? { monitor.files.readHubToken() }

    func start(port: Int, hubToken: String, appSupportRoot: URL, webEnabled: Bool) {
        requestedPort = port
        guard subscription == nil else { return }
        // A start after a stop is the controller's "try again" (or the switch turned on): a failed gateway is asked to
        // start now through the request file. Read from the Host's file: this mirror was just stopped.
        if case .failed = monitor.files.readState()?.gatewayState { monitor.files.requestRestart() }
        monitor.retain()
        subscription = monitor.$state.combineLatest(monitor.$hostSilent).sink { [weak self] hostState, silent in
            self?.follow(hostState, silent: silent)
        }
    }

    private func follow(_ hostState: PickyHostRemoteAccessState?, silent: Bool) {
        guard let hostState else {
            state = silent ? .failed(L10n.t("settings.remote.error.hostNotServing")) : .starting
            return
        }
        // Starting until the Host has caught up with a port change: its file may still name the old gateway.
        if let port = hostState.gateway.port, let requestedPort, port != requestedPort {
            state = .starting
            return
        }
        state = hostState.gatewayState
    }

    func stop() {
        guard subscription != nil else { return }
        subscription = nil
        requestedPort = nil
        monitor.release()
        state = .stopped
    }

    /// The app quits; the Host keeps the gateway running.
    func stopAndWaitForExit() { stop() }
}

/// The temporary Cloudflare address as the Host runs it.
@MainActor
final class PickyHostQuickTunnel: PickyQuickTunnelControlling {
    /// How long the address a restart replaces is shown as "starting" while the Host has not written the new run yet
    /// (it reads the request file every 2 s). A Host from before the request file never replaces it; then the old address comes back.
    static let replacedAddressHold: TimeInterval = 20

    private(set) var state: PickyQuickTunnelState = .stopped {
        didSet { if state != oldValue { onStateChange?(state) } }
    }
    var onStateChange: ((PickyQuickTunnelState) -> Void)?
    private let monitor: PickyHostRemoteAccessMonitor
    private let now: () -> Date
    private var subscription: AnyCancellable?
    private var replaced: (url: String, until: Date)?
    private var lastHostState: PickyQuickTunnelState = .starting
    private var holdTask: Task<Void, Never>?

    init(monitor: PickyHostRemoteAccessMonitor, now: @escaping () -> Date = Date.init) {
        self.monitor = monitor
        self.now = now
    }

    /// Idempotent while it runs, as the protocol asks: the controller calls it on every settings save.
    func start(port: Int) {
        guard subscription == nil else { return }
        // Only a start after a stop ("check again", "try again") asks the Host to look again.
        switch monitor.files.readState()?.quickTunnelState {
        case .notInstalled?, .failed?: monitor.files.requestRestart()
        default: break
        }
        monitor.retain()
        subscription = monitor.$state.combineLatest(monitor.$hostSilent).sink { [weak self] hostState, silent in
            self?.follow(hostState?.quickTunnelState ?? (silent ? .failed(L10n.t("settings.remote.error.hostNotServing")) : .starting))
        }
    }

    /// The Host keeps following the settings; it only needs to hear that a new run is wanted.
    func restart(port: Int) {
        if let url = state.url {
            replaced = (url, now().addingTimeInterval(Self.replacedAddressHold))
            holdTask?.cancel()
            holdTask = Task { @MainActor [weak self] in
                try? await Task.sleep(for: .seconds(Self.replacedAddressHold))
                guard !Task.isCancelled, let self else { return }
                self.follow(self.lastHostState)
            }
        }
        monitor.files.requestNewQuickTunnel()
        start(port: port)
        follow(lastHostState)
    }

    private func follow(_ hostState: PickyQuickTunnelState) {
        lastHostState = hostState
        if let replaced, hostState.url == replaced.url, now() < replaced.until {
            state = .starting
            return
        }
        replaced = nil
        state = hostState
    }

    func stop() {
        guard subscription != nil else { return }
        subscription = nil
        replaced = nil
        holdTask?.cancel()
        holdTask = nil
        monitor.release()
        state = .stopped
    }

    func stopAndWaitForExit() { stop() }
}

// MARK: - Who runs them

/// The gateway on whichever side runs it at each start: the Host while this launch runs a background Host
/// (`PickyHostLifetimeMode.background`), the app's own launcher otherwise. The app and the Host never both
/// run one: an app-child launch has an app-lifetime Host, which runs no gateway (agentd `host/main.ts`).
@MainActor
final class PickyRemoteGatewaySwitch: PickyRemoteGatewayControlling {
    private let app: any PickyRemoteGatewayControlling
    private let host: any PickyRemoteGatewayControlling
    private let hostRunsGateway: () -> Bool
    private var active: any PickyRemoteGatewayControlling
    var onStateChange: ((PickyRemoteGatewayState) -> Void)?

    init(app: any PickyRemoteGatewayControlling, host: any PickyRemoteGatewayControlling, hostRunsGateway: @escaping () -> Bool) {
        self.app = app
        self.host = host
        self.hostRunsGateway = hostRunsGateway
        self.active = hostRunsGateway() ? host : app
        for side in [app, host] {
            side.onStateChange = { [weak self, weak side] state in
                guard let self, let side, side === self.active else { return }
                self.onStateChange?(state)
            }
        }
    }

    var state: PickyRemoteGatewayState { active.state }
    var hubToken: String? { active.hubToken }

    func start(port: Int, hubToken: String, appSupportRoot: URL, webEnabled: Bool) {
        let next = hostRunsGateway() ? host : app
        if next !== active {
            active.stop()
            active = next
            onStateChange?(active.state)
        }
        active.start(port: port, hubToken: hubToken, appSupportRoot: appSupportRoot, webEnabled: webEnabled)
    }

    func stop() { active.stop() }
    func stopAndWaitForExit() { active.stopAndWaitForExit() }
}

/// The temporary Cloudflare address on whichever side runs the gateway (`PickyRemoteGatewaySwitch`).
@MainActor
final class PickyQuickTunnelSwitch: PickyQuickTunnelControlling {
    private let app: any PickyQuickTunnelControlling
    private let host: any PickyQuickTunnelControlling
    private let hostRunsGateway: () -> Bool
    private var active: any PickyQuickTunnelControlling
    var onStateChange: ((PickyQuickTunnelState) -> Void)?

    init(app: any PickyQuickTunnelControlling, host: any PickyQuickTunnelControlling, hostRunsGateway: @escaping () -> Bool) {
        self.app = app
        self.host = host
        self.hostRunsGateway = hostRunsGateway
        self.active = hostRunsGateway() ? host : app
        for side in [app, host] {
            side.onStateChange = { [weak self, weak side] state in
                guard let self, let side, side === self.active else { return }
                self.onStateChange?(state)
            }
        }
    }

    var state: PickyQuickTunnelState { active.state }

    func start(port: Int) {
        let next = hostRunsGateway() ? host : app
        if next !== active {
            active.stop()
            active = next
            onStateChange?(active.state)
        }
        active.start(port: port)
    }

    func restart(port: Int) {
        let next = hostRunsGateway() ? host : app
        if next !== active {
            start(port: port)
            return
        }
        active.restart(port: port)
    }

    func stop() { active.stop() }
    func stopAndWaitForExit() { active.stopAndWaitForExit() }
}

/// The gateway and the tunnel as the app composes them: each on the app's side or the background Host's.
@MainActor
struct PickyRemoteAccessProcesses {
    let gateway: PickyRemoteGatewaySwitch
    let quickTunnel: PickyQuickTunnelSwitch

    init(appSupportRoot: URL, hostRunsGateway: @escaping () -> Bool) {
        let monitor = PickyHostRemoteAccessMonitor(files: PickyHostRemoteAccessFiles(appSupportRoot: appSupportRoot))
        gateway = PickyRemoteGatewaySwitch(
            app: PickyRemoteGatewayLauncher(appSupportRoot: appSupportRoot),
            host: PickyHostRemoteGateway(monitor: monitor),
            hostRunsGateway: hostRunsGateway
        )
        quickTunnel = PickyQuickTunnelSwitch(
            app: PickyCloudflareQuickTunnel(appSupportRoot: appSupportRoot),
            host: PickyHostQuickTunnel(monitor: monitor),
            hostRunsGateway: hostRunsGateway
        )
    }
}
