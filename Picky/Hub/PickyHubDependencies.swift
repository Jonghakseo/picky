//
//  PickyHubDependencies.swift
//  Picky
//
//  Everything the hub window needs from the rest of the app, gathered in one
//  value so the window controller and every page share the same instances.
//

import Foundation

@MainActor
struct PickyHubDependencies {
    let companionManager: CompanionManager
    let sessionListViewModel: PickySessionListViewModel
    let settingsViewModel: PickySettingsViewModel
    let settingsStore: PickySettingsStore
    let appearanceStore: PickyAppearanceStore
    let fontScaleStore: PickyAppFontScaleStore
    let hudVisibilityStore: PickyHUDVisibilityStore
    let updaterController: PickyUpdaterController
    let pluginReloadController: PickyPluginReloadController
    let agentClient: any PickyAgentClient
    let navigator: PickyHubNavigator
    let modalHost: PickyHubModalHost
    let statisticsStore: PickyHubStatisticsStore
    /// Shows a Pickle's card in the HUD on the Hub's display, restoring the HUD if it was hidden.
    let presentSessionInHUD: (String) -> Void
    let pluginCatalog: PickyHubPluginCatalogViewModel
    /// Absent under unit tests and whenever the app runs without the remote
    /// hub composed, so the settings section renders its unavailable state.
    let remoteAccess: PickyRemoteAccessController?
    /// Subscription plan limits. Absent under unit tests, which hides the section.
    var usageLimitsStore: PickyUsageLimitsStore? = nil
    /// Primary daemon health. Absent under unit tests, which hides the card.
    var daemonHealthStore: PickyDaemonHealthStore? = nil
    /// Open-at-login switch. Absent under unit tests, which hides it.
    var loginItemController: PickyLoginItemController? = nil
    /// "Keep running after Picky quits" and the quit choices it adds. The default never
    /// touches macOS or a Host (unit tests, renders) and hides the switch.
    var backgroundHost: PickyBackgroundHostController = .inert()
    var onboarding: PickyOnboardingStore? = nil
    var onboardingCoordinator: PickyOnboardingCoordinator? = nil
    var onOpenVoicePractice: (() -> Void)? = nil
    /// Opens the dock's meeting card for a meeting (by id). Absent under unit tests and renders, which hides the page's button.
    var onOpenMeetingCard: ((String) -> Void)? = nil
    /// The recording time of a meeting this app is recording, by id, as the dock and the card read it. Absent under unit tests and
    /// renders; nil for a meeting without a capture here, and the page then counts from its start time.
    var liveElapsed: ((String) -> TimeInterval?)? = nil
    /// The inbox the page, the sidebar, and the menu bar share. The default has no connection (unit tests, renders).
    var inbox = PickyInboxStore(environment: .inert)
    /// The Host's meetings for the Hub page and the transcriber setting. The default has no connection (unit tests, renders).
    var meetings = PickyMeetingStore(environment: .inert)
    /// The calendar events the user keeps in Picky. The default has no connection (unit tests, renders).
    var localCalendar = PickyLocalCalendarStore(environment: .inert)
    /// The Host's Vault (인증 정보) items and waiting uses for the Hub page. The default has no connection and keeps values in memory.
    var vault = PickyVaultStore(environment: .inert)
    /// The Host's GitHub connector state for the Integrations card. The default has no connection (unit tests, renders).
    var github = PickyGithubConnectorStore(environment: .inert)
    /// The pull requests the Host follows, for the card's list of followed PRs. The default has no connection.
    var githubPullRequests = PickyGithubPullRequestStore(environment: .inert)
    /// The GitHub response styles, listed and edited on the card. The same store the PR popover reads; the default has no connection.
    var githubResponseStyles = PickyGithubResponseStyleStore(environment: .inert)
    /// The unsent conversation message. Held here so it survives setup replacing the page.
    let conversationDraft = PickyHubConversationDraftStore()

    var permissions: PickyPermissionMonitor { companionManager.permissions }

    /// The app-owned main-agent name store. Every Hub surface, the quick input
    /// panels and the settings editor read this one instance.
    var mainAgentIdentity: PickyMainAgentIdentityStore { companionManager.mainAgentIdentity }
}

extension PickyHubDependencies {
    /// Shows an example request in the main agent's conversation field for the user to send.
    /// Nothing is sent and no Pickle starts, and words already in the field stay.
    func fillConversation(withExample text: String) {
        conversationDraft.insertExample(text)
        navigator.showConversation()
    }

    /// Opens a Pickle from any Hub page. An archived Pickle returns to the dock
    /// first so the HUD can present it. Only Pickles still on this Mac (open or
    /// archived) can be opened.
    var pickleOpener: PickyPickleOpener {
        let sessions = sessionListViewModel
        let present = presentSessionInHUD
        return PickyPickleOpener(
            canOpen: { id in
                sessions.sessions.contains { $0.id == id } || sessions.archivedSessions.contains { $0.id == id }
            },
            open: { id in
                if sessions.archivedSessions.contains(where: { $0.id == id }) {
                    sessions.unarchive(sessionID: id)
                }
                present(id)
            }
        )
    }
}
