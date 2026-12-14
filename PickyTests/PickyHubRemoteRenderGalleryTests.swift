//
//  PickyHubRemoteRenderGalleryTests.swift
//  PickyTests
//
//  Offscreen renders of the production remote access page body
//  (`PickyHubRemoteAccessSection`: the overall line, the Web part, and the
//  Messengers part with the Telegram row) in each Telegram state the Hub shows
//  (docs/remote-messenger-plan.md "Hub에 보이는 상태"): off, token required,
//  waiting for an account (before and after an owner link with its QR code),
//  connected, and failed. Light and dark.
//
//  Writes PNGs only when `PICKY_REMOTE_GALLERY_OUTPUT` names an output directory,
//  e.g. `TEST_RUNNER_PICKY_REMOTE_GALLERY_OUTPUT=/private/tmp/remote-gallery xcodebuild test
//  -only-testing:PickyTests/PickyHubRemoteRenderGalleryTests`. A render shows the static
//  appearance; it does not prove the switch's confirmation, focus, or typing.
//

import AppKit
import SwiftUI
import Testing
@testable import Picky

@MainActor
@Suite(.serialized)
struct PickyHubRemoteRenderGalleryTests {
    private static let width: CGFloat = 760
    private static let token = "123456789:AAH-gallery_token_not_real_0000"

    private struct Scene {
        let name: String
        var web = false
        var telegram = true
        var token = true
        var status: PickyRemoteMessengerStatus?
        var approval: PickyRemoteMessengerApprovalResult?
        var ownerLink: PickyRemoteMessengerOwnerLink?
    }

    private static let bot = PickyRemoteMessengerPerson(name: "Picky Bot", username: "my_picky_bot")

    private static var scenes: [Scene] {
        let expires = Date(timeIntervalSince1970: 1_796_000_000)
        return [
            Scene(name: "off", telegram: false, token: false),
            Scene(name: "token-required", token: false),
            Scene(
                name: "awaiting-owner",
                status: PickyRemoteMessengerStatus(
                    channel: .telegram, state: .awaitingOwner, account: bot, owner: nil,
                    candidates: [PickyRemoteMessengerCandidate(name: "종학", username: "jong", expiresAt: expires)], failure: nil
                ),
                approval: .wrongCode
            ),
            Scene(
                name: "awaiting-owner-link",
                status: PickyRemoteMessengerStatus(
                    channel: .telegram, state: .awaitingOwner, account: bot, owner: nil, candidates: [], failure: nil
                ),
                ownerLink: PickyRemoteMessengerOwnerLink(
                    url: "https://t.me/my_picky_bot?start=pk_Q2xK9vR3mT7wZ1aB4cD6eF8gH0jL2nP5",
                    expiresAt: Date().addingTimeInterval(600)
                )
            ),
            Scene(
                name: "connected",
                web: true,
                status: PickyRemoteMessengerStatus(
                    channel: .telegram, state: .connected, account: bot,
                    owner: PickyRemoteMessengerOwner(name: "종학", username: "jong", approvedAt: expires), candidates: [], failure: nil
                )
            ),
            Scene(
                name: "failed",
                status: PickyRemoteMessengerStatus(
                    channel: .telegram, state: .failed, account: nil, owner: nil, candidates: [],
                    failure: PickyRemoteMessengerFailure(code: .unauthorized, retryAt: nil)
                )
            ),
            Scene(
                name: "reconnecting",
                status: PickyRemoteMessengerStatus(
                    channel: .telegram, state: .reconnecting, account: bot,
                    owner: PickyRemoteMessengerOwner(name: "종학", username: "jong", approvedAt: expires), candidates: [],
                    failure: PickyRemoteMessengerFailure(code: .rateLimited, retryAt: expires)
                )
            ),
        ]
    }

