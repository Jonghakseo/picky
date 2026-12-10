//
//  PickyRemoteAccessController.swift
//  Picky
//
//  Owns remote access as a whole: the gateway process, the hub socket, what
//  the settings page renders, and the actions it offers. Everything here is
//  inert until the user turns remote access on.
//

import AppKit
import Combine
import Foundation
import SystemConfiguration

/// The gateway process as the controller uses it, so tests can run the whole
/// lifecycle without spawning Node.
@MainActor
protocol PickyRemoteGatewayControlling: AnyObject {
    var state: PickyRemoteGatewayState { get }
    var onStateChange: ((PickyRemoteGatewayState) -> Void)? { get set }
    func start(port: Int, hubToken: String, appSupportRoot: URL)
    func stop()
    func stopAndWaitForExit()
}

extension PickyRemoteGatewayLauncher: PickyRemoteGatewayControlling {}

/// Remembers the last temporary address across launches, so a new one after a
/// restart can be called out even though the old phones are still listed.
struct PickyQuickTunnelAddressMemory {
    var load: () -> String?
    var save: (String) -> Void

    static let userDefaultsKey = "PickyRemoteQuickTunnelLastURL"

    static let userDefaults = PickyQuickTunnelAddressMemory(
        load: { PickyRuntimeEnvironment.userDefaults.string(forKey: userDefaultsKey) },
        save: { PickyRuntimeEnvironment.userDefaults.set($0, forKey: userDefaultsKey) }
    )
}

@MainActor
final class PickyRemoteAccessController: ObservableObject {
    /// What the "폰 연결" sheet shows. `ended` stays until the user dismisses
    /// it so a code that expired while the sheet was covered is still explained.
    enum PairingPhase: Equatable {
        case idle
        case waiting(PickyRemotePairingSession)
        case ended(reason: PickyRemotePairingEndReason, deviceName: String?)
    }

    /// `hub.overlay` is a full snapshot, so coalescing bursts costs nothing but
    /// saves the phone a redraw per dock mutation.
    private static let overlayThrottle: DispatchQueue.SchedulerTimeType.Stride = .milliseconds(300)

    @Published private(set) var settings: PickyRemoteAccessSettings
    @Published private(set) var gatewayState: PickyRemoteGatewayState = .stopped
    @Published private(set) var isHubConnected = false
    @Published private(set) var devices: [PickyRemoteDevice] = []
    @Published private(set) var pairing: PairingPhase = .idle
    @Published private(set) var tailscaleStatus: PickyTailscaleStatus?
    @Published private(set) var tailscaleSetup: PickyTailscaleSetupState
    /// There is a Tailscale app to open for signing in. A CLI-only install has none.
    @Published private(set) var canOpenTailscaleApp = false
    @Published private(set) var isTailscaleBusy = false
    @Published private(set) var tailscaleError: String?
    @Published private(set) var dictation: PickyRemoteDictationReadiness = .unavailable
    @Published private(set) var quickTunnelState: PickyQuickTunnelState = .stopped
    /// The temporary address differs from the one phones last paired through.
    /// Cleared by the next successful pairing or when the user dismisses it.
    @Published private(set) var quickTunnelAddressChanged = false
    /// "Open in browser" is waiting for the gateway's one-time link.
    @Published private(set) var isOpeningBrowser = false

    let macName: String

    private let gateway: any PickyRemoteGatewayControlling
    private let transport: any PickyRemoteHubTransport
    private let overlaySource: (any PickyRemoteOverlaySource)?
    private let hostEndpointSource: (any PickyRemoteHostEndpointSource)?
    private let requestHandler: PickyRemoteHubRequestHandler
    private let dictationReadiness: () -> PickyRemoteDictationReadiness
    /// Kept even while remote access is off, so turning it on later sends the
    /// latest name in the first handshake instead of a stale or default one.
    private var mainAgentDisplayName: String
    private let tailscale: PickyTailscaleService
    private let quickTunnel: any PickyQuickTunnelControlling
    private let quickTunnelAddressMemory: PickyQuickTunnelAddressMemory
    private let appSupportRoot: URL
    private let appVersion: String
    private let tokenFactory: () -> String
    private let openURL: (URL) -> Void
    private var openBrowserTimeout: Task<Void, Never>?

