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
    /// The token the hub presents on `/hub`. Nil means the one passed to `start`; a gateway
    /// the Host runs has its own (`PickyHostRemoteGateway`).
    var hubToken: String? { get }
    /// `webEnabled` false starts the gateway for the messenger channels alone: no web routes.
    func start(port: Int, hubToken: String, appSupportRoot: URL, webEnabled: Bool)
    func stop()
    func stopAndWaitForExit()
}

extension PickyRemoteGatewayControlling {
    var hubToken: String? { nil }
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

/// When a settings change needs a new gateway process: it starts or stops, or one
/// of the inputs fixed at launch changed (the port, and the web switch, which is
/// part of the environment).
enum PickyRemoteGatewayPlan {
    static func needsRestart(previous: PickyRemoteAccessSettings, updated: PickyRemoteAccessSettings) -> Bool {
        if previous.needsGateway != updated.needsGateway { return true }
        guard updated.needsGateway else { return false }
        return previous.port != updated.port || previous.enabled != updated.enabled
    }
}

/// What BotFather hands out: `<digits>:<url-safe characters>`. Mirrors
/// `TELEGRAM_TOKEN_PATTERN` in agentd's Telegram client.
enum PickyTelegramBotToken {
    static func isPlausible(_ token: String) -> Bool {
        let parts = token.split(separator: ":", maxSplits: 1, omittingEmptySubsequences: false)
        guard parts.count == 2 else { return false }
        let id = parts[0]
        let secret = parts[1]
        return (3...20).contains(id.count) && id.allSatisfy { $0.isASCII && $0.isNumber }
            && (20...100).contains(secret.count)
            && secret.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "_" || $0 == "-") }
    }
}

/// What the Hub sends for the connection code the bot showed. People paste the bot's
/// whole message, so a `XXXX-XXXX` code inside it is picked out; the gateway reads at
/// most 40 characters and drops anything longer without an answer.
enum PickyTelegramConnectionCode {
    static let maxLength = 40

    enum Input: Equatable {
        case send(String)
        case empty
        /// Too long to be a code and no code inside it.
        case unreadable
    }

    static func read(_ raw: String) -> Input {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return .empty }
        if let code = embeddedCode(in: trimmed) { return .send(code) }
        return trimmed.utf16.count > maxLength ? .unreadable : .send(trimmed)
    }

    /// The first run of four letters or digits, a dash, and four more that is not part of a longer word.
    private static func embeddedCode(in text: String) -> String? {
        let pattern = #"(?<![A-Za-z0-9])[A-Za-z0-9]{4}-[A-Za-z0-9]{4}(?![A-Za-z0-9])"#
        guard let range = text.range(of: pattern, options: .regularExpression) else { return nil }
        return String(text[range]).uppercased()
    }
}

@MainActor
final class PickyRemoteAccessController: ObservableObject {
    /// What the "폰 연결" sheet shows. `ended` stays until the user dismisses
    /// it so a code that expired while the sheet was covered is still explained.
    enum PairingPhase: Equatable {
        case idle
        case waiting(PickyRemotePairingSession)
        /// A right code: the device waits for Connect, in the place the code was.
        case approval(PickyRemotePairingApprovalRequest)
        /// Connect was pressed; the phone is collecting its device.
        case connecting(deviceName: String)
        case ended(reason: PickyRemotePairingEndReason, deviceName: String?)

        var isAwaitingDevice: Bool {
            switch self {
            case .approval, .connecting: true
            default: false
            }
        }
    }

    /// `hub.overlay` is a full snapshot, so coalescing bursts costs nothing but
    /// saves the phone a redraw per dock mutation.
    private static let overlayThrottle: DispatchQueue.SchedulerTimeType.Stride = .milliseconds(300)

