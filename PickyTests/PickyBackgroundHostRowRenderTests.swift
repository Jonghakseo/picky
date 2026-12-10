//
//  PickyBackgroundHostRowRenderTests.swift
//  PickyTests
//
//  The production "Keep running after quitting" row in each state it can show.
//  Without PICKY_BACKGROUND_HOST_ROW_GALLERY_OUTPUT (TEST_RUNNER_ prefixed for
//  xcodebuild) it only checks that a release shows the row and a development
//  build does not; with the folder it writes light and dark PNGs for review.
//

import AppKit
import SwiftUI
import Testing
@testable import Picky

@MainActor
private final class StaticHostAgent: PickyBackgroundHostAgentService, PickyBackgroundHostLink {
    let status: PickyBackgroundHostAgentStatus
    init(_ status: PickyBackgroundHostAgentStatus) { self.status = status }
    func register() throws {}
    func unregister() throws {}
    func start() async throws {}
    var isHostRunning: Bool { true }
    func stopHost(timeout: TimeInterval) async -> Bool { true }
}

@MainActor
struct PickyBackgroundHostRowRenderTests {
    private func controller(
        _ status: PickyBackgroundHostAgentStatus,
        enabled: Bool,
        runsInBackground: Bool,
        availability: PickyBackgroundHostAvailability = .available
    ) -> PickyBackgroundHostController {
        let agent = StaticHostAgent(status)
        let controller = PickyBackgroundHostController(
            service: agent,
            host: agent,
            isEnabled: enabled,
            saveEnabled: { _ in },
            availability: availability,
            environment: runsInBackground ? [:] : ["PICKY_BACKGROUND_HOST": "0"],
            isRunningUnitTests: false
        )
        _ = controller.resolveLaunchMode()
        return controller
    }

    private func rowHeight(_ controller: PickyBackgroundHostController) -> CGFloat {
        let host = NSHostingView(rootView: PickyHubBackgroundHostRow(controller: controller).frame(width: 720))
        host.layoutSubtreeIfNeeded()
        return host.fittingSize.height
    }

    @Test func theRowShowsOnlyInAReleaseAndRendersEachState() throws {
        #expect(rowHeight(controller(.enabled, enabled: true, runsInBackground: true)) > 20)
        #expect(rowHeight(controller(.enabled, enabled: true, runsInBackground: true, availability: .developmentBuild)) == 0)

        guard let folder = ProcessInfo.processInfo.environment["PICKY_BACKGROUND_HOST_ROW_GALLERY_OUTPUT"] else { return }
        let output = URL(fileURLWithPath: folder, isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        let scenes: [(name: String, status: PickyBackgroundHostAgentStatus, enabled: Bool, background: Bool)] = [
            ("off", .notRegistered, false, false),
            ("pending-restart", .enabled, true, false),
            ("requires-approval", .requiresApproval, true, false),
            ("running", .enabled, true, true),
        ]
        for scene in scenes {
            let controller = controller(scene.status, enabled: scene.enabled, runsInBackground: scene.background)
            for (appearance, scheme) in [(NSAppearance.Name.aqua, ColorScheme.light), (.darkAqua, .dark)] {
                let card = PickyHubSettingsCard {
                    PickyHubSettingsRow(title: "settings.general.openAtLogin.toggle", detail: "settings.general.openAtLogin.short") {
                        Toggle("", isOn: .constant(true)).labelsHidden().toggleStyle(.pickySwitch(.hub))
                    }
                    PickyHubBackgroundHostRow(controller: controller)
                    PickyHubSettingsRow(title: "hub.settings.appearance", showsDivider: false) { Text(verbatim: scheme == .dark ? "Dark" : "Light") }
                }
                .environmentObject(PickyHubModalHost())
                .padding(24)
                .frame(width: 780, height: 380, alignment: .top)
                .background(PickyHubTheme.Colors.canvas)
                .preferredColorScheme(scheme)
                let size = CGSize(width: 780, height: 380)
                let bitmap = try #require(PickyRenderGalleryRasterizer.rasterize(
                    card, logicalSize: size, scale: 2, appearance: appearance))
                let name = "background-host-\(scene.name)-\(scheme == .dark ? "dark" : "light").png"
                try #require(bitmap.representation(using: .png, properties: [:])).write(to: output.appendingPathComponent(name))
            }
        }
    }
}