    private var hubToken: String?
    private var lastSentOverlay: PickyRemoteOverlaySnapshot?
    private var lastSentHostEndpoint: PickyRemoteHostEndpoint?
    private var cancellables: Set<AnyCancellable> = []
    private var keepAwakeToken: NSObjectProtocol?

    init(
        settings: PickyRemoteAccessSettings,
        gateway: any PickyRemoteGatewayControlling,
        transport: any PickyRemoteHubTransport,
        overlaySource: (any PickyRemoteOverlaySource)?,
        hostEndpointSource: (any PickyRemoteHostEndpointSource)?,
        requestHandler: PickyRemoteHubRequestHandler,
        dictationReadiness: @escaping () -> PickyRemoteDictationReadiness,
        mainAgentDisplayName: String = PickyMainAgentNamePolicy.defaultName,
        tailscale: PickyTailscaleService = PickyTailscaleService(),
        quickTunnel: (any PickyQuickTunnelControlling)? = nil,
        quickTunnelAddressMemory: PickyQuickTunnelAddressMemory = .userDefaults,
        appSupportRoot: URL = PickyAppSupport.defaultRoot(),
        appVersion: String = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "unknown",
        macName: String = PickyRemoteAccessController.localMacName(),
        tokenFactory: @escaping () -> String = PickyRemoteGatewayCommandResolver.randomHubToken,
        openURL: @escaping (URL) -> Void = { NSWorkspace.shared.open($0) }
    ) {
        self.settings = settings
        self.gateway = gateway
        self.transport = transport
        self.overlaySource = overlaySource
        self.hostEndpointSource = hostEndpointSource
        self.requestHandler = requestHandler
        self.dictationReadiness = dictationReadiness
        self.mainAgentDisplayName = PickyMainAgentNamePolicy.displayName(mainAgentDisplayName)
        self.tailscale = tailscale
        self.quickTunnel = quickTunnel ?? PickyCloudflareQuickTunnel(appSupportRoot: appSupportRoot)
        self.quickTunnelAddressMemory = quickTunnelAddressMemory
        self.appSupportRoot = appSupportRoot
        self.appVersion = appVersion
        self.macName = macName
        self.tokenFactory = tokenFactory
        self.openURL = openURL
        self.tailscaleSetup = PickyTailscaleSetupState.resolve(isInstalled: tailscale.isInstalled, status: nil)
        wire()
    }

    // MARK: - Derived state for the settings page

    /// The https origin the phone opens. `nil` while the entrance is not usable
    /// yet, which is what disables pairing.
    var publicURL: String? {
        // A signed-out node can still report its old MagicDNS name, which no
        // phone can open.
        settings.publicURL(
            tailscaleHostname: tailscaleSetup == .connected ? tailscaleStatus?.magicDNSName : nil,
            quickTunnelURL: quickTunnelState.url
        )
    }

    /// The entrance is still producing its address, so "no address" is a wait,
    /// not a setup problem.
    var isEntranceAddressPending: Bool {
        settings.usesQuickTunnel && (quickTunnelState == .starting || quickTunnelState == .stopped)
    }

    /// Only worth saying while some phone still holds the old address.
    var showsQuickTunnelAddressChange: Bool {
        settings.usesQuickTunnel && quickTunnelAddressChanged && !devices.isEmpty
    }

    /// Address to open on this Mac when the entrance is loopback only.
    var localURL: String { "http://127.0.0.1:\(settings.port)" }

    /// What the settings page shows and the QR encodes.
    var entranceURL: String? { settings.entrance == .localOnly ? localURL : publicURL }

    var onlineDeviceCount: Int { devices.filter(\.online).count }

    var isRunning: Bool {
        if case .running = gatewayState { return true }
        return false
    }

    // MARK: - Lifecycle

