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

    /// Official brand mark in the asset catalog, drawn on a light tile.
    var logoAssetName: String {
        switch self {
        case .notion: "notion-logo"
        case .google: "google-logo"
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

/// A request a user can try once a service is connected. The catalog is fixed copy; which
/// Google examples show depends on the items the user allowed, so a card never suggests
/// something the sign-in cannot do.
struct PickyConnectorExample: Equatable, Identifiable {
    let key: String
    /// Google items the request needs. Empty for Notion.
    let requires: Set<PickyGoogleService>

    var id: String { key }
    var text: String { L10n.t(key) }

    static let notion: [PickyConnectorExample] = [
        .init(key: "hub.connectors.example.notion.meetingTasks", requires: []),
        .init(key: "hub.connectors.example.notion.newPage", requires: []),
    ]

    /// In order of preference: the first two the allowed items can serve are shown.
    static let google: [PickyConnectorExample] = [
        .init(key: "hub.connectors.example.google.calendarDocs", requires: [.calendar, .docs]),
        .init(key: "hub.connectors.example.google.sheetReport", requires: [.docs]),
        .init(key: "hub.connectors.example.google.freeTime", requires: [.calendar]),
        .init(key: "hub.connectors.example.google.createEvent", requires: [.calendar]),
        .init(key: "hub.connectors.example.google.gmailReplies", requires: [.gmail]),
        .init(key: "hub.connectors.example.google.driveSave", requires: [.drive]),
    ]

    static let maximumShown = 2

    /// `allowed` is nil before anything is allowed: the first two show, as a preview of the full sign-in.
    static func shown(for id: PickyConnectorID, allowed: [PickyGoogleService]?) -> [PickyConnectorExample] {
        switch id {
        case .notion:
            return Array(notion.prefix(maximumShown))
        case .google:
            guard let allowed else { return Array(google.prefix(maximumShown)) }
            let granted = Set(allowed)
            return Array(google.filter { $0.requires.isSubset(of: granted) }.prefix(maximumShown))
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
    /// Example requests under the summary. Nil when the connector cannot be connected here.
    var examples: Examples?

    struct Examples: Equatable {
        enum Availability: Equatable {
            /// Connected: pressing a row fills the conversation field.
            case usable
            /// Not connected: the rows only explain what connecting adds. They cannot be pressed.
            case afterConnecting
            /// The sign-in expired: the same, but the words say "reconnect".
            case afterReconnecting
        }

        let availability: Availability
        let prompts: [PickyConnectorExample]

        var isPressable: Bool { availability == .usable }
    }

    /// `isConnecting` is true while this app waits for a connect, even before the daemon lists `connecting`.
    /// `isBusy` is true while a disconnect runs. `feedbackError` is the last operation's failure.
    static func make(
        _ status: PickyConnectorStatus,
        isConnecting: Bool,
        isBusy: Bool = false,
        feedbackError: String? = nil
    ) -> PickyConnectorCardPresentation {
        var presentation = makeCard(status, isConnecting: isConnecting, isBusy: isBusy, feedbackError: feedbackError)
        presentation.examples = examples(for: status, isConnecting: presentation.isConnecting)
        return presentation
    }

    /// Pressable only while the sign-in is live. Google's rows follow the items allowed right now.
    private static func examples(for status: PickyConnectorStatus, isConnecting: Bool) -> Examples? {
        if isConnecting {
            return Examples(availability: .afterConnecting, prompts: PickyConnectorExample.shown(for: status.id, allowed: nil))
        }
        switch status.state {
        case .connected, .partial:
            let prompts = PickyConnectorExample.shown(for: status.id, allowed: status.id == .google ? status.granted : nil)
            return prompts.isEmpty ? nil : Examples(availability: .usable, prompts: prompts)
        case .needsReauth:
            return Examples(availability: .afterReconnecting, prompts: PickyConnectorExample.shown(for: status.id, allowed: nil))
        case .disconnected, .connecting:
            return Examples(availability: .afterConnecting, prompts: PickyConnectorExample.shown(for: status.id, allowed: nil))
        case .unavailable:
            return nil
        }
    }

    private static func makeCard(
        _ status: PickyConnectorStatus,
        isConnecting: Bool,
        isBusy: Bool,
        feedbackError: String?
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