    /// The states read as the plan says, whether or not a gallery is written.
    @Test func eachTelegramStateHasItsOwnLine() {
        let lines = Self.scenes.map { scene in
            PickyHubRemoteMessengerLine.resolve(
                isEnabled: scene.telegram, hasToken: scene.token, gatewayState: .running(port: 17640), status: scene.status
            )
        }
        #expect(lines == [
            .off, .tokenRequired, .awaitingOwner(bot: "@my_picky_bot"), .awaitingOwner(bot: "@my_picky_bot"), .connected(owner: "@jong"),
            .failed(.unauthorized), .reconnecting(.rateLimited),
        ])
        // Before there is a bot the row says Picky can set it up; after, it offers the owner link.
        #expect(lines.map(\.suggestsAskingPicky) == [true, true, false, false, false, false, false])
        #expect(lines.map(\.acceptsConnectionCode) == [false, false, true, true, false, false, false])
    }

    @Test func writesRemoteGalleryWhenOutputDirectoryIsRequested() throws {
        guard let rawOutput = ProcessInfo.processInfo.environment["PICKY_REMOTE_GALLERY_OUTPUT"], !rawOutput.isEmpty else { return }
        let output = URL(fileURLWithPath: rawOutput, isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("PickyRemoteGallery-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        try LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            for scene in Self.scenes {
                for dark in [false, true] {
                    try write(scene, root: root, dark: dark, to: output)
                }
            }
        }
    }

    /// The pairing sheet with a device asking to connect, the new code that follows a Decline, and the page's trusted
    /// network switch for the Tailscale entrance (on) and the Cloudflare entrance (shown off, with the reason).
    @Test func writesPairingGalleryWhenOutputDirectoryIsRequested() throws {
        guard let rawOutput = ProcessInfo.processInfo.environment["PICKY_REMOTE_GALLERY_OUTPUT"], !rawOutput.isEmpty else { return }
        let output = URL(fileURLWithPath: rawOutput, isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("PickyPairingGallery-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let request = PickyRemotePairingApprovalRequest(
            requestId: "pairreq_gallery", deviceName: "Galaxy Z Fold", browser: "Chrome · Android", ingress: .tailscale,
            clientIp: "100.101.102.103", confirmCode: "47", expiresAt: Date().addingTimeInterval(300)
        )
        try LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            for dark in [false, true] {
                let suffix = dark ? "dark" : "light"
                let (approval, approvalTransport) = makePairingController(root: root, entrance: .tailscale, trusted: false)
                approval.startPairing()
                approvalTransport.deliver(.pairing(code: "K7QM-4XTR", expiresAt: Date().addingTimeInterval(240), url: "https://mac.tail1234.ts.net/#pair=K7QM4XTR"))
                approvalTransport.deliver(.pairingApproval(request))
                try render(PickyHubRemotePairingSheet(controller: approval, onClose: {}), width: 520, dark: dark,
                           to: output.appendingPathComponent("pairing-approval-\(suffix).png"))

                // The same code came back from another device: the request says so above its details.
                var contestedRequest = request
                contestedRequest.contested = true
                approvalTransport.deliver(.pairingApproval(contestedRequest))
                try render(PickyHubRemotePairingSheet(controller: approval, onClose: {}), width: 520, dark: dark,
                           to: output.appendingPathComponent("pairing-approval-contested-\(suffix).png"))

                let (declined, declinedTransport) = makePairingController(root: root, entrance: .tailscale, trusted: false)
                declined.startPairing()
                declinedTransport.deliver(.pairing(code: "K7QM-4XTR", expiresAt: Date().addingTimeInterval(240), url: "https://mac.tail1234.ts.net/#pair=K7QM4XTR"))
                declinedTransport.deliver(.pairingApproval(request))
                declined.decidePairing(approve: false)
                declinedTransport.deliver(.pairingEnded(reason: .rejected, deviceName: request.deviceName))
                declinedTransport.deliver(.pairing(code: "R2DW-9PLK", expiresAt: Date().addingTimeInterval(300), url: "https://mac.tail1234.ts.net/#pair=R2DW9PLK"))
                try render(PickyHubRemotePairingSheet(controller: declined, onClose: {}), width: 520, dark: dark,
                           to: output.appendingPathComponent("pairing-new-code-after-decline-\(suffix).png"))

                for (entrance, name) in [(PickyRemoteEntrance.tailscale, "tailscale"), (.cloudflare, "cloudflare")] {
                    let (controller, _) = makePairingController(root: root, entrance: entrance, trusted: entrance == .tailscale)
                    let viewModel = PickySettingsViewModel(store: PickySettingsStore(appSupportRoot: root))
                    viewModel.settings.remoteAccess = controller.settings
                    try render(
                        PickyHubRemoteDevicesSection(settingsViewModel: viewModel, controller: controller, lockState: controller.lockState, modalHost: PickyHubModalHost()),
                        width: Self.width, dark: dark,
                        to: output.appendingPathComponent("trusted-network-\(name)-\(suffix).png")
                    )
                }
            }
        }
    }

    /// The device list with the Vault "Always allow" switch (off, then on) and a quiet device close to its automatic
    /// disconnection beside one in use (decisions 15 and 28).
    @Test func writesComfortOptionsGalleryWhenOutputDirectoryIsRequested() throws {
        guard let rawOutput = ProcessInfo.processInfo.environment["PICKY_REMOTE_GALLERY_OUTPUT"], !rawOutput.isEmpty else { return }
        let output = URL(fileURLWithPath: rawOutput, isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("PickyComfortGallery-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let day: TimeInterval = 86_400
        try LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            for dark in [false, true] {
                let suffix = dark ? "dark" : "light"
                for allowed in [false, true] {
                    let (controller, transport) = makePairingController(root: root, entrance: .tailscale, trusted: false)
                    transport.deliver(.devices([
                        PickyRemoteDevice(id: "dev_fold", name: "Galaxy Z Fold", createdAt: Date().addingTimeInterval(-30 * day), lastSeenAt: Date().addingTimeInterval(-600), online: true, pushEnabled: true, lastIp: "100.101.4.22", lastIngress: "tailscale", autoRevokeAt: Date().addingTimeInterval(90 * day)),
                        PickyRemoteDevice(id: "dev_tablet", name: "Galaxy Tab", createdAt: Date().addingTimeInterval(-120 * day), lastSeenAt: Date().addingTimeInterval(-80 * day), online: false, pushEnabled: false, lastIp: "100.101.4.30", lastIngress: "tailscale", autoRevokeAt: Date().addingTimeInterval(9.5 * day)),
                    ]))
                    let viewModel = PickySettingsViewModel(store: PickySettingsStore(appSupportRoot: root))
                    var settings = controller.settings
                    settings.webVaultAlwaysAllow = allowed
                    viewModel.settings.remoteAccess = settings
                    try render(
                        PickyHubRemoteDevicesSection(settingsViewModel: viewModel, controller: controller, lockState: controller.lockState, modalHost: PickyHubModalHost()),
                        width: Self.width, dark: dark,
                        to: output.appendingPathComponent("devices-vault-\(allowed ? "on" : "off")-\(suffix).png")
                    )
                }
            }
        }
    }

    /// The top of the page while a phone has locked remote access (who, when, from where, the devices and Turn back on), and
    /// the recent activity list with a line from an address the device had not used before.
    @Test func writesLockAndActivityGalleryWhenOutputDirectoryIsRequested() throws {
        guard let rawOutput = ProcessInfo.processInfo.environment["PICKY_REMOTE_GALLERY_OUTPUT"], !rawOutput.isEmpty else { return }
        let output = URL(fileURLWithPath: rawOutput, isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("PickyLockGallery-\(UUID().uuidString)")
        let remote = root.appendingPathComponent("Remote", isDirectory: true)
        try FileManager.default.createDirectory(at: remote, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        // The contract's examples, moved to today so the times read as times.
        let shift = Date().timeIntervalSince(ISO8601DateFormatter().date(from: "2026-12-13T05:12:00Z")!)
        let fixture = try String(contentsOf: try PickyRemoteActivityFixture.url(), encoding: .utf8)
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let shifted = try fixture.split(separator: "\n").map { line -> String in
            var object = try #require(try JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any])
            let at = try #require(formatter.date(from: object["at"] as? String ?? ""))
            object["at"] = formatter.string(from: at.addingTimeInterval(shift))
            return String(decoding: try JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]), as: UTF8.self)
        }
        try (shifted.joined(separator: "\n") + "\n").write(to: remote.appendingPathComponent("audit.jsonl"), atomically: true, encoding: .utf8)

        try LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            for dark in [false, true] {
                let suffix = dark ? "dark" : "light"
                let (controller, transport) = makePairingController(root: root, entrance: .tailscale, trusted: false)
                transport.deliver(.devices([
                    PickyRemoteDevice(id: "dev_2kq9x", name: "Galaxy Z Fold", createdAt: Date().addingTimeInterval(-86_400), lastSeenAt: Date().addingTimeInterval(-600), online: false, pushEnabled: true, lastIp: "203.0.113.9", lastIngress: "cloudflare"),
                    PickyRemoteDevice(id: "dev_4mac7", name: "Chrome", createdAt: Date().addingTimeInterval(-86_400), lastSeenAt: Date().addingTimeInterval(-600), online: false, pushEnabled: false, local: true, lastIp: "127.0.0.1", lastIngress: "local"),
                ]))
                transport.deliver(.remoteLock(PickyRemoteLockStatus(
                    locked: true, lockedAt: Date().addingTimeInterval(-360),
                    by: .device(id: "dev_2kq9x", name: "Galaxy Z Fold", ingress: .cloudflare, ip: "203.0.113.9")
                )))
                try render(
                    PickyHubRemoteLockCard(controller: controller, lockState: controller.lockState, modalHost: PickyHubModalHost()),
                    width: Self.width, dark: dark, to: output.appendingPathComponent("lock-card-\(suffix).png")
                )
                // The same lock that the gateway could not write down.
                transport.deliver(.remoteLock(PickyRemoteLockStatus(
                    locked: true, lockedAt: Date().addingTimeInterval(-360), by: .messenger(channel: "telegram"), unsaved: true
                )))
                try render(
                    PickyHubRemoteLockCard(controller: controller, lockState: controller.lockState, modalHost: PickyHubModalHost()),
                    width: Self.width, dark: dark, to: output.appendingPathComponent("lock-card-unsaved-\(suffix).png")
                )
                let model = PickyRemoteActivityModel(readingNow: PickyRemoteActivityReader(directory: controller.remoteDataDirectory))
                try render(
                    PickyHubRemoteActivitySection(controller: controller, roomTitle: { $0 == "session-release" ? "릴리즈 노트" : nil }, model: model),
                    width: Self.width, dark: dark, to: output.appendingPathComponent("activity-\(suffix).png")
                )
            }
        }
    }

    /// The Cloudflare temporary address once the app checked it: reaching Picky (the page as before), and not reaching
    /// it (the warning, "Get a new address", connecting a device turned off), plus a pairing sheet opened before the check
    /// answered.
    @Test func writesQuickTunnelReachabilityGalleryWhenOutputDirectoryIsRequested() async throws {
        guard let rawOutput = ProcessInfo.processInfo.environment["PICKY_REMOTE_GALLERY_OUTPUT"], !rawOutput.isEmpty else { return }
        let output = URL(fileURLWithPath: rawOutput, isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("PickyReachabilityGallery-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        for reaches in [true, false] {
            let name = reaches ? "reachable" : "unreachable"
            let check = PickyEntranceReachabilityCheck(
                fetch: { url in
                    let nonce = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first?.value ?? ""
                    return reaches
                        ? PickyReachabilityResponse(status: 200, headers: ["cf-ray": "a-ICN"], body: Data(#"{"picky":"gateway","nonce":"\#(nonce)"}"#.utf8))
                        : PickyReachabilityResponse(status: 404, headers: ["cf-ray": "a-ICN", "server": "cloudflare"], body: Data())
                },
                sleep: { _ in }
            )
            let tunnel = GalleryQuickTunnel()
            let transport = GalleryTransport()
            let settings = PickyRemoteAccessSettings(enabled: true, entrance: .cloudflare, cloudflareMode: .quick, keepAwake: true)
            let controller = PickyRemoteAccessController(
                settings: settings,
                gateway: GalleryGateway(),
                transport: transport,
                overlaySource: nil,
                hostEndpointSource: nil,
                requestHandler: PickyRemoteHubRequestHandler(mainAgent: nil, dictation: nil),
                dictationReadiness: { .ready },
                tailscale: PickyTailscaleService(executableURL: nil),
                quickTunnel: tunnel,
                quickTunnelAddressMemory: PickyQuickTunnelAddressMemory(load: { nil }, save: { _ in }),
                reachabilityCheck: check,
                appSupportRoot: root,
                appVersion: "gallery",
                macName: "Gallery Mac",
                tokenFactory: { "gallery-token" },
                secretStore: PickyInMemorySecretStore(),
                pairingAttention: GalleryPairingAttention()
            )
            transport.connect(url: URL(string: "ws://127.0.0.1:17640/hub")!, token: "gallery-token")
            // The sheet a user opened while the check was still running.
            controller.startPairing()
            transport.deliver(.pairing(code: "K7QM-4XTR", expiresAt: Date().addingTimeInterval(240), url: "https://argued-libraries-affiliate.trycloudflare.com/#pair=K7QM4XTR"))
            tunnel.set(.running(url: "https://argued-libraries-affiliate.trycloudflare.com"))
            for _ in 0..<500 where controller.quickTunnelReachability == .unchecked { await Task.yield() }
            #expect(controller.quickTunnelReachability == (reaches ? .reachable : .unreachable(status: 404)))
            let viewModel = PickySettingsViewModel(store: PickySettingsStore(appSupportRoot: root))
            viewModel.settings.remoteAccess = settings
            try LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
                for dark in [false, true] {
                    let suffix = dark ? "dark" : "light"
                    try render(
                        PickyHubRemoteAccessSection(settingsViewModel: viewModel, controller: controller, modalHost: PickyHubModalHost()),
                        width: Self.width, dark: dark, to: output.appendingPathComponent("quick-tunnel-\(name)-\(suffix).png")
                    )
                    if !reaches {
                        try render(PickyHubRemotePairingSheet(controller: controller, onClose: {}), width: 520, dark: dark,
                                   to: output.appendingPathComponent("pairing-quick-tunnel-unreachable-\(suffix).png"))
                    }
                }
            }
        }
    }

    private func makePairingController(root: URL, entrance: PickyRemoteEntrance, trusted: Bool) -> (PickyRemoteAccessController, GalleryTransport) {
        let transport = GalleryTransport()
        let settings = PickyRemoteAccessSettings(
            enabled: true, entrance: entrance, cloudflareURL: entrance == .cloudflare ? "https://picky.example.com" : "",
            keepAwake: true, trustedNetworkPairing: trusted
        )
        let controller = PickyRemoteAccessController(
            settings: settings,
            gateway: GalleryGateway(),
            transport: transport,
            overlaySource: nil,
            hostEndpointSource: nil,
            requestHandler: PickyRemoteHubRequestHandler(mainAgent: nil, dictation: nil),
            dictationReadiness: { .ready },
            tailscale: PickyTailscaleService(executableURL: nil),
            quickTunnel: GalleryQuickTunnel(),
            appSupportRoot: root,
            appVersion: "gallery",
            macName: "Gallery Mac",
            tokenFactory: { "gallery-token" },
            secretStore: PickyInMemorySecretStore(),
            pairingAttention: GalleryPairingAttention()
        )
        transport.connect(url: URL(string: "ws://127.0.0.1:17640/hub")!, token: "gallery-token")
        return (controller, transport)
    }

    private func render<Content: View>(_ content: Content, width: CGFloat, dark: Bool, to url: URL) throws {
        let view = content
            .environment(\.pickyUsesSubtleMenuChrome, true)
            .environment(\.pickySubtleMenuPalette, .hub)
            .frame(width: width - 40)
            .padding(20)
            .background(PickyHubTheme.Colors.canvas)
            .transaction { $0.animation = nil; $0.disablesAnimations = true }
        let fit = NSHostingView(rootView: view).fittingSize
        let bitmap = try #require(PickyRenderGalleryRasterizer.rasterize(
            view, logicalSize: CGSize(width: width, height: ceil(fit.height)), scale: 2,
            appearance: dark ? .darkAqua : .aqua, settlesLayout: true
        ))
        let png = try #require(bitmap.representation(using: .png, properties: [:]))
        try png.write(to: url, options: .atomic)
        #expect(NSImage(data: png) != nil)
    }

    private func write(_ scene: Scene, root: URL, dark: Bool, to output: URL) throws {
        var settings = PickyRemoteAccessSettings(enabled: scene.web, entrance: .localOnly, keepAwake: true)
        settings.telegram = PickyRemoteMessengerSettings(enabled: scene.telegram)
        let secrets = PickyInMemorySecretStore()
        if scene.token { secrets.setSecret(Self.token, for: .telegramBotToken) }
        let transport = GalleryTransport()
        let controller = PickyRemoteAccessController(
            settings: settings,
            gateway: GalleryGateway(),
            transport: transport,
            overlaySource: nil,
            hostEndpointSource: nil,
            requestHandler: PickyRemoteHubRequestHandler(mainAgent: nil, dictation: nil),
            dictationReadiness: { .ready },
            tailscale: PickyTailscaleService(executableURL: nil),
            quickTunnel: GalleryQuickTunnel(),
            appSupportRoot: root,
            appVersion: "gallery",
            macName: "Gallery Mac",
            tokenFactory: { "gallery-token" },
            secretStore: secrets
        )
        if let status = scene.status { transport.deliver(.messengerStatus(status)) }
        if let approval = scene.approval { transport.deliver(.messengerApproval(channel: .telegram, result: approval)) }
        if let link = scene.ownerLink {
            controller.requestTelegramOwnerLink()
            transport.deliver(.messengerOwnerLink(channel: .telegram, answer: .link(link)))
        }
        let store = PickySettingsStore(appSupportRoot: root)
        let viewModel = PickySettingsViewModel(store: store)
        viewModel.settings.remoteAccess = settings
        let view = PickyHubRemoteAccessSection(settingsViewModel: viewModel, controller: controller, modalHost: PickyHubModalHost())
            .environment(\.pickyUsesSubtleMenuChrome, true)
            .environment(\.pickySubtleMenuPalette, .hub)
            .frame(width: Self.width - 40)
            .padding(20)
            .background(PickyHubTheme.Colors.canvas)
            .transaction { $0.animation = nil; $0.disablesAnimations = true }
        let fit = NSHostingView(rootView: view).fittingSize
        let bitmap = try #require(PickyRenderGalleryRasterizer.rasterize(
            view, logicalSize: CGSize(width: Self.width, height: ceil(fit.height)), scale: 2,
            appearance: dark ? .darkAqua : .aqua, settlesLayout: true
        ))
        let png = try #require(bitmap.representation(using: .png, properties: [:]))
        try png.write(to: output.appendingPathComponent("telegram-\(scene.name)-\(dark ? "dark" : "light").png"), options: .atomic)
        #expect(NSImage(data: png) != nil)
    }
}