    @Published private(set) var settings: PickyRemoteAccessSettings
    @Published private(set) var gatewayState: PickyRemoteGatewayState = .stopped
    @Published private(set) var isHubConnected = false
    @Published private(set) var devices: [PickyRemoteDevice] = []
    @Published private(set) var pairing: PairingPhase = .idle
    /// Why the code on screen replaced a device's request (declined, not answered, or the phone gave up), so the sheet
    /// can say so above the new code. Cleared by the user's next start, a cancel, or a pairing.
    @Published private(set) var pairingNotice: PickyRemotePairingEndReason?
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
    /// Whether the temporary address really reaches the gateway (`PickyEntranceReachability`), for the address it names.
    @Published private(set) var quickTunnelReachability: PickyEntranceReachability = .unchecked
    /// "Open in browser" is waiting for the gateway's one-time link.
    @Published private(set) var isOpeningBrowser = false
    /// The Telegram channel as the gateway last reported it; nil while no gateway is connected.
    @Published private(set) var telegramStatus: PickyRemoteMessengerStatus?
    /// A bot token is saved in the Keychain. The value itself never leaves the secret store and the hub message.
    @Published private(set) var hasTelegramToken: Bool
    /// The answer to the last connection code typed into the Hub, until the next try.
    @Published private(set) var telegramApproval: PickyRemoteMessengerApprovalResult?
    @Published private(set) var isApprovingTelegram = false
    /// The one-time owner link the gateway made, until it expires, an owner appears, or the channel changes.
    @Published private(set) var telegramOwnerLink: PickyRemoteMessengerOwnerLink?
    /// Why the last owner link request got no link.
    @Published private(set) var telegramOwnerLinkUnavailable: PickyRemoteMessengerOwnerLinkUnavailable?
    @Published private(set) var isRequestingTelegramOwnerLink = false
    /// Set while `picky telegram-connect` waits for the user to turn Telegram on, or to replace its bot,
    /// in the Hub; the Telegram row shows the matching confirmation for it.
    @Published private(set) var telegramEnableRequest: PickyTelegramConfirmationRequest?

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
    /// Nil: never checks (tests that do not drive it). The app passes `.live`.
    private let reachabilityCheck: PickyEntranceReachabilityCheck?
    /// The address the reachability result (or the check under way) is for.
    private var reachabilityAddress: String?
    private var reachabilityTask: Task<Void, Never>?
    @Published private(set) var isRecheckingAddress = false
    /// The last `releaseTailscaleServe`, for tests to wait on.
    private(set) var tailscaleServeRelease: Task<Void, Never>?
    private let appSupportRoot: URL
    private let appVersion: String
    private let tokenFactory: () -> String
    private let openURL: (URL) -> Void
    /// The app that opens a URL, if any; the CLI's owner link opens only in an app that handles `tg://`.
    private let applicationForURL: (URL) -> URL?
    private let secretStore: PickySecretStoring
    private let messengerApprovalTimeout: TimeInterval
    private let pairingAttention: any PickyRemotePairingAttending
    /// The Host runs the gateway and the tunnel (background lifetime, docs/host-background-mode.md U6): the
    /// Host also keeps the Mac awake for them, so the app holds no activity of its own. Read at every start,
    /// because a launch that cannot keep a background Host falls back to its own child Host.
    private let hostRunsGateway: () -> Bool
    /// Who ran the gateway at its last start, so a change of Host lifetime restarts it on the right side.
    private var gatewayRunByHost: Bool? {
        didSet { isRunByBackgroundHost = gatewayRunByHost == true }
    }
    /// The background Host runs remote access: it stays open after Picky quits (the Hub says so).
    @Published private(set) var isRunByBackgroundHost = false
    /// The phone and web channel's emergency lock, as the gateway last said (nil while no gateway is connected). Its own
    /// object so the Hub sidebar can mark the remote access row without observing this controller.
    let lockState = PickyRemoteLockState()
    private var openBrowserTimeout: Task<Void, Never>?
    private var approvalTimeout: Task<Void, Never>?
    private var ownerLinkTimeout: Task<Void, Never>?
    private var ownerLinkExpiry: Task<Void, Never>?
    private var telegramEnableContinuation: CheckedContinuation<PickyTelegramEnableAnswer, Never>?
    private var telegramEnableTimeout: Task<Void, Never>?
    /// The bot token `picky telegram-connect` brought, saved only once the user confirms. A secret: never logged.
    private var telegramPendingToken: String?
    /// The Hub's Telegram switch, written the way the switch itself writes it (`PickyApp` wires
    /// the Hub's settings model), so the Hub never shows a stale value. Nil: the CLI cannot turn it on or off.
    let setTelegramEnabled: ((Bool) -> Void)?
    /// Brings Hub > Remote access forward, where the turn-on confirmation shows.
    let showRemoteAccessPage: () -> Void
    /// The Mac's clipboard as text, for `picky telegram-connect --from-clipboard`.
    let readClipboard: () -> String?
    let messengerControlTimeouts: PickyRemoteMessengerControlTimeouts

