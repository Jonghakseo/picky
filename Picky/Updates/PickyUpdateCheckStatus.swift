//
//  PickyUpdateCheckStatus.swift
//  Picky
//
//  What the update buttons outside the dashboard say about the latest check.
//  Settings shows it beside its button and the Hub sidebar puts it on the
//  button itself, so a check started there reports in the same place instead
//  of only on the dashboard card.
//

import Foundation

enum PickyUpdateCheckStatus: Equatable {
    /// Nothing to report right now; when Sparkle has checked before, say when.
    case lastChecked(Date)
    case checking
    case upToDate
    /// The check itself failed, so no version is known.
    case checkFailed
    /// A known version could not be downloaded or prepared.
    case updateFailed
    case available(version: String)
    case downloading
    case ready(version: String)
    case installing

    enum Tone: Equatable {
        case neutral
        case progress
        case success
        case danger
        case action
    }

    /// Nil when there is nothing to say: no result and no earlier check.
    /// "Later" hides the dashboard card, and the status falls back with it.
    static func make(state: PickyDashboardUpdateState, lastCheckDate: Date?) -> PickyUpdateCheckStatus? {
        switch state.card {
        case nil: return lastCheckDate.map { .lastChecked($0) }
        case .checking: return .checking
        case .upToDate: return .upToDate
        case .failed: return state.version == nil ? .checkFailed : .updateFailed
        case .available: return state.version.map { .available(version: $0) } ?? lastCheckDate.map { .lastChecked($0) }
        case .downloading: return .downloading
        case .ready: return state.version.map { .ready(version: $0) } ?? .installing
        case .installing: return .installing
        }
    }

    var tone: Tone {
        switch self {
        case .lastChecked: .neutral
        case .checking, .downloading, .installing: .progress
        case .upToDate: .success
        case .checkFailed, .updateFailed: .danger
        case .available, .ready: .action
        }
    }

    var isFailure: Bool { tone == .danger }

    /// Text for the Settings row, which has room for the version.
    func settingsText(currentVersion: String, now: Date, locale: Locale, calendar: Calendar = .current) -> String {
        switch self {
        case .lastChecked(let date):
            return L10n.t("hub.updateStatus.lastChecked", Self.checkTime(date, now: now, locale: locale, calendar: calendar))
        case .checking: return L10n.t("hub.dashboard.update.checking.button")
        case .upToDate: return L10n.t("hub.updateStatus.upToDate", currentVersion)
        case .checkFailed: return L10n.t("hub.updateStatus.checkFailed")
        case .updateFailed: return L10n.t("hub.dashboard.update.failed.title")
        case .available(let version): return L10n.t("hub.updateStatus.available", version)
        case .downloading: return L10n.t("hub.dashboard.update.downloading.button")
        case .ready(let version): return L10n.t("hub.dashboard.update.ready.title", version)
        case .installing: return L10n.t("hub.dashboard.update.installing")
        }
    }

    /// Key that replaces the narrow sidebar button's label while the result is
    /// worth reporting, or nil to keep the button's own action label.
    var sidebarTitleKey: String? {
        switch self {
        case .checking: "hub.dashboard.update.checking.button"
        case .upToDate: "hub.sidebar.update.upToDate"
        case .checkFailed: "hub.sidebar.update.checkFailed"
        case .updateFailed: "hub.sidebar.update.updateFailed"
        case .lastChecked, .available, .downloading, .ready, .installing: nil
        }
    }

    /// Time only for today, date and time otherwise.
    static func checkTime(_ date: Date, now: Date, locale: Locale, calendar: Calendar = .current) -> String {
        let style = calendar.isDate(date, inSameDayAs: now)
            ? Date.FormatStyle(date: .omitted, time: .shortened, locale: locale, calendar: calendar, timeZone: calendar.timeZone)
            : Date.FormatStyle(date: .abbreviated, time: .shortened, locale: locale, calendar: calendar, timeZone: calendar.timeZone)
        return date.formatted(style)
    }
}
