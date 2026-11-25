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

    /// The page scrolled to its top: the header, the Services heading and intro, and the card grid with GitHub after it,
    /// laid out as `PickyHubIntegrationsPage` and `PickyHubConnectorsSection` do. GitHub is drawn connected ("@you") with
    /// Watch PRs on, so the page counts it with the services and its card lists the response styles.
    struct ConnectorsPage: View {
        let statuses: [PickyConnectorStatus]
        /// How far the page is scrolled down, in points (a scroll position cannot be set offscreen, so the content moves up).
        var scrolledBy: CGFloat = 0

        var body: some View {
            PickyHubPageScroll(page: .integrations) {
                VStack(alignment: .leading, spacing: 0) {
                    PickyHubPageHeader(title: PickyHubPage.integrations.titleKey, subtitle: "hub.page.integrations.subtitle")
                    PickyHubIntegrationsSectionHeading(
                        title: "hub.integrations.section.services",
                        trailing: L10n.t("hub.integrations.services.connectedCount", Int64(connectedCount)))
                    VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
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
                                styleRows: AdvGithub.styleRows))
                        )
                    }
                    // The next section starts under the cards, as on the production page; a scrolled frame shows its heading.
                    PickyHubIntegrationsSectionHeading(title: "hub.integrations.section.mcp", trailing: nil)
                        .padding(.top, PickyHubTheme.Layout.sectionSpacing)
                }
                .offset(y: -scrolledBy)
            }
        }

        /// `PickyHubServicesSectionHeading`: the services whose sign-in works, plus the connected GitHub.
        private var connectedCount: Int {
            statuses.filter { $0.state == .connected || $0.state == .partial }.count + 1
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
        // Scrolled so the Gmail card's Set Up button shows under the connected Google card's examples.
        try StageLayers.renderHubWindow("ix-hub-on", hub: hub, page: .integrations, settle: true) {
            ConnectorsPage(statuses: connectorsOn, scrolledBy: connectScroll)
        }
    }

    // MARK: Clips

    static var connectCamera: Camera { AdvancedGuides.hubPageCamera() }

    static func connectScene(_ layer: String, pointer: CGPoint?, camera: Camera? = nil) -> GuideClip {
        GuideClip.still {
            var s = DesktopState()
            s.showBrowser = false
            s.mascot = nil
            if let pointer { s.cursor = pointer } else { s.showPointer = false }
            s.windows = [StageOverlay(name: layer, origin: AdvancedGuides.hubOrigin)]
            return GuideFrame(desktop: s, camera: camera ?? connectCamera)
        }
    }

    /// Desktop points measured on the rendered page: Google's Connect, the dialog's continue button, and an example request.
    /// The English cards wrap one more line, so their buttons and examples sit lower.
    static var connectCardsClip: GuideClip { connectScene("ix-hub-off", pointer: StageLang.isEnglish ? CGPoint(x: 965, y: 601) : CGPoint(x: 946, y: 524)) }
    /// The dialog is centered in the window; its continue button is 172 points below the window's middle.
    static var connectGoogleClip: GuideClip {
        connectScene("ix-hub-google", pointer: CGPoint(x: 962, y: AdvancedGuides.hubOrigin.y + PickyHubTheme.Layout.defaultWindowSize.height / 2 + 172))
    }
    /// Step 3's scroll, in points, with the same camera as steps 1 and 2. The frame then shows about 700 pt of the page, too
    /// little for both a connected card's header and Gmail's Set Up (about 900 pt apart), so the page is scrolled until Set
    /// Up shows and the frame's top edge falls where neither column has a line of text: in Korean just above the example
    /// boxes, so their top edges show; in English, where no such line exists while an example and Set Up both show, between
    /// Notion's second example and the text of Google's second. Measured on a full-height render (the English cards wrap
    /// longer).
    static var connectScroll: CGFloat { StageLang.isEnglish ? 441 : 345 }
    /// The pointer moves up with the page: Google's first example in Korean; in English its second, the first one that is
    /// fully in view. It rests on the example's box right of its text, so the request stays readable.
    static var connectDoneClip: GuideClip {
        connectScene("ix-hub-on", pointer: StageLang.isEnglish ? CGPoint(x: 1218, y: 556 - connectScroll) : CGPoint(x: 1192, y: 462 - connectScroll))
    }
}