    private var hubToken: String?
    /// This connection already heard the lock state once, so a later lock is a change, not the state found on connecting.
    private var hasHeardLockState = false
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
        reachabilityCheck: PickyEntranceReachabilityCheck? = nil,
        appSupportRoot: URL = PickyAppSupport.defaultRoot(),
        appVersion: String = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "unknown",
        macName: String = PickyRemoteAccessController.localMacName(),
        tokenFactory: @escaping () -> String = PickyRemoteGatewayCommandResolver.randomHubToken,
        openURL: @escaping (URL) -> Void = { NSWorkspace.shared.open($0) },
        applicationForURL: @escaping (URL) -> URL? = { NSWorkspace.shared.urlForApplication(toOpen: $0) },
        secretStore: PickySecretStoring = PickySecretStore.shared,
        setTelegramEnabled: ((Bool) -> Void)? = nil,
        showRemoteAccessPage: @escaping () -> Void = {},
        readClipboard: @escaping () -> String? = { NSPasteboard.general.string(forType: .string) },
        messengerControlTimeouts: PickyRemoteMessengerControlTimeouts = .standard,
        messengerApprovalTimeout: TimeInterval = 5,
        hostRunsGateway: @escaping () -> Bool = { false },
        pairingAttention: (any PickyRemotePairingAttending)? = nil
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
        self.reachabilityCheck = reachabilityCheck
        self.appSupportRoot = appSupportRoot
        self.appVersion = appVersion
        self.macName = macName
        self.tokenFactory = tokenFactory
        self.openURL = openURL
        self.applicationForURL = applicationForURL
        self.secretStore = secretStore
        self.setTelegramEnabled = setTelegramEnabled
        self.showRemoteAccessPage = showRemoteAccessPage
        self.readClipboard = readClipboard
        self.messengerControlTimeouts = messengerControlTimeouts
        self.messengerApprovalTimeout = messengerApprovalTimeout
        self.hasTelegramToken = secretStore.secret(for: .telegramBotToken) != nil
        self.hostRunsGateway = hostRunsGateway
        self.pairingAttention = pairingAttention ?? PickyRemotePairingAttention()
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

    /// The temporary address came up, but Cloudflare answers it with something other than Picky.
    var isQuickTunnelUnreachable: Bool {
        settings.usesQuickTunnel && quickTunnelState.url != nil && quickTunnelReachability.isUnreachable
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

    /// The gateway's data folder, where its audit log is (`Remote/audit.jsonl`): the activity list reads it whether or not
    /// the gateway runs.
    var remoteDataDirectory: URL { appSupportRoot.appendingPathComponent("Remote", isDirectory: true) }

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
        if previous.entrance == .tailscale, updated.entrance != .tailscale || (previous.enabled && !updated.enabled) {
            releaseTailscaleServe(port: previous.port)
        }
        // The switch turned on by any way (the row's own switch included) answers a pending `picky telegram-connect`
        // that only asked to turn it on. A request that brings another bot stays: the switch says nothing about the bot.
        // Its token (there was none saved, or it was the same one) is what that request came to save.
        if updated.telegram.enabled, telegramEnableRequest?.kind == .turnOn {
            if let token = telegramPendingToken, !saveTelegramToken(token) {
                finishTelegramEnableRequest(.saveFailed)
            } else {
                finishTelegramEnableRequest(.confirmed)
            }
        }
        if !updated.telegram.enabled { clearTelegramOwnerLink() }
        if previous.telegram.enabled, !updated.telegram.enabled {
            // An answer to a code typed while the channel was on means nothing once it is off.
            telegramApproval = nil
            finishApproving()
        }
        if updated.entrance == .tailscale, previous.entrance != .tailscale {
            Task { await refreshTailscaleStatus() }
        }
        if PickyRemoteGatewayPlan.needsRestart(previous: previous, updated: updated) {
            guard updated.needsGateway else {
                stopGateway()
                return
            }
            // A new port or a web switch means a new gateway process (the web
            // switch is part of its environment). Dropping the socket first keeps
            // the hub from holding a connection to the process being replaced.
            if previous.needsGateway { stopGateway() }
            startGateway()
            return
        }
        guard updated.needsGateway else { return }
        updateKeepAwake()
        refreshDictation()
        sendConfig()
        if updated.telegram != previous.telegram { sendMessengerConfig() }
    }

    /// Settings offers this after a failure. The launcher's own backoff grows to
    /// 30 seconds and a command-resolution failure never retries at all, so the
    /// user needs a way to try again now.
    func restartGateway() {
        guard settings.needsGateway else { return }
        stopGateway()
        startGateway()
    }

    func stopForAppTermination() {
        releaseKeepAwake()
        transport.disconnect()
        quickTunnel.stopAndWaitForExit()
        gateway.stopAndWaitForExit()
    }

    /// "Check again" after installing `cloudflared`, "try again" after a
    /// failure the backoff has not retried yet, or after the address turned out
    /// not to reach Picky. Only ever from the user: Cloudflare refuses Quick
    /// Tunnels asked for too often, so a failed check never restarts on its own.
    func restartQuickTunnel() {
        guard settings.usesQuickTunnel else { return }
        quickTunnel.restart(port: settings.port)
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
        reconcileReachability()
    }

    /// Give the tunnel time to reconnect and discard any edge errors spanning sleep.
    func recheckAfterWake() {
        guard reachabilityTask != nil || quickTunnelReachability.isUnreachable else { return }
        reconcileReachability(recheck: true)
    }

