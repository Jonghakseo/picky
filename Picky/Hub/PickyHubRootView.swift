//
//  PickyHubRootView.swift
//  Picky
//
//  Window content: sidebar + retained page host. Pages mount on first visit
//  and then stay alive, preserving transient state without constructing every
//  Hub page during window focus. Page-owned scroll views reset on tab selection.
//

import Combine
import SwiftUI

struct PickyHubRootView: View {
    let dependencies: PickyHubDependencies
    @ObservedObject private var navigator: PickyHubNavigator
    @ObservedObject private var modalHost: PickyHubModalHost
    @ObservedObject private var settingsViewModel: PickySettingsViewModel
    @ObservedObject private var identity: PickyMainAgentIdentityStore
    /// The quit button's Restart also follows this run's background Host state (a fallback, approval), not only the settings.
    @ObservedObject private var backgroundHost: PickyBackgroundHostController
    @StateObject private var pageMountLifecycle: PickyHubPageMountLifecycle
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @FocusState private var focusedSidebarControl: String?
    let dockDisplayIDProvider: () -> CGDirectDisplayID?

    init(dependencies: PickyHubDependencies, dockDisplayIDProvider: @escaping () -> CGDirectDisplayID?) {
        self.dependencies = dependencies
        self.dockDisplayIDProvider = dockDisplayIDProvider
        _navigator = ObservedObject(wrappedValue: dependencies.navigator)
        _modalHost = ObservedObject(wrappedValue: dependencies.modalHost)
        _settingsViewModel = ObservedObject(wrappedValue: dependencies.settingsViewModel)
        _identity = ObservedObject(wrappedValue: dependencies.mainAgentIdentity)
        _backgroundHost = ObservedObject(wrappedValue: dependencies.backgroundHost)
        _pageMountLifecycle = StateObject(
            wrappedValue: PickyHubPageMountLifecycle(initialPage: dependencies.navigator.selectedPage)
        )
    }

    private var restartRequirement: PickyRestartRequirement {
        PickyRestartSettingsSnapshotStore.requirement(for: settingsViewModel.settings)
    }

    var body: some View {
        Group {
            if let onboarding = dependencies.onboarding,
               let coordinator = dependencies.onboardingCoordinator {
                PickyHubOnboardingShell(
                    store: onboarding,
                    coordinator: coordinator,
                    dependencies: dependencies
                ) { workspace }
            } else {
                workspace
            }
        }
        .frame(minWidth: PickyHubTheme.Layout.minimumWindowSize.width, minHeight: PickyHubTheme.Layout.minimumWindowSize.height)
        .background(PickyHubTheme.Colors.canvas)
        .environmentObject(navigator)
        .environmentObject(modalHost)
        .environment(\.pickyHubTypographyEnabled, true)
        .environment(\.pickySubtleMenuPalette, .hub)
        .environment(\.pickyMainAgentName, identity.displayName)
        // macOS approval in System Settings changes the background Host's state, and with it the Restart button.
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
            backgroundHost.refresh()
        }
    }

    private var workspace: some View {
        PickyHubModalOverlay(host: modalHost) {
            HStack(spacing: 0) {
                PickyHubSidebarView(
                    navigator: navigator,
                    inbox: dependencies.inbox,
                    meetings: dependencies.meetings,
                    remoteLock: dependencies.remoteAccess?.lockState ?? PickyRemoteLockState.none,
                    restartRequirement: restartRequirement,
                    backgroundHost: dependencies.backgroundHost,
                    dockDisplayIDProvider: dockDisplayIDProvider,
                    focusedControl: $focusedSidebarControl,
                    onFeedbackTapped: presentFeedback
                )

                GeometryReader { viewport in
                    PickyHubRetainedPageHost(
                        lifecycle: pageMountLifecycle,
                        selectedPage: navigator.selectedPage,
                        fadesInSelectedPage: !reduceMotion
                    ) { page in
                        pageView(page)
                            .frame(width: viewport.size.width, height: viewport.size.height, alignment: .topLeading)
                    }
                    .environment(\.pickyHubContentWidth, PickyHubGridPolicy.contentWidth(forViewportWidth: viewport.size.width))
                    .frame(width: viewport.size.width, height: viewport.size.height, alignment: .topLeading)
                }
                .background(PickyHubTheme.Colors.canvas)
            }
        }
        .frame(
            minWidth: PickyHubTheme.Layout.minimumWindowSize.width,
            minHeight: PickyHubTheme.Layout.minimumWindowSize.height
        )
        .background(PickyHubTheme.Colors.canvas)
        .environmentObject(navigator)
        .environmentObject(modalHost)
        .environmentObject(dependencies.statisticsStore)
        .environmentObject(dependencies.pluginCatalog)
        .environment(\.pickyHubTextSelectionEnabled, true)
        .environment(\.pickyHubTypographyEnabled, true)
        .environment(\.pickySubtleMenuPalette, .hub)
        .task(id: navigator.shouldRefreshStatistics) {
            guard navigator.shouldRefreshStatistics else { return }
            while !Task.isCancelled {
                dependencies.statisticsStore.refreshIfNeeded()
                do { try await Task.sleep(for: .seconds(30)) }
                catch { return }
            }
        }
    }

    @ViewBuilder
    private func pageView(_ page: PickyHubPage) -> some View {
        switch page {
        case .dashboard:
            PickyHubDashboardPage(dependencies: dependencies)
        case .statistics:
            PickyHubStatisticsPage(dependencies: dependencies)
        case .guides:
            PickyHubGuidesPage(dependencies: dependencies)
        case .calendar:
            PickyHubCalendarPage(dependencies: dependencies)
        case .plugins:
            PickyHubPluginsPage(dependencies: dependencies)
        case .integrations:
            PickyHubIntegrationsPage(dependencies: dependencies)
        case .vault:
            PickyHubVaultPage(dependencies: dependencies)
        case .memory:
            PickyHubMemoryPage(dependencies: dependencies)
        case .conversation:
            PickyHubConversationPage(dependencies: dependencies)
        case .inbox:
            PickyHubInboxPage(dependencies: dependencies)
        case .meetings:
            PickyHubMeetingsPage(dependencies: dependencies)
        case .remote:
            PickyHubRemotePage(dependencies: dependencies)
        case .settings:
            PickyHubSettingsPage(dependencies: dependencies)
        }
    }

    private func presentFeedback() {
        modalHost.present(
            width: 480,
            accessibilityLabel: L10n.t("settings.section.feedback.title"),
            onDismiss: { focusedSidebarControl = "feedback" }
        ) {
            PickyHubFeedbackDialog()
        }
    }
}

