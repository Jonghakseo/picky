//
//  PickyHubConnectorsPresentation.swift
//  Picky
//
//  What a service card shows for one connector: its state label, the status
//  line under it, and the buttons. Pure, so the states can be checked without
//  rendering. Every state keeps an icon and words, so none relies on color.
//

import Foundation

extension PickyConnectorID {
    /// Product names are not translated.
    var title: String {
        switch self {
        case .notion: "Notion"
        case .google: "Google Workspace"
        }
    }

    var monogram: String {
        switch self {
        case .notion: "N"
        case .google: "G"
        }
    }

    var summary: String {
        switch self {
        case .notion: L10n.t("hub.connectors.notion.summary")
        case .google: L10n.t("hub.connectors.google.summary")
        }
    }

    var meta: String {
        switch self {
        case .notion: L10n.t("hub.connectors.notion.meta")
        case .google: L10n.t("hub.connectors.google.meta")
        }
    }
}

extension PickyGoogleService {
    var title: String { L10n.t("hub.connectors.google.service.\(rawValue)") }
    var detail: String { L10n.t("hub.connectors.google.service.\(rawValue).detail") }

    /// The Google tools each service enables. Mirrors `agentd/src/features/connectors/google-tools.ts`
    /// (listed in `docs/connectors.md`); the list is only shown to the user.
    var toolNames: [String] {
        switch self {
        case .calendar: ["google_calendar_list_calendars", "google_calendar_list_events", "google_calendar_create_event", "google_calendar_update_event"]
        case .docs: ["google_docs_read", "google_docs_append_text", "google_sheets_read_range", "google_sheets_update_range"]
        case .drive: ["google_drive_create_file", "google_drive_list_app_files"]
        case .gmail: ["google_gmail_search", "google_gmail_read_thread", "google_gmail_create_draft"]
        }
    }
}

struct PickyConnectorCardPresentation: Equatable {
    enum Action: Equatable {
        case connect
        case reconnect
        case requestAgain
        case cancel
        case viewTools
        case changeServices
        case disconnect
    }

    struct StateLabel: Equatable {
        enum Tone: Equatable { case success, warning, neutral }
        let systemImage: String
        let text: String
        /// Read by VoiceOver in place of `text` when the visible text is only a detail such as the account.
        let accessibilityText: String
        let tone: Tone
    }

    struct StatusLine: Equatable {
        let tone: PickyHubInlineStatusTone
        let message: String
    }

    let stateLabel: StateLabel?
    let statusLine: StatusLine?
    let actions: [Action]
    /// A connect is waiting for the browser; the connect button shows progress and cancel appears.
    let isConnecting: Bool
    /// False when the connector cannot be connected in this build. The action stays visible but inert.
    let actionsEnabled: Bool
    /// Google: the services to show as badges.
    let services: [PickyGoogleService]
    /// Google with Gmail allowed: whether Picky asks before each Gmail action. Nil hides the switch.
    var gmailConfirmation: Bool?

