//
//  PickyHubPickleCardStore.swift
//  Picky
//
//  One Pickle card's state and actions. It watches the session projection and
//  republishes only when what the card shows changes, so a streaming Pickle
//  does not re-render the conversation on every token. Notification changes go
//  through the same session command the dock uses; the card shows the answer
//  the projection gives back, never a guess. Turning notifications on first
//  asks macOS for permission, because the session switch alone cannot make a
//  banner appear.
//

import AppKit
import Combine
import Foundation

/// The system effects a card can cause, injectable so tests observe them.
struct PickyHubPickleSystemActions {
    var openFile: (URL) -> Void
    var revealFile: (URL) -> Void
    var openURL: (URL) -> Void

    static let live = PickyHubPickleSystemActions(
        openFile: { NSWorkspace.shared.open($0) },
        revealFile: { NSWorkspace.shared.activateFileViewerSelecting([$0]) },
        openURL: { NSWorkspace.shared.open($0) }
    )
}

@MainActor
final class PickyHubPickleCardStore: ObservableObject {
    @Published private(set) var model: PickyHubPickleCardModel
    @Published private(set) var isChangingNotification = false
    @Published private(set) var actionError: String?
    /// macOS refuses Picky's notifications, so the switch cannot deliver anything.
    /// Set by a refused "turn on", or by reading a refusal while the switch is on.
    @Published private(set) var isNotificationBlockedBySystem = false

    private let sessionID: String
    private let fallbackTitle: String
    private let sessions: PickySessionListViewModel
    private let opener: PickyPickleOpener
    private let system: PickyHubPickleSystemActions
    private let notificationAuthorization: PickyHubNotificationAuthorization
    private let fileManager: FileManager
    private var cancellable: AnyCancellable?

    init(
        sessionID: String,
        fallbackTitle: String,
        sessions: PickySessionListViewModel,
        opener: PickyPickleOpener,
        system: PickyHubPickleSystemActions = .live,
        notificationAuthorization: PickyHubNotificationAuthorization = .live,
        fileManager: FileManager = .default
    ) {
        self.sessionID = sessionID
        self.fallbackTitle = fallbackTitle
        self.sessions = sessions
        self.opener = opener
        self.system = system
        self.notificationAuthorization = notificationAuthorization
        self.fileManager = fileManager
        model = PickyHubPickleCardModel.make(
            sessionID: sessionID,
            fallbackTitle: fallbackTitle,
            card: sessions.card(sessionID: sessionID),
            fileManager: fileManager
        )
        // The publishers fire before their property changes, so read the
        // emitted arrays, not the view model. A session moving between the
        // active and archived lists resolves to the same card either way.
        cancellable = Publishers.CombineLatest(sessions.$sessions, sessions.$archivedSessions)
            .map { [sessionID] active, archived in
                active.first { $0.id == sessionID } ?? archived.first { $0.id == sessionID }
            }
            .sink { [weak self] card in self?.apply(card: card) }
    }

    private func apply(card: PickySessionCard?) {
        let next = PickyHubPickleCardModel.make(
            sessionID: sessionID,
            fallbackTitle: fallbackTitle,
            card: card,
            fileManager: fileManager
        )
        if next != model { model = next }
    }

    func dismissError() {
        actionError = nil
    }

    func openTask() {
        guard model.canOpenTask else { return }
        opener.open(sessionID)
    }

    func openResult() async {
        guard let target = model.result else { return }
        actionError = nil
        switch target {
        case let .file(title, url):
            guard fileManager.fileExists(atPath: url.path) else {
                actionError = L10n.t("hub.pickleCard.error.fileMissing", title)
                return
            }
            if PickyHubPickleResultPolicy.opensInDefaultApp(url) {
                system.openFile(url)
            } else {
                system.revealFile(url)
            }
        case let .link(_, url):
            guard PickyHubPickleResultPolicy.isWebURL(url) else { return }
            system.openURL(url)
        case .report:
            do {
                try await sessions.openLatestAgentResponseReport(sessionID: sessionID)
            } catch {
                actionError = L10n.t("hub.pickleCard.error.report", error.localizedDescription)
            }
        }
    }

    func setMacOSNotification(_ enabled: Bool) async {
        guard model.allowsNotificationChange, !isChangingNotification else { return }
        isChangingNotification = true
        actionError = nil
        defer { isChangingNotification = false }
        if enabled {
            // Only an explicit "turn on" may prompt. A refusal leaves the choice
            // off: a switch that is on but cannot notify would promise too much.
            guard await systemAllowsNotifications() else {
                isNotificationBlockedBySystem = true
                return
            }
        }
        do {
            try await sessions.setNotifyMacOSOnCompletion(sessionID: sessionID, enabled: enabled)
            isNotificationBlockedBySystem = false
        } catch {
            actionError = L10n.t("hub.pickleCard.error.notification", error.localizedDescription)
        }
    }

    /// Reads, without prompting, whether macOS will show the notification a
    /// switched-on card promises. Call it when the card appears and when the app
    /// returns from System Settings.
    func refreshNotificationAuthorization() async {
        let status = await notificationAuthorization.currentStatus()
        if status == .allowed {
            isNotificationBlockedBySystem = false
        } else if model.notifiesMacOSOnCompletion && model.phase.canStillComplete {
            // `notDetermined` is not blocked: delivery asks when it first needs to.
            isNotificationBlockedBySystem = status == .denied
        }
    }

    func openNotificationSettings() {
        notificationAuthorization.openSystemSettings()
    }

    private func systemAllowsNotifications() async -> Bool {
        var status = await notificationAuthorization.currentStatus()
        if status == .notDetermined {
            status = await notificationAuthorization.requestAuthorization()
        }
        return status == .allowed
    }
}