    func recheckQuickTunnelAddress() {
        guard isQuickTunnelUnreachable, reachabilityTask == nil else { return }
        reconcileReachability(recheck: true)
    }

    /// Checks a temporary address once it is up and the gateway behind it runs, once per address. A gateway that stops
    /// mid-check leaves the address unchecked, to be checked when it runs again; a finished result stays with its address.
    private func reconcileReachability(recheck: Bool = false) {
        guard let reachabilityCheck else { return }
        guard settings.usesQuickTunnel, let url = quickTunnelState.url, isRunning else {
            let unfinished = reachabilityTask != nil
            reachabilityTask?.cancel()
            reachabilityTask = nil
            isRecheckingAddress = false
            if unfinished || quickTunnelState.url != reachabilityAddress || !settings.usesQuickTunnel {
                reachabilityAddress = nil
                quickTunnelReachability = .unchecked
            }
            return
        }
        guard recheck || reachabilityAddress != url else { return }
        reachabilityTask?.cancel()
        isRecheckingAddress = reachabilityAddress == url && quickTunnelReachability.isUnreachable
        reachabilityAddress = url
        if !isRecheckingAddress { quickTunnelReachability = .unchecked }
        reachabilityTask = Task { @MainActor [weak self] in
            let result = await reachabilityCheck.run(address: url)
            guard !Task.isCancelled, let self, self.reachabilityAddress == url else { return }
            self.reachabilityTask = nil
            self.quickTunnelReachability = result
            self.isRecheckingAddress = false
        }
    }

    private func handleQuickTunnelState(_ state: PickyQuickTunnelState) {
        quickTunnelState = state
        if let url = state.url {
            let previous = quickTunnelAddressMemory.load()
            if let previous, previous != url { quickTunnelAddressChanged = true }
            quickTunnelAddressMemory.save(url)
        }
        reconcileReachability()
        sendConfig()
    }

    private func startGateway() {
        gatewayRunByHost = hostRunsGateway()
        let token = tokenFactory()
        hubToken = token
        gateway.start(port: settings.port, hubToken: token, appSupportRoot: appSupportRoot, webEnabled: settings.enabled)
        updateKeepAwake()
        Task { await refreshTailscaleStatus() }
    }

    private func stopGateway() {
        transport.disconnect()
        gateway.stop()
        hubToken = nil
        devices = []
        pairing = .idle
        pairingNotice = nil
        pairingAttention.requestSettled()
        lastSentOverlay = nil
        lastSentHostEndpoint = nil
        telegramStatus = nil
        telegramApproval = nil
        finishApproving()
        clearTelegramOwnerLink()
        releaseKeepAwake()
    }

    private func wire() {
        gateway.onStateChange = { [weak self] state in
            guard let self else { return }
            gatewayState = state
            updateKeepAwake()
            reconcileReachability()
            if case .running(let port) = state, let token = gateway.hubToken ?? hubToken {
                transport.connect(url: URL(string: "ws://127.0.0.1:\(port)/hub")!, token: token)
            }
        }
        transport.onConnectedChange = { [weak self] connected in
            guard let self else { return }
            isHubConnected = connected
            // What the next gateway says replaces it; a lock nobody here can lift right now is not shown as current.
            if !connected {
                lockState.status = nil
                lockState.releaseUnsaved = false
                hasHeardLockState = false
            }
            if connected { sendHandshake() }
            // The gateway drops a request nobody can answer; say so instead of a Connect that goes nowhere.
            else if pairing.isAwaitingDevice { endPairing(.cancelled, deviceName: nil) }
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
                self?.followHostLifetime()
                self?.sendHost(endpoint)
            }
            .store(in: &cancellables)
        NSWorkspace.shared.notificationCenter.publisher(for: NSWorkspace.didWakeNotification)
            .receive(on: DispatchQueue.main)
            .sink { [weak self] _ in self?.recheckAfterWake() }
            .store(in: &cancellables)
        if settings.needsGateway { startGateway() }
        reconcileQuickTunnel()
        // Only a recorded Serve can be cleaned up across launches. Never adopt a legacy/manual proxy.
        if settings.enabled, settings.entrance == .cloudflare { releaseTailscaleServe(port: settings.port) }
    }

    /// The Host came back (or changed): when this launch fell back from a background Host to its own child Host, or the other
    /// way round, the gateway and the tunnel move to the side that runs them now. Otherwise nothing restarts.
    private func followHostLifetime() {
        guard settings.needsGateway, let ranOnHost = gatewayRunByHost, ranOnHost != hostRunsGateway() else { return }
        stopGateway()
        startGateway()
        quickTunnel.stop()
        reconcileQuickTunnel()
    }