    /// Called once at app start and again on every settings save. Restarting is
    /// limited to the two inputs the gateway process cannot change while it
    /// runs; everything else is pushed over the live socket.
    ///
    /// `mainAgentDisplayName` is stored before anything can return early, so a
    /// rename made while remote access is off is not lost. `nil` means the
    /// caller has no new name to report.
    func apply(settings updated: PickyRemoteAccessSettings, mainAgentDisplayName updatedName: String? = nil) {
        if let updatedName { mainAgentDisplayName = PickyMainAgentNamePolicy.displayName(updatedName) }
        let previous = settings
        settings = updated
        defer { reconcileQuickTunnel() }
        if updated.entrance == .tailscale, previous.entrance != .tailscale {
            Task { await refreshTailscaleStatus() }
        }
        if updated.enabled != previous.enabled || updated.port != previous.port {
            guard updated.enabled else {
                stopGateway()
                return
            }
            // A new port means a new gateway. Dropping the socket first keeps
            // the hub from holding a connection to the process being replaced.
            if previous.enabled { stopGateway() }
            startGateway()
            return
        }
        guard updated.enabled else { return }
        updateKeepAwake()
        refreshDictation()
        sendConfig()
    }

    /// Settings offers this after a failure. The launcher's own backoff grows to
    /// 30 seconds and a command-resolution failure never retries at all, so the
    /// user needs a way to try again now.
    func restartGateway() {
        guard settings.enabled else { return }
        stopGateway()
        startGateway()
    }

    func stopForAppTermination() {
        releaseKeepAwake()
        transport.disconnect()
        quickTunnel.stopAndWaitForExit()
        gateway.stopAndWaitForExit()
    }

    /// "Check again" after installing `cloudflared`, or "try again" after a
    /// failure the backoff has not retried yet.
    func restartQuickTunnel() {
        guard settings.usesQuickTunnel else { return }
        quickTunnel.stop()
        quickTunnel.start(port: settings.port)
    }

    func dismissQuickTunnelAddressChange() {
        quickTunnelAddressChanged = false
    }

    /// The tunnel follows the settings, not the gateway: it can wait in front
    /// of a gateway that is still starting, and a gateway restart must not
    /// cost the phone its address.
    private func reconcileQuickTunnel() {
        if settings.usesQuickTunnel {
            quickTunnel.start(port: settings.port)
        } else if quickTunnel.state != .stopped {
            quickTunnel.stop()
        }
    }

    private func handleQuickTunnelState(_ state: PickyQuickTunnelState) {
        quickTunnelState = state
        if let url = state.url {
            let previous = quickTunnelAddressMemory.load()
            if let previous, previous != url { quickTunnelAddressChanged = true }
            quickTunnelAddressMemory.save(url)
        }
        sendConfig()
    }

    private func startGateway() {
        let token = tokenFactory()
        hubToken = token
        gateway.start(port: settings.port, hubToken: token, appSupportRoot: appSupportRoot)
        updateKeepAwake()
        Task { await refreshTailscaleStatus() }
    }

    private func stopGateway() {
        transport.disconnect()
        gateway.stop()
        hubToken = nil
        devices = []
        pairing = .idle
        lastSentOverlay = nil
        lastSentHostEndpoint = nil
        releaseKeepAwake()
    }

    private func wire() {
        gateway.onStateChange = { [weak self] state in
            guard let self else { return }
            gatewayState = state
            updateKeepAwake()
            if case .running(let port) = state, let token = hubToken {
                transport.connect(url: URL(string: "ws://127.0.0.1:\(port)/hub")!, token: token)
            }
        }
        transport.onConnectedChange = { [weak self] connected in
            guard let self else { return }
            isHubConnected = connected
            if connected { sendHandshake() }
        }
        transport.onMessage = { [weak self] message in
            self?.handle(message)
        }
        quickTunnel.onStateChange = { [weak self] state in
            self?.handleQuickTunnelState(state)
        }
        overlaySource?.remoteOverlayPublisher
            .throttle(for: Self.overlayThrottle, scheduler: DispatchQueue.main, latest: true)
            .sink { [weak self] snapshot in
                self?.sendOverlay(snapshot)
            }
            .store(in: &cancellables)
        hostEndpointSource?.remoteHostEndpointPublisher
            .receive(on: DispatchQueue.main)
            .sink { [weak self] endpoint in
                self?.sendHost(endpoint)
            }
            .store(in: &cancellables)
        if settings.enabled { startGateway() }
        reconcileQuickTunnel()
    }