@MainActor
private final class GalleryGateway: PickyRemoteGatewayControlling {
    private(set) var state: PickyRemoteGatewayState = .stopped {
        didSet { if state != oldValue { onStateChange?(state) } }
    }
    var onStateChange: ((PickyRemoteGatewayState) -> Void)?
    func start(port: Int, hubToken: String, appSupportRoot: URL, webEnabled: Bool) { state = .running(port: port) }
    func stop() { state = .stopped }
    func stopAndWaitForExit() { stop() }
}

@MainActor
private final class GalleryTransport: PickyRemoteHubTransport {
    var onMessage: ((PickyGatewayToHubMessage) -> Void)?
    var onConnectedChange: ((Bool) -> Void)?
    func connect(url: URL, token: String) { onConnectedChange?(true) }
    func disconnect() { onConnectedChange?(false) }
    func send(_ message: PickyHubToGatewayMessage) {}
    func deliver(_ message: PickyGatewayToHubMessage) { onMessage?(message) }
}

@MainActor
private final class GalleryPairingAttention: PickyRemotePairingAttending {
    func requestArrived(_ request: PickyRemotePairingApprovalRequest) {}
    func requestSettled() {}
}

@MainActor
private final class GalleryQuickTunnel: PickyQuickTunnelControlling {
    private(set) var state: PickyQuickTunnelState = .stopped
    var onStateChange: ((PickyQuickTunnelState) -> Void)?
    func set(_ next: PickyQuickTunnelState) {
        state = next
        onStateChange?(next)
    }
    func start(port: Int) {}
    func stop() {}
    func stopAndWaitForExit() {}
}