    // MARK: - Hub messages out

    private func sendHandshake() {
        transport.send(.hello(
            protocolVersion: PickyRemoteHubProtocol.version,
            appVersion: appVersion,
            macName: macName,
            features: [PickyRemoteHubFeature.pairingApproval, PickyRemoteHubFeature.remoteLock]
        ))
        lastSentHostEndpoint = nil
        lastSentOverlay = nil
        if let endpoint = hostEndpointSource?.currentRemoteHostEndpoint() { sendHost(endpoint) }
        if let overlay = overlaySource?.currentRemoteOverlay() { sendOverlay(overlay) }
        // Read rather than refresh: the config below carries the result, and
        // `refreshDictation` would send a second one.
        dictation = dictationReadiness()
        sendConfig()
        sendMessengerConfig()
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

    /// The Telegram channel's settings with the token read from the Keychain at the
    /// moment it is sent. Sent on connect and after every change, so the gateway
    /// never needs to keep anything between runs.
    private func sendMessengerConfig() {
        guard isHubConnected else { return }
        transport.send(.messengerConfig(PickyRemoteMessengerConfig(
            channel: .telegram,
            enabled: settings.telegram.enabled,
            credential: settings.telegram.enabled ? secretStore.secret(for: .telegramBotToken) : nil,
            notifyPickles: settings.telegram.notifyPickles,
            notifyWhileMacInUse: settings.telegram.notifyWhileMacInUse
        )))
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
        case .pairingApproval(let request):
            // Only in answer to the code this sheet shows (or the request on screen, sent again when its code came back);
            // a request after the sheet closed is the gateway's to drop.
            switch pairing {
            case .waiting:
                pairing = .approval(request)
                pairingAttention.requestArrived(request)
            case .approval(let shown) where shown.requestId == request.requestId:
                pairing = .approval(request)
                if request.contested, !shown.contested { pairingAttention.requestArrived(request) }
            default:
                return
            }
        case .pairingEnded(let reason, let deviceName):
            endPairing(reason, deviceName: deviceName)
        case .devices(let devices):
            self.devices = devices
        case .localOpen(let url):
            // Only a link this Mac asked for, and only to its own loopback
            // address: a stray message must never make the Mac open a browser.
            guard isOpeningBrowser else { return }
            finishOpeningBrowser()
            guard let link = URL(string: url), Self.isLoopbackLink(link) else { return }
            openURL(link)
        case .messengerStatus(let status):
            guard status.channel == .telegram else { return }
            telegramStatus = status
            // A link is only good while the bot waits for its owner.
            if status.state != .awaitingOwner || status.owner != nil { clearTelegramOwnerLink() }
        case .messengerOwnerLink(let channel, let answer):
            guard channel == .telegram, isRequestingTelegramOwnerLink else { return }
            finishRequestingOwnerLink()
            switch answer {
            case .link(let link):
                telegramOwnerLink = link
                telegramOwnerLinkUnavailable = nil
                scheduleOwnerLinkExpiry(link)
            case .unavailable(let reason):
                clearTelegramOwnerLink()
                telegramOwnerLinkUnavailable = reason
            }
        case .messengerApproval(let channel, let result):
            guard channel == .telegram else { return }
            telegramApproval = result
            finishApproving()
        case .remoteLock(let status):
            followRemoteLock(status)
        case .request(let requestId, _, let request):
            Task { [weak self] in
                guard let self else { return }
                let response = await requestHandler.handle(requestId: requestId, request: request)
                transport.send(.response(response))
            }
        }
    }

    /// A lock that arrives while this app was already connected and saw it unlocked is news: the Dock and a banner say so
    /// (`PickyRemotePairingAttention`). The first state after connecting only marks the page. A code or a request on the
    /// pairing sheet ends with it: a locked channel takes no new device.
    private func followRemoteLock(_ status: PickyRemoteLockStatus) {
        let knewUnlocked = isHubConnected && lockState.status == nil && hasHeardLockState
        hasHeardLockState = true
        guard status.locked else {
            if lockState.isLocked { pairingAttention.remoteLockLifted() }
            lockState.status = nil
            lockState.releaseUnsaved = status.unsaved
            return
        }
        lockState.releaseUnsaved = false
        lockState.status = status
        switch pairing {
        case .waiting, .approval:
            endPairing(.cancelled, deviceName: nil)
        case .idle, .connecting, .ended:
            break
        }
        if knewUnlocked { pairingAttention.remoteLocked(status) }
    }

    /// "Turn back on": every paired device carries on with its pairing. Only this Mac can send it.
    func releaseRemoteLock() {
        guard isHubConnected, lockState.isLocked else { return }
        transport.send(.remoteLockRelease)
    }

    // MARK: - Actions the settings page calls