    // MARK: - Hub messages out

    private func sendHandshake() {
        transport.send(.hello(
            protocolVersion: PickyRemoteHubProtocol.version,
            appVersion: appVersion,
            macName: macName
        ))
        lastSentHostEndpoint = nil
        lastSentOverlay = nil
        if let endpoint = hostEndpointSource?.currentRemoteHostEndpoint() { sendHost(endpoint) }
        if let overlay = overlaySource?.currentRemoteOverlay() { sendOverlay(overlay) }
        // Read rather than refresh: the config below carries the result, and
        // `refreshDictation` would send a second one.
        dictation = dictationReadiness()
        sendConfig()
    }

    private func sendOverlay(_ snapshot: PickyRemoteOverlaySnapshot) {
        guard isHubConnected, snapshot != lastSentOverlay else { return }
        lastSentOverlay = snapshot
        transport.send(.overlay(snapshot))
    }

    private func sendHost(_ endpoint: PickyRemoteHostEndpoint) {
        guard isHubConnected, endpoint != lastSentHostEndpoint else { return }
        lastSentHostEndpoint = endpoint
        transport.send(endpoint.hubMessage)
    }

    private func sendConfig() {
        guard isHubConnected else { return }
        transport.send(.config(
            publicUrl: publicURL,
            dictation: dictation.availability,
            mainAgentDisplayName: mainAgentDisplayName
        ))
    }

    /// Re-read because the speech service or its permission can change while
    /// remote access runs, and the phone hides its mic button from this flag.
    func refreshDictation() {
        let readiness = dictationReadiness()
        guard readiness != dictation else { return }
        dictation = readiness
        sendConfig()
    }

    // MARK: - Hub messages in

    private func handle(_ message: PickyGatewayToHubMessage) {
        switch message {
        case .hello(let protocolVersion, _, _):
            // A mismatch means the bundled gateway and the app shipped out of
            // step. Say so instead of failing one request at a time later.
            if protocolVersion != PickyRemoteHubProtocol.version {
                gatewayState = .failed(L10n.t("settings.remote.error.protocolMismatch"))
            }
        case .pairing(let code, let expiresAt, let url):
            pairing = .waiting(PickyRemotePairingSession(code: code, expiresAt: expiresAt, url: url))
        case .pairingEnded(let reason, let deviceName):
            pairing = .ended(reason: reason, deviceName: deviceName)
            if reason == .paired { quickTunnelAddressChanged = false }
        case .devices(let devices):
            self.devices = devices
        case .localOpen(let url):
            // Only a link this Mac asked for, and only to its own loopback
            // address: a stray message must never make the Mac open a browser.
            guard isOpeningBrowser else { return }
            finishOpeningBrowser()
            guard let link = URL(string: url), Self.isLoopbackLink(link) else { return }
            openURL(link)
        case .request(let requestId, _, let request):
            Task { [weak self] in
                guard let self else { return }
                let response = await requestHandler.handle(requestId: requestId, request: request)
                transport.send(.response(response))
            }
        case .messengerStatus, .messengerApproval:
            // The gateway sends each channel's status ("off" until configured) on every hub connect; this app shows no messenger yet.
            break
        }
    }

    // MARK: - Actions the settings page calls

    func startPairing() {
        pairing = .idle
        transport.send(.pairingStart)
    }

