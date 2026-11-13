//
//  PickyHubPage.swift
//  Picky
//
//  The top-level destinations of the Picky hub window. Raw values stay
//  English so persisted selection and debug logs never depend on translation.
//

import Foundation
import SwiftUI

enum PickyHubPage: String, CaseIterable, Identifiable, Codable {
    // Declaration order is the sidebar order. The conversation leads because it
    // is where a first request, its answer and a handed-off Pickle all show up.
    case conversation
    case inbox
    case meetings
    case dashboard
    case quickStart
    case guides
    case statistics
    case plugins
    case integrations
    case vault
    case memory
    case calendar
    case remote
    case settings

    var id: String { rawValue }

    /// The rows of the sidebar list. The dashboard has no row: the wordmark
    /// at the top of the sidebar opens it.
    static var sidebarPages: [PickyHubPage] { allCases.filter { $0 != .dashboard } }

    var titleKey: PickyL10nKey {
        switch self {
        case .dashboard: "hub.nav.dashboard"
        case .statistics: "hub.nav.statistics"
        case .guides: "hub.nav.guides"
        case .quickStart: "hub.nav.quickStart"
        case .calendar: "hub.nav.calendar"
        case .plugins: "hub.nav.plugins"
        case .integrations: "hub.nav.integrations"
        case .vault: "hub.nav.vault"
        case .memory: "hub.nav.memory"
        case .conversation: "hub.nav.conversation"
        case .inbox: "hub.nav.inbox"
        case .meetings: "hub.nav.meetings"
        case .remote: "hub.nav.remote"
        case .settings: "hub.nav.settings"
        }
    }

    var title: String {
        switch self {
        case .dashboard: L10n.t("hub.nav.dashboard")
        case .statistics: L10n.t("hub.nav.statistics")
        case .guides: L10n.t("hub.nav.guides")
        case .quickStart: L10n.t("hub.nav.quickStart")
        case .calendar: L10n.t("hub.nav.calendar")
        case .plugins: L10n.t("hub.nav.plugins")
        case .integrations: L10n.t("hub.nav.integrations")
        case .vault: L10n.t("hub.nav.vault")
        case .memory: L10n.t("hub.nav.memory")
        case .conversation: L10n.t("hub.nav.conversation")
        case .inbox: L10n.t("hub.nav.inbox")
        case .meetings: L10n.t("hub.nav.meetings")
        case .remote: L10n.t("hub.nav.remote")
        case .settings: L10n.t("hub.nav.settings")
        }
    }

    /// SF Symbol standing in for the lucide glyphs used by the mockup.
    var systemImage: String {
        switch self {
        case .dashboard: "square.grid.2x2"
        case .statistics: "chart.line.uptrend.xyaxis"
        case .guides: "book"
        case .quickStart: "bolt"
        case .calendar: "calendar"
        case .plugins: "powerplug"
        case .integrations: "point.3.connected.trianglepath.dotted"
        case .vault: "key.horizontal"
        case .memory: "brain"
        case .conversation: "bubble.left"
        case .inbox: "envelope"
        case .meetings: "waveform"
        case .remote: "iphone.radiowaves.left.and.right"
        case .settings: "slider.horizontal.3"
        }
    }

    /// Path component used by `picky://hub/<page>` deep links.
    static func fromDeepLinkPath(_ path: String) -> PickyHubPage? {
        switch path.lowercased() {
        case "dashboard", "home", "": .dashboard
        case "statistics", "stats": .statistics
        case "guides", "updates": .guides
        case "quickstart", "quick-start": .quickStart
        case "calendar", "cron": .calendar
        case "plugins", "extensions": .plugins
        case "integrations", "services", "mcp": .integrations
        case "vault", "credentials": .vault
        case "memory", "memories": .memory
        case "conversation", "messages": .conversation
        case "inbox", "mail", "reminders", "reminder": .inbox
        case "meetings", "meeting": .meetings
        case "remote", "remote-access": .remote
        case "settings": .settings
        default: nil
        }
    }
}