    func startPairing() {
        pairing = .idle
        pairingNotice = nil
        transport.send(.pairingStart)
    }

    /// Connect or Decline for the request on screen. A Decline puts a new code in its place once the gateway confirms.
    func decidePairing(approve: Bool) {
        guard case .approval(let request) = pairing else { return }
        transport.send(.pairingDecision(requestId: request.requestId, approve: approve))
        pairingAttention.requestSettled()
        if approve { pairing = .connecting(deviceName: request.deviceName) }
    }

    /// A request that ended without a device is followed at once by a new code in the same sheet, so trying again
    /// takes nothing on the Mac; the reason stays above it. Everything else ends the sheet's flow as before.
    private func endPairing(_ reason: PickyRemotePairingEndReason, deviceName: String?) {
        let wasAwaitingDevice = pairing.isAwaitingDevice
        pairingAttention.requestSettled()
        if wasAwaitingDevice, [.rejected, .approvalExpired, .withdrawn, .unclaimed].contains(reason) {
            pairingNotice = reason
            pairing = .idle
            transport.send(.pairingStart)
            return
        }
        pairingNotice = nil
        pairing = .ended(reason: reason, deviceName: deviceName)
        if reason == .paired { quickTunnelAddressChanged = false }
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
        pairingAttention.requestSettled()
        pairing = .idle
        pairingNotice = nil
    }

    func dismissPairingResult() {
        if case .ended = pairing { pairing = .idle }
    }

    /// The sheet closed (its button, Esc, or the backdrop). A live code, the request on screen, or the new code asked for
    /// after one ended is given up, so nothing stays valid behind a closed sheet. After Connect the phone is collecting
    /// its device: closing the sheet leaves that to the gateway, which tells the device list either way.
    func closePairingSheet() {
        switch pairing {
        case .idle, .waiting, .approval:
            cancelPairing()
        case .connecting:
            pairingAttention.requestSettled()
            pairing = .idle
            pairingNotice = nil
        case .ended:
            pairing = .idle
        }
    }

    func revokeDevice(id: String) {
        transport.send(.devicesRevoke(deviceId: id))
    }

    func renameDevice(id: String, name: String) {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        transport.send(.devicesRename(deviceId: id, name: trimmed))
    }

    // MARK: - Telegram

    /// Saves the bot token to the Keychain and hands it to a running gateway.
    /// Returns false for a value that cannot be a bot token or a Keychain refusal.
    @discardableResult
    func saveTelegramToken(_ raw: String) -> Bool {
        let token = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard PickyTelegramBotToken.isPlausible(token) else { return false }
        let changed = secretStore.secret(for: .telegramBotToken) != token
        guard secretStore.setSecret(token, for: .telegramBotToken) else { return false }
        hasTelegramToken = true
        telegramApproval = nil
        if changed {
            // What the gateway said was about the old bot; the next report is about this one.
            telegramStatus = nil
            clearTelegramOwnerLink()
        }
        sendMessengerConfig()
        return true
    }

    /// Whether `token` is the bot token already in the Keychain, without handing the saved value out.
    func isSavedTelegramToken(_ token: String) -> Bool {
        secretStore.secret(for: .telegramBotToken) == token
    }

    func removeTelegramToken() {
        clearTelegramOwnerLink()
        secretStore.setSecret("", for: .telegramBotToken)
        hasTelegramToken = secretStore.secret(for: .telegramBotToken) != nil
        telegramApproval = nil
        sendMessengerConfig()
    }