/// Feedback form and the list of submitted feedback, wrapped in the hub dialog chrome.
struct PickyHubFeedbackDialog: View {
    enum Tab {
        case write
        case sent
    }

    @ObservedObject var outbox: PickyFeedbackOutboxCenter = .shared
    @State var tab: Tab = .write
    @StateObject private var draft = CompanionPanelFeedbackView.Draft()
    /// The entry the sent feedback tab scrolls to when the notice's link opened it.
    @State private var attentionID: UUID?
    @EnvironmentObject private var modalHost: PickyHubModalHost

    var body: some View {
        let presentationID = modalHost.presentationID

        VStack(alignment: .leading, spacing: PickyHubTheme.Spacing.field) {
            PickyHubModalHeader(
                title: L10n.t("settings.section.feedback.title"),
                onClose: { modalHost.dismiss() }
            )
            HStack(spacing: DS.Spacing.space1) {
                PickyHubTabButton(title: L10n.t("feedback.tab.write"), isSelected: tab == .write) { tab = .write }
                PickyHubTabButton(title: L10n.t("feedback.tab.sent"), isSelected: tab == .sent) {
                    attentionID = nil
                    tab = .sent
                }
            }
            .accessibilityElement(children: .contain)
            switch tab {
            case .write:
                if outbox.needsAttentionCount > 0 {
                    PickyHubInlineStatus(
                        tone: .warning,
                        message: L10n.t("feedback.attention.message", Int64(outbox.needsAttentionCount)),
                        actionTitle: "feedback.attention.action"
                    ) {
                        attentionID = PickyFeedbackHistoryEntry
                            .entries(outbox: outbox.items, sent: outbox.sent)
                            .first { $0.needsAttention }?.id
                        tab = .sent
                    }
                }
                CompanionPanelFeedbackView(
                    draft: draft,
                    outbox: outbox,
                    onSubmitted: {
                        // Copying attachments takes a while; leave the dialog
                        // open for a user who moved on to the list meanwhile.
                        if tab == .write { modalHost.dismiss(ifPresenting: presentationID) }
                    },
                    // The failure notice and the kept draft are on the write tab only.
                    onStoreFailed: { tab = .write }
                )
            case .sent:
                PickyFeedbackHistoryView(outbox: outbox, scrollTargetID: attentionID)
            }
        }
        .padding(PickyHubTheme.Spacing.cardInset)
    }
}
