// connect-services: the Integrations page's service cards, Google's choice of services, and the connected cards with their
// example requests. Production cards and dialog with the statuses the Host reports; the GitHub card trails the grid as on
// the page.
import AppKit
import SwiftUI
@testable import Picky

@MainActor
extension IntermediateGuides {
    static var connectServicesGuide: GuideDefinition {
        GuideDefinition(id: "connect-services", steps: [
            .init(clip: connectCardsClip),
            .init(clip: connectGoogleClip),
            .init(clip: connectDoneClip),
        ])
    }

    static func connectorStatus(_ id: PickyConnectorID, _ state: PickyConnectorState, account: String? = nil,
                                granted: [String]? = nil, toolCount: Int? = nil, clientConfigured: Bool? = nil) -> PickyConnectorStatus {
        PickyConnectorStatus(
            id: id, state: state, account: account, grantedServices: granted, requestedServices: granted, confirmGmail: nil,
            clientConfigured: clientConfigured, clientProjectId: nil, toolCount: toolCount, unavailableReason: nil, error: nil,
            needsReauthReason: nil, legacyGmailGrant: nil)
    }

    static var connectorsOff: [PickyConnectorStatus] {
        [connectorStatus(.notion, .disconnected), connectorStatus(.google, .disconnected), connectorStatus(.gmail, .disconnected, clientConfigured: false)]
    }

    static var connectorsOn: [PickyConnectorStatus] {
        [connectorStatus(.notion, .connected, toolCount: 14),
         connectorStatus(.google, .connected, account: "you@example.com", granted: ["calendar", "docs", "drive"]),
         connectorStatus(.gmail, .disconnected, clientConfigured: false)]
    }

    /// The page scrolled to its top: the header, the Services heading and intro, and the card grid with GitHub after it.
    struct ConnectorsPage: View {
        let statuses: [PickyConnectorStatus]

        var body: some View {
            PickyHubPageScroll(page: .integrations) {
                PickyHubPageHeader(title: PickyHubPage.integrations.titleKey, subtitle: "hub.page.integrations.subtitle")
                VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
                    heading
                    Text("hub.connectors.intro")
                        .pickyFont(size: PickyHubTheme.Typography.bodySmall, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                    PickyHubConnectorCardGrid(
                        cards: statuses.map { .init(id: $0.id, presentation: .make($0, isConnecting: false, isSetupPickleWorking: false)) },
                        columnCount: 2,
                        onAction: { _, _ in },
                        trailing: AnyView(PickyHubGithubCardContent(
                            presentation: .make(update: PickyGithubConnectorUpdate(
                                revision: 1, state: .connected, login: "you", tool: PickyGithubTool(source: .picky, version: "2.103.3"),
                                install: nil, loginSession: nil, failure: nil, throttledUntil: nil, throttleMode: nil, accountChanged: nil),
                                now: Date()),
                            followedRows: []))
                    )
                }
            }
        }

        private var heading: some View {
            let connected = statuses.filter { $0.state == .connected || $0.state == .partial }.count
            return HStack(alignment: .firstTextBaseline, spacing: PickyHubTheme.Spacing.related) {
                Text("hub.integrations.section.services")
                    .pickyFont(size: PickyHubTheme.Typography.cardTitle, weight: .semibold)
                    .foregroundColor(PickyHubTheme.Colors.textPrimary)
                if connected > 0 {
                    Text(L10n.t("hub.integrations.services.connectedCount", Int64(connected)))
                        .pickyFont(size: PickyHubTheme.Typography.body, weight: .regular)
                        .foregroundColor(PickyHubTheme.Colors.textTertiary)
                }
            }
        }
    }

    /// Async: the Hub's modal host removes a dialog on a later main-queue turn, which only comes while this task waits.
    static func renderConnectorLayers(hub: StageHubFixture) async throws {
        try StageLayers.renderHubWindow("ix-hub-off", hub: hub, page: .integrations, settle: true) {
            ConnectorsPage(statuses: connectorsOff)
        }
        let modal = hub.dependencies.modalHost
        modal.present(width: 480, accessibilityLabel: L10n.t("hub.connectors.google.dialog.title")) {
            PickyHubGoogleConnectDialog(initialSelection: PickyGoogleService.defaultSelection, onCancel: {}, onConfirm: { _ in })
        }
        try StageLayers.renderHubWindow("ix-hub-google", hub: hub, page: .integrations, settle: true) {
            ConnectorsPage(statuses: connectorsOff)
        }
        try await GuideStores.dismiss(modal)
        try StageLayers.renderHubWindow("ix-hub-on", hub: hub, page: .integrations, settle: true) {
            ConnectorsPage(statuses: connectorsOn)
        }
    }

    // MARK: Clips

    static var connectCamera: Camera { Camera(zoom: 1.3, focus: CGPoint(x: 800, y: 440)) }

    static func connectScene(_ layer: String, pointer: CGPoint?) -> GuideClip {
        GuideClip.still {
            var s = DesktopState()
            s.showBrowser = false
            s.mascot = nil
            if let pointer { s.cursor = pointer } else { s.showPointer = false }
            s.windows = [StageOverlay(name: layer, origin: AdvancedGuides.hubOrigin)]
            return GuideFrame(desktop: s, camera: connectCamera)
        }
    }

    /// Desktop points measured on the rendered page: Google's Connect, the dialog's continue button, and an example request.
    /// The English cards wrap one more line, so their buttons and examples sit lower.
    static var connectCardsClip: GuideClip { connectScene("ix-hub-off", pointer: StageLang.isEnglish ? CGPoint(x: 965, y: 601) : CGPoint(x: 946, y: 524)) }
    static var connectGoogleClip: GuideClip { connectScene("ix-hub-google", pointer: CGPoint(x: 962, y: 622)) }
    static var connectDoneClip: GuideClip { connectScene("ix-hub-on", pointer: StageLang.isEnglish ? CGPoint(x: 1120, y: 499) : CGPoint(x: 1070, y: 462)) }
}