    /// `isConnecting` is true while this app waits for a connect, even before the daemon lists `connecting`.
    /// `isBusy` is true while a disconnect runs. `feedbackError` is the last operation's failure.
    static func make(
        _ status: PickyConnectorStatus,
        isConnecting: Bool,
        isBusy: Bool = false,
        feedbackError: String? = nil
    ) -> PickyConnectorCardPresentation {
        let connecting = isConnecting || status.state == .connecting
        let feedback = feedbackError.map { StatusLine(tone: .error, message: $0) }

        if connecting {
            return PickyConnectorCardPresentation(
                stateLabel: StateLabel(
                    systemImage: "arrow.triangle.2.circlepath",
                    text: L10n.t("hub.mcp.state.connecting"),
                    accessibilityText: L10n.t("hub.mcp.state.connecting"),
                    tone: .neutral
                ),
                statusLine: StatusLine(tone: .neutral, message: L10n.t("hub.mcp.signingIn")),
                actions: [.connect, .cancel],
                isConnecting: true,
                actionsEnabled: true,
                services: []
            )
        }

        switch status.state {
        case .connected, .partial:
            let connectedLabel = connectedLabel(status)
            let missing = status.state == .partial ? missingServices(status) : []
            let partialLine = missing.isEmpty ? nil : StatusLine(
                tone: .warning,
                message: L10n.t("hub.connectors.status.partial", missing.map(\.title).joined(separator: ", "))
            )
            var actions: [Action]
            if status.state == .partial {
                actions = [.requestAgain, .disconnect]
            } else {
                actions = [.viewTools]
                if status.id == .google { actions.append(.changeServices) }
                actions.append(.disconnect)
            }
            return PickyConnectorCardPresentation(
                stateLabel: connectedLabel,
                statusLine: feedback ?? partialLine,
                actions: actions,
                isConnecting: false,
                actionsEnabled: !isBusy,
                services: status.id == .google ? status.granted : [],
                gmailConfirmation: status.id == .google && status.granted.contains(.gmail) ? (status.confirmGmail ?? true) : nil
            )
        case .needsReauth:
            return PickyConnectorCardPresentation(
                stateLabel: StateLabel(
                    systemImage: "person.badge.key",
                    text: L10n.t("hub.connectors.state.needsReauth"),
                    accessibilityText: L10n.t("hub.connectors.state.needsReauth"),
                    tone: .warning
                ),
                statusLine: feedback ?? StatusLine(tone: .warning, message: needsReauthMessage(status)),
                actions: [.reconnect, .disconnect],
                isConnecting: false,
                actionsEnabled: !isBusy,
                services: []
            )
        case .unavailable:
            return PickyConnectorCardPresentation(
                stateLabel: nil,
                statusLine: StatusLine(tone: .warning, message: unavailableMessage(status.reason)),
                actions: [.connect],
                isConnecting: false,
                actionsEnabled: false,
                services: []
            )
        case .disconnected, .connecting:
            let line = feedback ?? status.error.map { StatusLine(tone: .error, message: $0) }
            return PickyConnectorCardPresentation(
                stateLabel: nil,
                statusLine: line,
                actions: [.connect],
                isConnecting: false,
                actionsEnabled: !isBusy,
                services: []
            )
        }
    }

    /// The services asked for in the last connect that the user did not allow.
    private static func missingServices(_ status: PickyConnectorStatus) -> [PickyGoogleService] {
        let granted = Set(status.granted)
        return status.requested.filter { !granted.contains($0) }
    }

    private static func connectedLabel(_ status: PickyConnectorStatus) -> StateLabel {
        let connected = L10n.t("hub.connectors.state.connected")
        switch status.id {
        case .google:
            guard let account = status.account, !account.isEmpty else {
                return StateLabel(systemImage: "checkmark.circle.fill", text: connected, accessibilityText: connected, tone: .success)
            }
            return StateLabel(
                systemImage: "checkmark.circle.fill",
                text: account,
                accessibilityText: L10n.t("hub.connectors.state.connected.account", account),
                tone: .success
            )
        case .notion:
            let text = status.toolCount.map { L10n.t("hub.mcp.state.connected", Int64($0)) } ?? connected
            return StateLabel(systemImage: "checkmark.circle.fill", text: text, accessibilityText: text, tone: .success)
        }
    }

    private static func needsReauthMessage(_ status: PickyConnectorStatus) -> String {
        status.needsReauthChangedServices
            ? L10n.t("hub.connectors.status.needsReauth.servicesChanged")
            : L10n.t("hub.connectors.status.needsReauth", status.id.title)
    }

    private static func unavailableMessage(_ reason: PickyConnectorUnavailableReason?) -> String {
        switch reason {
        case .clientNotConfigured: L10n.t("hub.connectors.status.unavailable.client")
        case .secretStoreUnavailable: L10n.t("hub.connectors.status.unavailable.secretStore")
        case nil: L10n.t("hub.connectors.status.unavailable.generic")
        }
    }
}