    /// Opens Picky in this Mac's default browser, already signed in. The
    /// gateway answers with a one-time loopback link; a browser that is already
    /// paired keeps its device, a new one is listed as this Mac's browser.
    func openInBrowser() {
        guard isRunning, isHubConnected, !isOpeningBrowser else { return }
        isOpeningBrowser = true
        transport.send(.localOpenStart)
        openBrowserTimeout?.cancel()
        openBrowserTimeout = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 5_000_000_000)
            guard !Task.isCancelled else { return }
            self?.finishOpeningBrowser()
        }
    }

    private func finishOpeningBrowser() {
        isOpeningBrowser = false
        openBrowserTimeout?.cancel()
        openBrowserTimeout = nil
    }

    /// The Mac's name as System Settings shows it, read without touching the network.
    /// `ProcessInfo.hostName` resolves the name through DNS and Bonjour, and this controller is
    /// built at launch, so it made macOS ask for Local Network access before any Picky window.
    nonisolated static func localMacName() -> String {
        if let name = SCDynamicStoreCopyComputerName(nil, nil) as String?, !name.isEmpty { return name }
        return "Mac"
    }

    static func isLoopbackLink(_ url: URL) -> Bool {
        url.scheme == "http" && url.host == "127.0.0.1"
    }

    func cancelPairing() {
        transport.send(.pairingCancel)
        pairing = .idle
    }

    func dismissPairingResult() {
        if case .ended = pairing { pairing = .idle }
    }

    func revokeDevice(id: String) {
        transport.send(.devicesRevoke(deviceId: id))
    }

    func renameDevice(id: String, name: String) {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        transport.send(.devicesRename(deviceId: id, name: trimmed))
    }

    // MARK: - Tailscale

    /// Looks for the CLI again before asking it anything, so a Tailscale
    /// installed after launch shows up here without restarting Picky.
    func refreshTailscaleStatus() async {
        guard tailscale.isInstalled else {
            tailscaleStatus = nil
            tailscaleError = nil
            tailscaleSetup = .notInstalled
            return
        }
        do {
            tailscaleStatus = try await tailscale.status()
            tailscaleError = nil
        } catch {
            tailscaleStatus = nil
            tailscaleError = error.localizedDescription
        }
        tailscaleSetup = PickyTailscaleSetupState.resolve(isInstalled: true, status: tailscaleStatus)
        canOpenTailscaleApp = tailscale.appURL != nil
        sendConfig()
    }

    /// The settings page calls this when it appears and whenever Picky becomes
    /// active again, which is when someone comes back from installing or
    /// signing in. A running tunnel is left alone: restarting it would change
    /// the phone's address.
    func recheckEntranceTools() {
        switch settings.entrance {
        case .tailscale:
            Task { await refreshTailscaleStatus() }
        case .cloudflare:
            if quickTunnelState == .notInstalled { restartQuickTunnel() }
        case .localOnly:
            break
        }
    }

    /// Picky never installs Tailscale itself: the app asks for a system
    /// extension and a sign-in that only the user can approve.
    func openTailscaleDownload() {
        openURL(PickyTailscaleCLI.downloadURL)
    }

    func openTailscaleApp() {
        guard let url = tailscale.appURL else { return }
        openURL(url)
    }

    /// Runs `tailscale serve` only from a button press, never implicitly.
    func setTailscaleServe(enabled: Bool) async {
        guard !isTailscaleBusy else { return }
        isTailscaleBusy = true
        defer { isTailscaleBusy = false }
        do {
            if enabled {
                try await tailscale.startServe(port: settings.port)
            } else {
                try await tailscale.stopServe()
            }
            tailscaleError = nil
        } catch {
            tailscaleError = error.localizedDescription
        }
        await refreshTailscaleStatus()
    }

    // MARK: - Keep awake

    /// Idle sleep only. Closing the lid still sleeps the Mac, and the settings
    /// copy says so.
    private func updateKeepAwake() {
        guard settings.enabled, settings.keepAwake, gatewayState.isActive else {
            releaseKeepAwake()
            return
        }
        guard keepAwakeToken == nil else { return }
        keepAwakeToken = ProcessInfo.processInfo.beginActivity(
            options: .idleSystemSleepDisabled,
            reason: "Picky remote access"
        )
    }

    private func releaseKeepAwake() {
        guard let keepAwakeToken else { return }
        ProcessInfo.processInfo.endActivity(keepAwakeToken)
        self.keepAwakeToken = nil
    }
}