    /// Sends the code the bot showed in Telegram, or the code found in its pasted message.
    /// The answer arrives as `gateway.messenger.approval`. Returns whether the code was
    /// sent, so the field keeps what the user typed when it was not.
    @discardableResult
    func approveTelegram(code: String) -> Bool {
        guard isHubConnected, !isApprovingTelegram else { return false }
        let sent: String
        switch PickyTelegramConnectionCode.read(code) {
        case .empty:
            return false
        case .unreadable:
            telegramApproval = .wrongCode
            return false
        case .send(let value):
            sent = value
        }
        telegramApproval = nil
        isApprovingTelegram = true
        transport.send(.messengerApprove(channel: .telegram, code: sent))
        approvalTimeout?.cancel()
        let timeout = messengerApprovalTimeout
        approvalTimeout = Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(timeout * 1_000_000_000))
            guard !Task.isCancelled, let self else { return }
            // No answer means the gateway could not check the code; saying nothing reads as success.
            telegramApproval = .unavailable
            finishApproving()
        }
        return true
    }

    func dismissTelegramApproval() {
        telegramApproval = nil
    }

    /// Disconnects the Telegram owner. Only the Mac can do this.
    func resetTelegramOwner() {
        // The socket drops messages while it is down, so the owner would silently stay.
        guard isHubConnected else { return }
        telegramApproval = nil
        clearTelegramOwnerLink()
        transport.send(.messengerResetOwner(channel: .telegram))
    }

    /// Asks the gateway for a one-time owner link. The answer arrives as `gateway.messenger.ownerLink`.
    func requestTelegramOwnerLink() {
        guard isHubConnected, !isRequestingTelegramOwnerLink else { return }
        isRequestingTelegramOwnerLink = true
        // The gateway voids the old link when it makes a new one, and an answer that comes after the
        // timeout is dropped, so keeping the old one would leave a QR code on screen that no longer works.
        clearTelegramOwnerLink()
        transport.send(.messengerOwnerLink(channel: .telegram))
        ownerLinkTimeout?.cancel()
        ownerLinkTimeout = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 5_000_000_000)
            guard !Task.isCancelled else { return }
            self?.finishRequestingOwnerLink()
        }
    }

    /// Opens the owner link here, for Telegram Desktop on this Mac (or the browser, which hands it to Telegram).
    /// Only a `https://t.me/` link is opened; false when there was none to open.
    @discardableResult
    func openTelegramOwnerLinkOnThisMac() -> Bool {
        guard let link = telegramOwnerLink, let url = URL(string: link.url), url.scheme == "https", url.host == "t.me" else { return false }
        openURL(url)
        return true
    }

    /// Opens the owner link in the Telegram app on this Mac, as `tg://resolve`, for `picky telegram-link --open-here`.
    /// Never the https link: a browser tab is a page an agent could read. False when there was no link or no app
    /// handles `tg://`; then nothing is opened.
    func openTelegramOwnerLinkInTelegramApp() -> Bool {
        guard let link = telegramOwnerLink,
              let url = Self.telegramAppURL(forOwnerLink: link.url),
              applicationForURL(url) != nil
        else { return false }
        openURL(url)
        return true
    }

    /// `https://t.me/<bot>?start=<code>` as `tg://resolve?domain=<bot>&start=<code>`; nil for anything else.
    static func telegramAppURL(forOwnerLink link: String) -> URL? {
        guard let components = URLComponents(string: link), components.scheme == "https", components.host == "t.me" else { return nil }
        let bot = String(components.path.dropFirst())
        guard let code = components.queryItems?.first(where: { $0.name == "start" })?.value else { return nil }
        let allowed = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-")
        guard !bot.isEmpty, !code.isEmpty,
              bot.unicodeScalars.allSatisfy(allowed.contains), code.unicodeScalars.allSatisfy(allowed.contains)
        else { return nil }
        var app = URLComponents()
        app.scheme = "tg"
        app.host = "resolve"
        app.queryItems = [URLQueryItem(name: "domain", value: bot), URLQueryItem(name: "start", value: code)]
        return app.url
    }

    private func finishRequestingOwnerLink() {
        isRequestingTelegramOwnerLink = false
        ownerLinkTimeout?.cancel()
        ownerLinkTimeout = nil
    }

    private func clearTelegramOwnerLink() {
        telegramOwnerLink = nil
        telegramOwnerLinkUnavailable = nil
        ownerLinkExpiry?.cancel()
        ownerLinkExpiry = nil
    }

    private func scheduleOwnerLinkExpiry(_ link: PickyRemoteMessengerOwnerLink) {
        ownerLinkExpiry?.cancel()
        let delay = max(0, link.expiresAt.timeIntervalSinceNow)
        ownerLinkExpiry = Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000))
            guard !Task.isCancelled, let self, self.telegramOwnerLink == link else { return }
            self.clearTelegramOwnerLink()
        }
    }

    // MARK: - Turning Telegram on for the CLI

    /// Shows the Telegram row's confirmation for `picky telegram-connect` and waits for the answer.
    /// `token`, when given, is saved to the Keychain only after the user confirms; a decline or no answer
    /// leaves the saved token and the settings as they were. One request waits at a time: a newer one takes the
    /// confirmation over (a connect run again after the first was interrupted), and the older one ends as `.superseded`.
    func askToConfirmTelegram(
        _ kind: PickyTelegramConfirmationRequest.Kind,
        token: String?,
        timeout: Duration
    ) async -> PickyTelegramEnableAnswer {
        finishTelegramEnableRequest(.superseded)
        return await withCheckedContinuation { continuation in
            telegramEnableContinuation = continuation
            telegramPendingToken = token
            telegramEnableRequest = PickyTelegramConfirmationRequest(id: UUID(), kind: kind)
            telegramEnableTimeout = Task { [weak self] in
                try? await Task.sleep(for: timeout)
                guard !Task.isCancelled else { return }
                self?.finishTelegramEnableRequest(.timedOut)
            }
        }
    }

    /// The confirmation's answer. Confirming saves the token that came with the request, then
    /// turning on writes the switch the way the switch does.
    func answerTelegramEnableRequest(confirmed: Bool) {
        guard let request = telegramEnableRequest else { return }
        guard confirmed else {
            finishTelegramEnableRequest(.declined)
            return
        }
        if let token = telegramPendingToken, !saveTelegramToken(token) {
            finishTelegramEnableRequest(.saveFailed)
            return
        }
        if request.kind.turnsOn, !settings.telegram.enabled { setTelegramEnabled?(true) }
        finishTelegramEnableRequest(.confirmed)
    }

    private func finishTelegramEnableRequest(_ answer: PickyTelegramEnableAnswer) {
        guard let continuation = telegramEnableContinuation else { return }
        telegramEnableContinuation = nil
        telegramPendingToken = nil
        telegramEnableRequest = nil
        telegramEnableTimeout?.cancel()
        telegramEnableTimeout = nil
        continuation.resume(returning: answer)
    }

    private func finishApproving() {
        isApprovingTelegram = false
        approvalTimeout?.cancel()
        approvalTimeout = nil
    }

    // MARK: - Tailscale

    // Only a Serve mutation invalidates in-flight reads. Concurrent reads (e.g. launch and
    // opening settings) must each have a result available when their caller resumes.
    private var tailscaleServeRevision = UUID()

    /// Looks for the CLI again before asking it anything, so a Tailscale
    /// installed after launch shows up here without restarting Picky.
    func refreshTailscaleStatus() async {
        let revision = tailscaleServeRevision
        guard tailscale.isInstalled else {
            tailscaleStatus = nil
            tailscaleError = nil
            tailscaleSetup = .notInstalled
            return
        }
        do {
            let status = try await tailscale.status()
            guard tailscaleServeRevision == revision else { return }
            if status.canVerifyServe, let receipt = serveOwnership.receipt, status.gatewayProxy != receipt {
                serveOwnership.forget()
            }
            tailscaleStatus = status
            tailscaleError = nil
        } catch {
            guard tailscaleServeRevision == revision else { return }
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

    private var serveOwnership: PickyServeOwnership { PickyServeOwnership(directory: remoteDataDirectory) }

    /// A matching port alone never authorizes an automatic stop. Consume the receipt before off,
    /// even on a failed attempt: a later, manually recreated proxy must not inherit it.
    private func releaseTailscaleServe(port: Int) {
        guard let receipt = serveOwnership.receipt, tailscaleServeRelease == nil else { return }
        guard tailscale.isInstalled else { return }
        let tailscale = tailscale
        let revision = tailscaleServeRevision
        tailscaleServeRelease = Task { @MainActor [weak self] in
            defer { self?.tailscaleServeRelease = nil }
            let current = try? await tailscale.status()
            guard let self, self.tailscaleServeRevision == revision, !self.isTailscaleBusy,
                  self.serveOwnership.receipt == receipt, let current, current.canVerifyServe else { return }
            guard current.gatewayProxy == receipt else {
                self.serveOwnership.forget()
                return
            }
            guard receipt.port == port, self.settings.entrance != .tailscale || !self.settings.enabled,
                  self.serveOwnership.forget() else { return }
            self.isTailscaleBusy = true
            defer { self.isTailscaleBusy = false }
            try? await tailscale.stopServe()
            self.tailscaleServeRevision = UUID()
            await self.refreshTailscaleStatus()
        }
    }

    /// Explicit user action. Never claim a pre-existing configuration, even if the CLI returns success.
    func setTailscaleServe(enabled: Bool) async {
        guard !isTailscaleBusy else { return }
        isTailscaleBusy = true
        defer { isTailscaleBusy = false }
        let port = settings.port
        serveOwnership.forget()
        do {
            if enabled {
                let wasEmpty = (try? await tailscale.serveIsEmpty()) == true
                try await tailscale.startServe(port: port)
                if wasEmpty, let status = try? await tailscale.status(), status.isConnected,
                   let proxy = status.gatewayProxy, proxy.port == port {
                    try? serveOwnership.record(proxy)
                }
            } else {
                try await tailscale.stopServe()
            }
            tailscaleError = nil
        } catch {
            tailscaleError = error.localizedDescription
        }
        tailscaleServeRevision = UUID()
        await refreshTailscaleStatus()
        if enabled, settings.entrance != .tailscale || !settings.enabled { releaseTailscaleServe(port: port) }
    }

    // MARK: - Keep awake

    /// Idle sleep only. Closing the lid still sleeps the Mac, and the settings
    /// copy says so.
    private func updateKeepAwake() {
        guard gatewayRunByHost != true, settings.needsGateway, settings.keepAwake, gatewayState.isActive else {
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
