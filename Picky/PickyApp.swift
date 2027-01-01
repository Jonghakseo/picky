//
//  PickyApp.swift
//  Picky
//
//  Menu bar companion app. Opening Hub temporarily gives Picky a Dock icon
//  and regular app activation; closing Hub returns to menu bar-only operation.
//

import AppKit
import Combine
import UserNotifications

@main
enum PickyApp {
    @MainActor
    private static var delegate: CompanionAppDelegate?

    @MainActor
    static func main() {
        PickyRuntimeEnvironment.resetUnitTestUserDefaults()
        let app = NSApplication.shared
        if PickyRuntimeEnvironment.isRunningUnitTests && !PickyRuntimeEnvironment.runsPrePushUIEffectTests {
            // Offscreen tests need AppKit, not permission to activate on the
            // developer's desktop. Set this before the application run loop.
            app.setActivationPolicy(.prohibited)
        }
        let delegate = CompanionAppDelegate()
        Self.delegate = delegate
        app.delegate = delegate
        app.run()
    }
}

/// Manages the companion lifecycle: creates the status item + hub window and
/// starts the companion voice pipeline on launch.
@MainActor
final class CompanionAppDelegate: NSObject, NSApplicationDelegate {
    private var statusItemController: PickyStatusItemController?
    /// Mirrors the settings the primary daemon owns into `settingsStore` (docs/multi-platform-plan.md 5.3).
    private var coreSettingsMirror: PickyCoreSettingsMirror?
    private var coreSettingsMirrorTask: Task<Void, Never>?
    private var hubWindowController: PickyHubWindowController?
    private let settingsStore = PickySettingsStore()
    /// Captured before anything can write settings: no settings file means this is
    /// the first launch of a new install, the only time open-at-login defaults on.
    private let isFreshInstall: Bool
    private lazy var loginItemController = PickyLoginItemController(settingsStore: settingsStore)
    /// "Keep running after Picky quits": the Host's LaunchAgent and the quit choices it adds.
    private lazy var backgroundHostController = PickyBackgroundHostController(
        isEnabled: settingsStore.load().backgroundHost.enabled,
        saveEnabled: { [weak self] enabled in
            // Through the Hub's view model, so the restart requirement sees the change at once.
            guard let viewModel = self?.hubSettingsViewModel else { return }
            viewModel.settings.backgroundHost.enabled = enabled
            viewModel.save()
        },
        availability: .resolve(
            bundleIdentifier: Bundle.main.bundleIdentifier,
            bundleURL: Bundle.main.bundleURL,
            environment: ProcessInfo.processInfo.environment
        )
    )
    private lazy var onboardingStore = PickyOnboardingStore(settingsStore: settingsStore)
    private lazy var onboardingCoordinator = PickyOnboardingCoordinator(
        store: onboardingStore,
        companion: companionManager,
        settingsStore: settingsStore,
        navigator: hubNavigator
    )
    private lazy var settingsPersistence = PickySettingsPersistenceCoordinator.shared(for: settingsStore)
    private let settingsTerminationDrain = PickySettingsTerminationDrain()
    private lazy var settingsMutationCoordinator = PickySettingsMutationCoordinator(
        store: settingsStore,
        persistence: settingsPersistence
    )
    private lazy var notificationPreferencesStore = PickyNotificationPreferencesStore(settingsStore: settingsStore)
    private lazy var mainAgentIdentity = PickyMainAgentIdentityStore(
        settingsStore: settingsStore,
        persistence: settingsPersistence,
        sendName: { [weak self] name in
            guard let self else { return PickyAgentClientRouterError.routerUnavailable }
            do {
                if let rejection = try await self.hudAgentClientRouter.sendAwaitingError(
                    PickyCommandEnvelope(type: .setMainAgentDisplayName, mainAgentDisplayName: name),
                    timeout: 15.0,
                    requireAcknowledgement: true
                ) {
                    return PickyAgentClientRouterError.bridgeCommandRejected(rejection.message)
                }
                return nil
            } catch {
                return error
            }
        }
    )
    private var settingsSaveObserver: NSObjectProtocol?
    private var localeChangeObserver: NSObjectProtocol?
    /// Single bounded snapshot used to distinguish the prior crash/force-quit
    /// from a clean app termination after the next launch.
    private lazy var lifecycleDiagnosticsStore = PickyLifecycleDiagnosticsStore(
        logsDirectory: PickyAppSupport.defaultRoot().appendingPathComponent("Logs", isDirectory: true)
    )
    /// Watches the main thread for spin (TextKit race, runaway SwiftUI body
    /// updates, etc.). When the UI stops responding for several seconds, the
    /// watchdog captures a `sample` snapshot and spawns the alert helper so
    /// the user can recover without force-quitting. Owned here so the
    /// observer + helper lifecycle matches the app's.
    private var mainThreadWatchdog: PickyMainThreadWatchdog?
    private var mainThreadWatchdogResponder: PickyWatchdogResponder?
    private var mainThreadStackSampler: PickyMainThreadStackSampler?
    private var mainThreadWatchdogWorkspaceObservers: [NSObjectProtocol] = []
    private var mainThreadWatchdogDistributedObservers: [NSObjectProtocol] = []
    private let mainThreadWatchdogNotificationQueue: OperationQueue = {
        let queue = OperationQueue()
        queue.name = "com.jonghakseo.picky.watchdog.notifications"
        queue.maxConcurrentOperationCount = 1
        queue.qualityOfService = .utility
        return queue
    }()
    /// Single source of truth for the user-selected light/dark mode. Both the menu bar
    /// companion panel and the HUD overlay observe this object so footer icon actions
    /// update the entire UI surface.
    let appearanceStore: PickyAppearanceStore
    /// Single source of truth for whether the HUD dock panels are shown. Hiding the
    /// panels does not stop their shared session/client lifecycle.
    let hudVisibilityStore: PickyHUDVisibilityStore
    /// Single source of truth for the global app font scale (⌘+ / ⌘- / ⌘0).
    /// Injected at every NSPanel hosting root so the HUD, Conversation, Companion,
    /// Settings, and Feedback surfaces all scale together. Detached report and
    /// terminal panels still keep their own per-panel zoom, multiplied on top of
    /// this global scale.
    let fontScaleStore: PickyAppFontScaleStore
    private lazy var daemonConfiguration: PickyAgentDaemonConfiguration = {
        let settings = settingsStore.load().normalizedPaths()
        // Background mode (docs/host-background-mode.md) takes the running Host's own token, so it is decided here, before
        // any client below reads `token`.
        let hostLifetime = backgroundHostController.resolveLaunchMode(settings: settings.backgroundHost)
        return PickyAgentDaemonConfiguration.app(settings: settings).applyingHostLifetime(hostLifetime)
    }()
    private lazy var daemonLauncher: PickyAgentDaemonLauncher = {
        let launcher = PickyAgentDaemonLauncher(configuration: daemonConfiguration)
        let backgroundHost = backgroundHostController
        backgroundHost.connect(launcher)
        PickyRestartSettingsSnapshotStore.backgroundHostNeedsRestart = { [weak backgroundHost] in
            backgroundHost?.needsRestartToRunInBackground ?? false
        }
        // A token file that cannot be written leaves the launcher in appChild whatever the mode said.
        if launcher.hostLifetime == .appChild { backgroundHost.hostFellBackToAppChild() }
        launcher.onContinueAsAppChild = { [weak backgroundHost] in backgroundHost?.hostFellBackToAppChild() }
        // A release wakes the LaunchAgent's Host; a development build starts its own detached.
        if backgroundHost.hostStart == .launchAgent {
            launcher.useLaunchAgent { [weak backgroundHost] in await backgroundHost?.wakeHost() ?? .failed("no controller") }
            // launchd runs the Host from this build's copy outside the bundle (docs/host-version-handover.md).
            let appSupportRoot = launcher.configuration.appSupportRoot
            let appBuildId = launcher.configuration.expectedHostBuildId
            launcher.useRuntimeCopy {
                guard let resources = Bundle.main.resourceURL else { return false }
                let outcome = await PickyHostRuntimeMaintenance.shared.prepare(appSupportRoot: appSupportRoot, bundleResourceURL: resources)
                guard case .ready(let buildId, _, _) = outcome else { return false }
                return buildId == appBuildId
            }
        }
        return launcher
    }()
    /// Daemon restart/failure state for the HUD status panel and the Hub dashboard card.
    private lazy var daemonHealthStore = PickyDaemonHealthStore(launcher: daemonLauncher)
    private lazy var updaterController: PickyUpdaterController = {
        let settings = settingsStore.load()
        let controller = PickyUpdaterController(
            releaseChannel: AppBundleConfiguration.releaseChannel,
            automaticChecksEnabled: settings.updatesAutomaticChecksEnabled
        )
        controller.willRelaunchApplication = { [weak self] in
            // Sparkle is about to swap the .app bundle. Stopping the Host stops every daemon it
            // started (it signals them all and kills what is left after 1.5 s, inside the 2 s the
            // launcher gives it), so their Node processes don't crash on cwd. A background Host on
            // its runtime copy outside the bundle stays and keeps working; the updated app has it
            // retire once its work is done (docs/host-version-handover.md).
            self?.daemonLauncher.stopHostAndWaitForExit()
            self?.lifecycleDiagnosticsStore.markCurrentRunClean(reason: .update)
        }
        controller.confirmReadyUpdateInstall = { [weak self] trigger in
            self?.confirmReadyUpdateInstall(trigger: trigger)
        }
        return controller
    }()
    /// Companion shares the HUD's `PickyAgentClientRouter`. The router
    /// (1) sends session-scoped commands to the right child daemon — the
    /// primary daemon doesn't own external pickle sessions, so a direct
    /// primary-only client would have its steer rejected with
    /// `Unknown session: …` — and (2) exposes a multi-subscriber events
    /// stream so both the HUD viewModel and CompanionManager can listen
    /// to the same daemon traffic without one of them silently missing
    /// updates. Companion no longer holds its own socket.
    ///
    /// `ownsAgentClientLifecycle: false` because the HUD owns the router
    /// (it's the one calling `connect()` / `disconnect()` from
    /// `hudOverlayManager.start()` / `stop()`). If Companion also called
    /// `disconnect()` on `stop()` it would tear the primary socket and
    /// every cached child connection out from under the HUD viewModel.
    private lazy var companionManager = CompanionManager(
        agentClient: hudAgentClientRouter,
        ownsAgentClientLifecycle: false,
        voiceContextCaptureCoordinator: PickyVoiceContextCaptureCoordinator(),
        appearanceStore: appearanceStore,
        fontScaleStore: fontScaleStore,
        mainAgentIdentity: mainAgentIdentity
    )
    private lazy var hudPrimaryAgentClient = WebSocketPickyAgentClient(
        configuration: WebSocketPickyAgentClient.Configuration(
            port: daemonConfiguration.port,
            token: daemonConfiguration.token
        )
    )
    /// The launcher starts the Host, the Host starts the primary and every Pickle child, and this
    /// client is how the app asks it for children. It follows the endpoint the launcher publishes.
    private lazy var hostClient = PickyHostClient(
        configuration: PickyHostClient.Configuration(token: daemonConfiguration.token)
    )
    private var hostEndpointObservation: AnyCancellable?
    private lazy var hudAgentClientRouter = PickyAgentClientRouter(
        primaryClient: hudPrimaryAgentClient,
        childReleaser: PickyHostChildReleaser(client: hostClient),
        supportsSessionProjectionV2: true
    )
    private lazy var hudActualPanelVisibilityStore = PickyHUDActualPanelVisibilityStore()
    /// The Host routes a completion to the main agent and sends this app the macOS banner notice; the app
    /// keeps what only it knows, whether the Pickle's card is open.
    private lazy var completionNotificationCoordinator = PickyCompletionNotificationCoordinator(
        isConversationCardVisible: { [weak self] sessionID in
            self?.hudActualPanelVisibilityStore.isConversationCardVisible(sessionID: sessionID) ?? false
        }
    )
    /// Hoisted out of `hudOverlayManager` so other app-level collaborators can
    /// observe the same session list instance.
    private lazy var hudSessionViewModel = PickySessionListViewModel(
        client: hudAgentClientRouter,
        isConversationCardVisible: { [weak self] sessionID in
            self?.hudActualPanelVisibilityStore.isConversationCardVisible(sessionID: sessionID) ?? false
        },
        notificationPreferencesProvider: notificationPreferencesStore,
        recentPickleFolderStore: PickySettingsRecentPickleFolderStore(settingsStore: settingsStore),
        dockLayoutStore: PickySettingsDockLayoutStore(settingsStore: settingsStore),
        childSessionReleaser: hudAgentClientRouter,
        projectionOwnerReconnector: hudAgentClientRouter,
        forgetReviewDraft: { PickyReviewWindowPresenter.shared.forgetSession(sessionID: $0) }
    )
    /// The Host's inbox (수신함), read from the agent client from the first launch event on. The Hub page, the sidebar
    /// badge, and the menu bar icon draw this one store.
    private lazy var inboxStore = PickyInboxStore(client: hudAgentClientRouter, log: { pickySessionLog($0) })
    /// The Host's meetings (docs/meeting-mode-plan.md), read from the agent client from the first launch event on. The Hub page
    /// and the settings draw this one store; the meeting coordinator sets its worker.
    private lazy var meetingStore = PickyMeetingStore(client: hudAgentClientRouter, log: { pickySessionLog($0) })
    private lazy var localCalendarStore = PickyLocalCalendarStore(client: hudAgentClientRouter) // the calendar events kept in Picky, for the Hub calendar
    /// Records and transcribes for the Host's meetings, and tells it how each step went (docs/meeting-mode-implementation.md, S4).
    /// Created at launch so the Host's capture requests find their worker; the store keeps requests that arrive earlier.
    private lazy var meetingCoordinator = PickyMeetingCoordinator.live(store: meetingStore, log: { pickySessionLog($0) })
    /// The dock's meeting row, the New menu entry, the meeting card, and the hand-off window.
    private var meetingHUDController: PickyMeetingHUDController?
    /// The Host's Vault (인증 정보) items and waiting uses (docs/vault-implementation.md), read from the agent client from the first
    /// launch event on. It is also the one that answers the Host's requests for a token's value from the Keychain, so it exists
    /// before the Hub does. The Hub page and the corner card of a waiting use draw it.
    private lazy var vaultStore = PickyVaultStore(client: hudAgentClientRouter, log: { pickySessionLog($0) }, values: PickyVaultValueStore.shared)
    /// Shows the corner cards of Vault uses that wait out their seconds.
    private var vaultNoticesCancellable: AnyCancellable?
    /// The Host's GitHub connector state (docs/github-connector-plan.md), read from the agent client from the first launch
    /// event on so the Integrations card has it before the page opens.
    private lazy var githubStore = PickyGithubConnectorStore(client: hudAgentClientRouter, log: { pickySessionLog($0) })
    /// The pull requests the Host follows for the Pickles the dock shows (chip, popover, dock dot, Hub card list).
    private lazy var githubPullRequestStore = PickyGithubPullRequestStore(
        client: hudAgentClientRouter,
        log: { pickySessionLog($0) },
        openIntegrations: { _ = PickyDeepLinkDispatcher.shared.handle(PickyDeepLink.integrationsURL) },
        styles: githubResponseStyleStore
    )
    /// The GitHub response styles ("대응 방식"): the Hub card edits them and the PR popover picks from them. It also tells the Host
    /// which language the app shows.
    private lazy var githubResponseStyleStore = PickyGithubResponseStyleStore(client: hudAgentClientRouter, log: { pickySessionLog($0) })
    /// Tells the Host which Pickles the dock shows, so it follows their pull requests.
    private var githubTrackedSessionsCancellable: AnyCancellable?
    private lazy var hudOverlayManager = PickyHUDOverlayManager(
        viewModel: hudSessionViewModel,
        appearanceStore: appearanceStore,
        fontScaleStore: fontScaleStore,
        visibilityStore: hudVisibilityStore,
        actualPanelVisibilityStore: hudActualPanelVisibilityStore,
        settingsStore: settingsStore,
        composerDictation: companionManager.composerDictation
    )
    /// Orders Picky's own always-on-top windows out while a macOS secure
    /// authorization surface (such as App Store download confirmation) is active.
    private let secureSurfaceWindowCoordinator = PickySecureSurfaceWindowCoordinator()
    /// Shared with the plugin manager UI. Subscribes to the agent client for
    /// `pluginsReloaded` broadcasts and exposes a single async `reload()` the
    /// extensions section invokes after install/uninstall.
    private lazy var pluginReloadController = PickyPluginReloadController(client: hudAgentClientRouter)
    /// Subscription plan limits shared by the Hub, the menu bar, and the HUD.
    private lazy var usageLimitsStore = PickyUsageLimitsStore(client: hudAgentClientRouter)
    private let cronScheduleStore = PickyCronSessionScheduleStore()
    private var usageStatusItemsController: PickyUsageStatusItemsController?
    /// Owned at the app delegate so hub page selection survives the window
    /// being closed. `PickyDeepLinkDispatcher` routes `picky://` clicks
    /// through `present(deepLink:)`.
    private let hubNavigator = PickyHubNavigator()
    private let hubModalHost = PickyHubModalHost()
    private nonisolated let appActivationRouter: PickyAppActivationRouter
    private lazy var hubSettingsViewModel = PickySettingsViewModel(store: settingsStore, persistence: settingsPersistence)
    /// Remote phone access. Composed only outside unit tests, and only after
    /// the session list and companion exist, because the hub hands phone
    /// requests straight to them. Nothing listens until the user turns the
    /// setting on; `apply(settings:)` below is what starts and stops it.
    private var remoteAccessController: PickyRemoteAccessController?
    private lazy var remoteDictationTranscriber = PickyRemoteDictationTranscriber()
    private lazy var remoteMainAgentAdapter = PickyRemoteMainAgentAdapter(companion: companionManager)
    /// Device control (docs/device-control-design.md 8.5): the embedded Cua engine starts on the first request.
    private lazy var deviceControlCoordinator = PickyDeviceControlCoordinator(
        activity: companionManager.mainActivity,
        mascot: companionManager.mainActivity.deviceControlMascot,
        questionPanel: { [weak self] in self?.companionManager.mainQuestionPanelManager },
        isGuideActive: { [weak self] in self?.companionManager.guideMode.isActive ?? false },
        userSettings: PickyDeviceControlSettingsAccess(read: { [settingsStore] in PickyDeviceControlUserSettings(settingsStore.load()) }),
        mainQuestions: hudAgentClientRouter.mainQuestions,
        mainAgentName: { [weak self] in self?.mainAgentIdentity.displayName ?? PickyMainAgentNamePolicy.defaultName },
        pickleTitle: { [weak self] sessionID in self?.hudSessionViewModel.card(sessionID: sessionID)?.title },
        consentWatcher: chromeAutoAllow
    )
    /// Answers Chrome's "Allow remote debugging?" dialog while picky chrome connects (design 8.10, auto-allow).
    private lazy var chromeAutoAllow: PickyChromeAutoAllowController = {
        let controller = PickyChromeAutoAllowController(environment: .init(
            mode: { [settingsStore] in settingsStore.load().chromeAutoAllow },
            setMode: { [weak self] mode in
                guard let model = self?.hubSettingsViewModel else { return }
                model.settings.chromeAutoAllow = mode
                model.save()
            },
            openSettings: { [weak self] in self?.statusItemController?.present(deepLink: PickyDeepLink(tab: .hub(.settings))) }
        ))
        controller.onPresentationChange = { [weak self, weak controller] presentation in
            self?.hudOverlayManager.noticePanels.setChromeAutoAllow(presentation) { controller?.perform($0) }
        }
        return controller
    }()
    /// Bounded, redacted `picky-debug` trace buffer. Always on: it records
    /// metadata about ordinary keyboard/voice input too, not just injected
    /// debug commands.
    private var debugTraceRecorder: PickyDebugTraceRecorder?
    /// Stable per-launch identity reported in the debug snapshot.
    private let debugInstanceID = UUID().uuidString

    override init() {
        self.isFreshInstall = !FileManager.default.fileExists(atPath: settingsStore.url.path)
        self.appActivationRouter = PickyAppActivationRouter()
        self.appearanceStore = PickyAppearanceStore(settingsStore: settingsStore)
        self.hudVisibilityStore = PickyHUDVisibilityStore(settingsStore: settingsStore)
        self.fontScaleStore = PickyAppFontScaleStore(settingsStore: settingsStore)
        super.init()
        // Draw with the saved theme from the first window on. A test host keeps Picky's own look,
        // whatever theme this Mac has saved.
        if PickyRuntimeEnvironment.allowsUserEnvironmentEffects, let theme = settingsStore.load().uiTheme {
            PickyThemeStore.shared.apply(theme)
        }
    }

    private static func logLaunchBanner() {
        print("🎯 Picky: Starting...")
        print("🎯 Picky: Version \(Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "unknown")")
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        Self.logLaunchBanner()

        let launchSettings = settingsStore.load()
        // Capture the settings that are baked into the running app / primary
        // daemon at launch so the Settings footer can offer a relaunch only
        // when a later edit actually needs one.
        PickyRestartSettingsSnapshotStore.captureIfNeeded(settings: launchSettings)
        // Apply the persisted language choice before any SwiftUI host is
        // built so the very first frame already renders in the chosen
        // language. Subsequent in-app switches go through the same
        // `apply(_:)` path from the settings UI.
        LocaleManager.shared.apply(launchSettings.appLanguage)
        // Before any SwiftUI host draws, so no selectable text stays upside down.
        PickyFlippedTextLayerRepair.installForSwiftUIDrawingLayers()

        guard !Self.isRunningUnitTests else {
            print("🎯 Picky: Unit test host detected; skipping app services and permission probes")
            return
        }

        // Voice API keys moved from settings.json to the Keychain (step 1d of
        // docs/multi-platform-plan.md). Move any an older build left there
        // before anything else writes settings.json, since a write drops them.
        PickyVoiceSecrets.moveKeysOutOfSettingsFile(
            settingsStore: settingsStore,
            persistence: settingsPersistence,
            store: PickySecretStore.shared
        )

        _ = lifecycleDiagnosticsStore.recordLaunch(
            appVersion: Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "unknown",
            appBuild: Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "unknown"
        )

        UNUserNotificationCenter.current().delegate = self
        PickyAppMenuInstaller.install(updaterController: updaterController)
        // AppKit chrome resolves its titles once; rebuild it after a runtime
        // language switch so it matches the SwiftUI surfaces.
        localeChangeObserver = NotificationCenter.default.addObserver(
            forName: LocaleManager.didChangeNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            guard let self else { return }
            // `queue: .main` delivers this block on the main thread.
            MainActor.assumeIsolated {
                PickyAppMenuInstaller.install(updaterController: self.updaterController)
                self.statusItemController?.refreshLocalizedLabels()
                self.usageStatusItemsController?.update()
            }
        }
        // Touch the lazy property so Sparkle starts checking on launch when
        // the build channel allows it. Updater stays inert on alpha builds.
        _ = updaterController
        PickyOverlayScreenRecordingPolicy.follow(settingsStore, launchSettings: launchSettings)
        settingsSaveObserver = NotificationCenter.default.addObserver(
            forName: .pickySettingsDidSave,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            guard let self else { return }
            // `queue: .main` delivers this block on the main thread.
            MainActor.assumeIsolated {
                let updated = self.settingsStore.load()
                self.updaterController.updateAutomaticChecksPreference(updated.updatesAutomaticChecksEnabled)
                self.remoteAccessController?.apply(
                    settings: updated.remoteAccess,
                    mainAgentDisplayName: updated.mainAgentDisplayName
                )
                // Re-applying the same choice is cheap and idempotent; this
                // keeps the language in sync when the settings JSON is edited
                // externally (tests, debug tooling).
                LocaleManager.shared.apply(updated.appLanguage)
            }
        }

        PickyAnalytics.trackAppOpened()
        // The router must have its registry-backed bridge source before the
        // daemon can accept a v2 handoff or CLI request.
        wireDockGroupsProvider(on: hudAgentClientRouter)
        hudAgentClientRouter.completionNotificationCoordinator = completionNotificationCoordinator

        if !Self.isRunningUnitTests {
            // Start the main-thread watchdog as early as possible so any
            // launch-time spin (long SwiftUI initial render, blocked daemon
            // wait, etc.) is also covered.
            startMainThreadWatchdog()
            // Make sure the default Picky workspace exists before the daemon
            // starts so the always-on Picky main agent always has a valid cwd
            // (with our seed AGENTS.md) to load. Idempotent — never overwrites
            // user edits.
            PickyWorkspaceSeeder.seedDefaultWorkspace()
            // A release whose "keep running" switch is off drops a LaunchAgent left registered.
            backgroundHostController.applyLaunchPolicy()
            // Bundled pi-extensions install is opt-in via the Status tab so
            // Picky never modifies `~/.pi/agent` on launch without consent.
            hostEndpointObservation = daemonLauncher.$hostEndpoint
                .removeDuplicates()
                .sink { [weak self] endpoint in self?.hostClient.setEndpoint(endpoint) }
            daemonLauncher.start()
            // GeneratedReports/ accumulates a markdown file per opened
            // session message and is never written back to disk after
            // first render. Sweep entries older than 30 days off the main
            // thread so it doesn't grow unboundedly across long-running
            // installs. Errors are swallowed inside the pruner so a
            // filesystem hiccup never blocks app launch.
            Task.detached(priority: .background) {
                await PickyGeneratedReportsPruner().prune()
            }
            secureSurfaceWindowCoordinator.start()
            companionManager.hudInkPassThroughHitTest = { [weak self] point in
                self?.hudOverlayManager.containsInkPassThroughPoint(point) ?? false
            }
            PickyShortcutPauseController.shared.attach(monitor: companionManager.globalPushToTalkShortcutMonitor, arbiter: companionManager.globalShortcutArbiter)
            companionManager.onFocusPickleShortcut = { [weak self] mouseLocation in
                self?.hudOverlayManager.focusUnreadOrRecentSession(mouseLocation: mouseLocation)
            }
            // "Open Pickle" on an answered delegation question in Quick Input:
            // the same unarchive-then-present path as the Hub.
            companionManager.quickInputPanelManager.pickleOpener = PickyPickleOpener(
                canOpen: { [weak self] id in
                    guard let sessions = self?.hudSessionViewModel else { return false }
                    return sessions.sessions.contains { $0.id == id } || sessions.archivedSessions.contains { $0.id == id }
                },
                open: { [weak self] id in
                    guard let self else { return }
                    if self.hudSessionViewModel.archivedSessions.contains(where: { $0.id == id }) {
                        self.hudSessionViewModel.unarchive(sessionID: id)
                    }
                    self.hudOverlayManager.focusSession(id: id)
                }
            )
            // Composer-initiated delayed-action install reuses the plugin
            // manager's reload bookkeeping instead of its own ad-hoc path.
            hudSessionViewModel.queueCommands.onScheduledSendPluginInstalled = { [weak self] in
                self?.pluginReloadController.notePluginsChanged()
            }
            // Subscribed before the view model consumes its first event, because
            // projection frames are never replayed to a late subscriber.
            companionManager.bindSessionProjectionTransitions(to: hudSessionViewModel.sessionProjectionTransitions)
            attachOverlayStores()
            hudOverlayManager.start()
            // Feedback the user submitted before the last quit is still on
            // disk. Pick up anything safe to resume; submissions whose Slack
            // outcome was never confirmed stay put and wait for the user.
            PickyFeedbackOutboxCenter.shared.resumePendingJobs()
            // Best-effort install of /usr/local/bin/picky when we can do it
            // without prompting for credentials. Anything that would require
            // admin auth (typical fresh /usr/local/bin) is left for the user
            // to confirm explicitly via Settings → Install Shell Command.
            autoInstallShellCommandIfPermitted()
            composeRemoteAccess()
        }
        wireExternalEntryProvider(on: hudAgentClientRouter)
        wirePushToTalkControlHandler(on: hudAgentClientRouter)
        wirePickySettingsControlHandler(on: hudAgentClientRouter)
        wireFeedbackCLIResponder(on: hudAgentClientRouter)
        wireAppControl(on: hudAgentClientRouter)
        wireDeviceControl(on: hudAgentClientRouter)
        wireCoreSettingsMirror(on: hudAgentClientRouter)
        wireDebugControl(on: hudAgentClientRouter)
        // Wire the appearance store and shared settings store into singletons that live
        // outside the SwiftUI tree (markdown report viewer / tool history viewer) so every
        // secondary NSPanel flips with the rest of the app and the user's per-panel zoom
        // level (⌘+ / ⌘- / ⌘0) round-trips through the same settings file.
        PickyReportViewerPresenter.shared.configure(appearanceStore: appearanceStore, fontScaleStore: fontScaleStore, settingsStore: settingsStore)
        // Reports open beside the HUD card first; the panel's "Open in Window"
        // and the fallback path both land in the Pickle's report window.
        hudSessionViewModel.reportSidePanelHost = hudOverlayManager.reportSidePanel
        hudOverlayManager.reportSidePanel.onDetach = { [weak self] document in
            self?.hudSessionViewModel.detachReportToWindow(document)
        }
        PickyReportViewerPresenter.shared.onOpenPickle = { [weak self] sessionID in
            self?.hudOverlayManager.focusSession(id: sessionID)
        }
        PickyToolHistoryPresenter.shared.configure(appearanceStore: appearanceStore, fontScaleStore: fontScaleStore, settingsStore: settingsStore)
        // The HUD chip's git summary and the push/pull buttons ask the Host through the same broker as the review window (step 3a-4).
        PickyGitRepositoryStatus.useHost(hudAgentClientRouter.repositoryQueries)
        PickyReviewWindowPresenter.shared.configure(
            appearanceStore: appearanceStore,
            fontScaleStore: fontScaleStore,
            settingsStore: settingsStore,
            repositoryQueries: hudAgentClientRouter.repositoryQueries
        )
        let hubDependencies = PickyHubDependencies(
            companionManager: companionManager,
            sessionListViewModel: hudSessionViewModel,
            settingsViewModel: hubSettingsViewModel,
            settingsStore: settingsStore,
            appearanceStore: appearanceStore,
            fontScaleStore: fontScaleStore,
            hudVisibilityStore: hudVisibilityStore,
            updaterController: updaterController,
            pluginReloadController: pluginReloadController,
            agentClient: hudAgentClientRouter,
            navigator: hubNavigator,
            modalHost: hubModalHost,
            statisticsStore: PickyHubStatisticsStore(client: hudAgentClientRouter),
            presentSessionInHUD: { [weak self] sessionID in
                guard let self else { return }
                if let displayID = self.hubWindowController?.displayID {
                    self.hudOverlayManager.focusSession(id: sessionID, targetDisplayID: displayID)
                } else {
                    self.hudOverlayManager.focusSession(id: sessionID)
                }
            },
            pluginCatalog: PickyHubPluginCatalogViewModel(
                curated: PickyCuratedPluginsViewModel(),
                pluginReloadController: pluginReloadController,
                bundled: PickyExtensionsSectionViewModel(),
                installed: PickyHubInstalledResourcesViewModel(
                    client: hudAgentClientRouter,
                    pluginReloadController: pluginReloadController
                ),
                subagents: PickyHubSubagentsViewModel(client: hudAgentClientRouter),
                mainAgentIdentity: mainAgentIdentity
            ),
            remoteAccess: remoteAccessController,
            usageLimitsStore: Self.isRunningUnitTests ? nil : usageLimitsStore,
            daemonHealthStore: Self.isRunningUnitTests ? nil : daemonHealthStore,
            loginItemController: Self.isRunningUnitTests ? nil : loginItemController,
            backgroundHost: Self.isRunningUnitTests ? .inert() : backgroundHostController,
            onboarding: Self.isRunningUnitTests ? nil : onboardingStore,
            onboardingCoordinator: Self.isRunningUnitTests ? nil : onboardingCoordinator,
            onOpenVoicePractice: { [weak self] in self?.onboardingCoordinator.openVoicePractice() },
            onOpenMeetingCard: { [weak self] meetingID in self?.meetingHUDController?.openCard(meetingID) },
            liveElapsed: { [weak self] meetingID in self?.meetingHUDController?.liveElapsed(for: meetingID) },
            inbox: inboxStore,
            meetings: meetingStore, localCalendar: localCalendarStore,
            vault: vaultStore,
            github: githubStore,
            githubPullRequests: githubPullRequestStore,
            githubResponseStyles: githubResponseStyleStore
        )
        let hubWindowController = PickyHubWindowController(dependencies: hubDependencies)
        self.hubWindowController = hubWindowController
        if !Self.isRunningUnitTests {
            onboardingCoordinator.showHub = { [weak hubWindowController] in hubWindowController?.show() }
            onboardingCoordinator.dismissHub = { [weak hubWindowController] in hubWindowController?.close() }
            hudSessionViewModel.requestReadinessGate = { [weak self] in self?.onboardingCoordinator.admitRequest() ?? false }
        }
        statusItemController = PickyStatusItemController(
            hubWindowController: hubWindowController,
            hudVisibilityStore: hudVisibilityStore,
            appearanceStore: appearanceStore,
            settingsViewModel: hubSettingsViewModel,
            navigator: hubNavigator,
            modalHost: hubModalHost,
            quitCommands: PickyQuitCommands(backgroundHost: hubDependencies.backgroundHost),
            inbox: inboxStore,
            meetings: meetingStore
        )
        // Wire the conversation-card `picky://` link handler to the hub. The
        // dispatcher is a singleton so any markdown surface (HUD agent
        // bubbles, hub conversation bubbles) can route through the same path.
        PickyDeepLinkDispatcher.shared.configure { [weak self] link in
            self?.statusItemController?.present(deepLink: link)
        }
        // Titles for pasted `picky://meeting/...` and `picky://inbox/...` chips and the sent bubble's reference lines.
        PickyReferenceTitles.shared.configure(meetings: meetingStore, inbox: inboxStore)
        if !Self.isRunningUnitTests {
            // Subagents come with their skills; a Mac that lacks them gets them now, not when the Plugins page first opens.
            hubDependencies.pluginCatalog.bundled?.ensureSubagentSkills()
            hubDependencies.pluginCatalog.bundled?.updateInstalledSkillsOnLaunch()
            startHubLinkedStores(hubWindowController: hubWindowController)
            wireDaemonHealth()
            attachDockNotices()
        }
        companionManager.start()
        // Setup can resume, but launch never replays an unfinished request.
        // Existing installs keep their completed setup and editable name.
        if !Self.isRunningUnitTests {
            onboardingCoordinator.refreshReadiness()
            if onboardingStore.isPresented {
                statusItemController?.showHubOnLaunch()
            }
            loginItemController.applyLaunchPolicy(isFreshInstall: isFreshInstall)
        }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        // HUD panels can be visible while Hub is minimized or the app is hidden,
        // so AppKit's aggregate hasVisibleWindows flag is not a Hub visibility test.
        // Defer presentation briefly because a notification response can arrive
        // immediately before or after this reopen callback; notification intent wins.
        appActivationRouter.handleReopen { [weak self] in
            self?.hubWindowController?.show()
        }
        return false
    }

    /// Stores the HUD overlay reads; the Cron store stays off in unit tests.
    private func attachOverlayStores() {
        hudOverlayManager.usageLimitsStore = usageLimitsStore
        hudOverlayManager.cronScheduleStore = Self.isRunningUnitTests ? nil : cronScheduleStore
        hudOverlayManager.githubPullRequestStore = Self.isRunningUnitTests ? nil : githubPullRequestStore
        if !Self.isRunningUnitTests {
            let store = githubPullRequestStore
            hudActualPanelVisibilityStore.onConversationShown = { [weak store] in store?.refreshBadge(sessionID: $0) }
            githubTrackedSessionsCancellable = hudSessionViewModel.$sessions
                .map { $0.map(\.id) }
                .removeDuplicates()
                // A burst of session changes (launch, a reconnect) becomes one list.
                .debounce(for: .milliseconds(300), scheduler: DispatchQueue.main)
                .sink { store.track(sessionIDs: $0) }
        }
    }

    private func startHubLinkedStores(hubWindowController: PickyHubWindowController) {
        startUsageLimits(hubWindowController: hubWindowController)
        startCronSchedules(hubWindowController: hubWindowController)
    }

    /// Session-scoped Cron runs for the dock badge and the composer's
    /// scheduled list, which opens the Hub calendar from a Cron row.
    private func startCronSchedules(hubWindowController: PickyHubWindowController) {
        cronScheduleStore.openCalendarInHub = { [weak self, weak hubWindowController] in
            self?.hubNavigator.select(.calendar)
            hubWindowController?.show()
        }
        cronScheduleStore.start()
    }

    /// Polls plan limits for the pinned menu bar items; those and the HUD's "View all limits" open Statistics > AI usage.
    private func startUsageLimits(hubWindowController: PickyHubWindowController) {
        let openUsage: () -> Void = { [weak self, weak hubWindowController] in
            self?.hubNavigator.showStatistics(tab: .usage, anchor: .planLimits)
            hubWindowController?.show()
        }
        usageLimitsStore.openUsageInHub = openUsage
        usageStatusItemsController = PickyUsageStatusItemsController(
            store: usageLimitsStore,
            openUsage: openUsage,
            didChangeItemSet: { [weak self] in self?.statusItemController?.moveToLeadingEdge() }
        )
        usageLimitsStore.start()
        PickySignInRecovery.shared.start(companion: companionManager, usageLimits: usageLimitsStore)
    }

    /// Every "install the downloaded update" entry point lands here so the
    /// relaunch asks first when Pickles are mid-response or when a download
    /// finished on its own. The Hub hosts the dialog, so bring it forward (an
    /// open Hub keeps its position).
    private func confirmReadyUpdateInstall(trigger: PickyUpdateInstallTrigger) {
        hubWindowController?.show()
        PickyHubUpdateInstallConfirmation.present(
            updaterController: updaterController,
            modalHost: hubModalHost,
            trigger: trigger,
            impact: PickyUpdateRestartPolicy.impact(
                of: hudSessionViewModel.sessions.map { (status: $0.status, hasPendingQuestion: $0.pendingExtensionUiRequest != nil) },
                hostOutlivesApp: daemonLauncher.hostOutlivesAppUpdate
            )
        )
    }

    /// Builds the remote hub. The gateway process starts here only when the
    /// user left remote access on; otherwise the controller sits idle and the
    /// settings toggle starts it later through `apply(settings:)`.
    private func composeRemoteAccess() {
        let transcriber = remoteDictationTranscriber
        hudSessionViewModel.remoteCronScheduleStore = Self.isRunningUnitTests ? nil : cronScheduleStore
        // A background Host runs the gateway and the tunnel itself (docs/host-background-mode.md U6); the app then
        // only mirrors them and connects its hub. Read at every start: a launch can fall back to its own child Host.
        let hostRunsGateway: () -> Bool = { [weak launcher = daemonLauncher] in launcher?.hostLifetime == .background }
        let appSupportRoot = daemonConfiguration.appSupportRoot
        let processes = PickyRemoteAccessProcesses(appSupportRoot: appSupportRoot, hostRunsGateway: hostRunsGateway)
        remoteAccessController = PickyRemoteAccessController(
            settings: settingsStore.load().remoteAccess,
            gateway: processes.gateway,
            transport: PickyRemoteHubClient(),
            overlaySource: hudSessionViewModel,
            hostEndpointSource: PickyRemoteHostEndpointProvider(
                token: daemonConfiguration.token,
                currentEndpoint: { [launcher = daemonLauncher] in launcher.hostEndpoint },
                endpoints: daemonLauncher.$hostEndpoint.eraseToAnyPublisher()
            ),
            requestHandler: PickyRemoteHubRequestHandler(
                mainAgent: remoteMainAgentAdapter,
                dictation: transcriber
            ),
            dictationReadiness: { transcriber.readiness() },
            mainAgentDisplayName: mainAgentIdentity.displayName,
            quickTunnel: processes.quickTunnel,
            reachabilityCheck: Self.isRunningUnitTests ? nil : .live,
            appSupportRoot: appSupportRoot,
            // `picky telegram-*` writes the switch through the Hub's own settings model, as the switch does,
            // so the Hub never shows a value the file no longer has.
            setTelegramEnabled: { [weak self] enabled in
                guard let model = self?.hubSettingsViewModel else { return }
                model.settings.remoteAccess.telegram.enabled = enabled
                model.save()
            },
            showRemoteAccessPage: { [weak self] in self?.hubWindowController?.show(page: .remote) },
            hostRunsGateway: hostRunsGateway
        )
    }

    /// Try to drop the `/usr/local/bin/picky` wrapper into place silently. We
    /// only act on a clean slot in a user-writable parent directory; stale or
    /// foreign wrappers are left for the panel banner / Settings flow so the
    /// user can confirm the change. Anyone who explicitly uninstalled the
    /// command from Settings has `shellCommandAutoInstallOptedOut == true`
    /// and will be skipped here.
    private func autoInstallShellCommandIfPermitted() {
        let settings = settingsStore.load()
        guard !settings.shellCommandAutoInstallOptedOut else { return }
        switch ShellCommandInstaller.installSilentlyIfPossible() {
        case .installed(let path):
            print("🎯 Picky: auto-installed picky CLI at \(path.path)")
        case .skippedAlreadyPresent:
            break
        case .skippedNeedsAdmin:
            print("🎯 Picky: picky CLI auto-install skipped (requires admin). Use Settings → Install Shell Command.")
        case .skippedMissingCli:
            print("🎯 Picky: picky CLI auto-install skipped (dist/cli.js missing in bundle)")
        }
    }

    /// Wires the router's `externalEntryContextProvider` so CLI submissions can
    /// reuse the same context capture pipeline used by voice/text entries. The
    /// closure runs on the MainActor (router-isolated), reuses
    /// `PickyVoiceContextCaptureCoordinator`, and falls back to a transcript-only
    /// context if screen capture fails so the CLI call still gets through with a
    /// usable packet.
    ///
    /// After capture succeeds, the closure also pushes an
    /// `externalContextCaptured` event into the companion's interaction
    /// coordinator so the cursor flips into the processing/loading state while
    /// the daemon turns the request into a quickReply — without this, the
    /// reducer never sees a corresponding user input and the cursor would skip
    /// straight from idle to the response bubble.
    private func wireExternalEntryProvider(on router: PickyAgentClientRouter) {
        router.externalEntryContextProvider = { [weak self] request in
            guard let self else { throw PickyAgentClientRouterError.routerUnavailable }
            let coordinator = PickyVoiceContextCaptureCoordinator()
            let transcript = request.text ?? ""
            guard let result = try await coordinator.captureContext(transcript: transcript, source: "cli") else {
                throw PickyAgentClientRouterError.externalEntryProviderUnavailable
            }
            self.companionManager.noteExternalSubmission(kind: request.kind, text: transcript, context: result.contextPacket)
            return result.contextPacket
        }
    }

    private func wirePushToTalkControlHandler(on router: PickyAgentClientRouter) {
        router.pushToTalkControlHandler = { [weak self] request in
            guard let self else { throw PickyAgentClientRouterError.routerUnavailable }
            self.companionManager.controlPushToTalkFromExternal(action: request.action)
        }
    }

    /// The router forwards `.connected` only for the primary daemon, after the
    /// app's capabilities are registered, so the mirror may seed right away.
    private func wireCoreSettingsMirror(on router: PickyAgentClientRouter) {
        let mirror = PickyCoreSettingsMirror(
            sendCommand: { [router] in try await router.send($0) },
            sendEdit: { [router] in try await router.sendAwaitingError($0, timeout: 5.0, requireAcknowledgement: true) },
            loadSettings: { [settingsStore] in settingsStore.load() },
            persistence: settingsPersistence
        )
        coreSettingsMirror = mirror
        coreSettingsMirrorTask = Task { @MainActor [weak mirror] in
            for await event in router.events {
                guard let mirror else { return }
                switch event {
                case .connected:
                    await mirror.connected()
                case .disconnected:
                    mirror.disconnected()
                case .protocolEvent(let envelope):
                    if case .coreSettingsSnapshot(let snapshot) = envelope.event { await mirror.receive(snapshot) }
                default:
                    break
                }
            }
        }
    }

    /// `picky feedback` lands in the same outbox as the feedback form.
    private func wireDeviceControl(on router: PickyAgentClientRouter) {
        router.deviceControlHandler = { [weak self] event in
            guard let self else { return .refused(next: .appUnavailable, detail: "Picky is shutting down.") }
            return await self.deviceControlCoordinator.handle(event)
        }
        router.deviceControlSignalHandler = { [weak self] signal in
            self?.deviceControlCoordinator.handle(signal)
        }
        // Guide mode and device control never run together: the guide stays out while a run is active,
        // and a run with input is refused while a guide is up.
        companionManager.guideMode.isDeviceControlActive = { [weak self] in self?.deviceControlCoordinator.executor.isBusy ?? false }
        // The mascot's device control visits are pointer requests like any other, so they go through the reducer.
        companionManager.mainActivity.deviceControlMascot.sink = { [weak self] event, correlation in
            self?.companionManager.interactionCoordinator.accept(event, correlation: correlation)
        }
        // The main stop control (the cancel pill, esc twice) also ends a device control run, which belongs to no main turn.
        companionManager.mainCancelPillPanelManager.onCancelRequested = { [weak self] _ in self?.deviceControlCoordinator.cancelActiveRun() }
    }

    private func wireFeedbackCLIResponder(on router: PickyAgentClientRouter) {
        let responder = PickyFeedbackCLIResponder(
            submitter: PickyFeedbackExternalSubmitter(enqueue: { try await PickyFeedbackOutboxCenter.shared.enqueue($0) }),
            send: { [weak router] in try await router?.send($0) }
        )
        router.feedbackSubmissionRequests = { responder.answer($0) }
    }

    /// `picky open`, `picky stop`, `picky main-new`, and `picky telegram-*`: the same paths as a clicked link, the Stop pill,
    /// New conversation, and the Telegram row of Hub > Remote access.
    private func wireAppControl(on router: PickyAgentClientRouter) {
        let responder = PickyAppControlResponder(
            actions: PickyAppControlResponder.Actions(
                showHub: { [weak self] in self?.statusItemController?.showHub() },
                presentDeepLink: { [weak self] in self?.statusItemController?.present(deepLink: $0) },
                pickleState: { [weak self] id in
                    guard let sessions = self?.hudSessionViewModel else { return .missing }
                    if sessions.sessions.contains(where: { $0.id == id }) { return .open }
                    return sessions.archivedSessions.contains { $0.id == id } ? .archived : .missing
                },
                focusPickle: { [weak self] in self?.hudOverlayManager.focusSession(id: $0) },
                stopMain: { [weak self] in await self?.companionManager.cancelMainTurn(source: .cli) ?? false },
                startNewMainConversation: { [weak self] in
                    guard let manager = self?.companionManager else { return (false, nil) }
                    // A reset in progress makes `resetMainAgentSession` return false at once, with no error of its own.
                    if manager.isResettingMainAgentSession {
                        return (false, "Picky is already starting a new main conversation.")
                    }
                    return (await manager.resetMainAgentSession(), manager.directMessageError)
                },
                messenger: { [weak self] operation in
                    guard let remote = self?.remoteAccessController else {
                        return .failure(PickyAppControlFailure.messengerUnavailable)
                    }
                    return await remote.runMessengerControl(operation)
                }
            ),
            send: { [weak router] in try await router?.send($0) }
        )
        router.appControlRequests = { responder.answer($0) }
    }

    private func wirePickySettingsControlHandler(on router: PickyAgentClientRouter) {
        let handler = PickySettingsControlHandler(
            settingsStore: settingsStore,
            mutationCoordinator: settingsMutationCoordinator,
            applyDockVisibility: { [weak self] visible, displayID in
                guard let self else { return }
                if let displayID {
                    self.hudVisibilityStore.setVisible(visible, for: displayID, persist: false)
                } else {
                    self.hudVisibilityStore.setAllVisible(visible, persist: false)
                }
                // Preserve the store's canonical override representation even
                // when the effective visibility did not change.
                self.hudVisibilityStore.reloadFromSettings()
            },
            applyAppearance: { [weak self] mode in self?.appearanceStore.adopt(mode) },
            applyFontScale: { [weak self] scale in self?.fontScaleStore.adopt(scale) }
        )
        router.pickySettingsControlHandler = { request in
            try await handler.handle(request)
        }
    }

    /// Wires the `picky-debug` channel: the always-on interaction trace and the
    /// app-action handler the daemon forwards CLI requests to.
    ///
    /// Attaching the trace observer here is what makes ordinary input visible to
    /// `picky-debug`: main-agent keyboard, Quick Input, and push-to-talk turns
    /// run through the same interaction coordinator, so injected input needs no
    /// separate instrumentation. The one production input that skips the
    /// coordinator is Quick Input sent to an armed Pickle, which goes straight
    /// out as a steer/follow-up command; only the daemon side of that turn is
    /// traced.
    private func wireDebugControl(on router: PickyAgentClientRouter) {
        // Publishing is awaited inside the recorder's single drain task, so a
        // stalled socket holds one in-flight batch instead of one task per
        // recorded transition.
        let recorder = PickyDebugTraceRecorder { [weak router] records in
            guard let router else { return false }
            return await router.debugChannel.publish(records)
        }
        debugTraceRecorder = recorder
        companionManager.interactionCoordinator.onEventTraced = { [weak recorder] sample in
            recorder?.recordInteraction(sample)
        }
        PickyLatencyTrace.install(recorder: recorder, companion: companionManager, channel: router.debugChannel)

        let handler = PickyDebugControlHandler(
            dependencies: PickyDebugControlHandler.Dependencies(
                snapshot: { [weak self] in
                    self?.makeDebugAppSnapshot() ?? PickyDebugAppSnapshot.unavailable
                },
                busyReason: { [weak self] action in self?.debugBusyReason(for: action) },
                submitText: { [weak self] text, inputID in
                    guard let self else { return false }
                    return await self.companionManager.sendDirectMessage(text, inputID: inputID)
                },
                controlPushToTalk: { [weak self] action in
                    self?.companionManager.controlPushToTalkFromExternal(action: action)
                },
                isPushToTalkHeld: { [weak self] in self?.companionManager.isPushToTalkShortcutHeld ?? false },
                activeVoiceInputID: { [weak self] in self?.companionManager.interactionVoiceInputID }
            ),
            recorder: recorder
        )
        router.debugChannel.appRequestHandler = { request in
            try await handler.handle(request)
        }
    }

    /// Refuses a debug action that would collide with live human input. Voice
    /// capture and a debug text injection share one submission lane, so letting
    /// both run would change what the user is actually testing.
    private func debugBusyReason(for action: PickyDebugAppAction) -> String? {
        let companion = companionManager
        switch action {
        case .snapshot:
            return nil
        case .text:
            if companion.isPushToTalkShortcutHeld { return "push-to-talk is held" }
            if companion.buddyDictationManager.isDictationInProgress { return "dictation is running" }
            if companion.isSendingDirectMessage { return "another message is being sent" }
            return nil
        case .pttPress:
            if companion.buddyDictationManager.isDictationInProgress { return "dictation is running" }
            if companion.isSendingDirectMessage { return "a message is being sent" }
            return nil
        case .pttRelease:
            return nil
        }
    }

    private func makeDebugAppSnapshot() -> PickyDebugAppSnapshot {
        let companion = companionManager
        let state = companion.interactionCoordinator.projection.state
        let dictation = companion.buddyDictationManager
        let permissions = companion.permissions
        let recorder = debugTraceRecorder
        return PickyDebugAppSnapshot(
            instanceId: debugInstanceID,
            capturedAt: Date(),
            monotonicMs: PickyDebugTraceClock.monotonicMs(),
            inputPhase: state.input.debugLabel,
            outputPhase: state.output.debugLabel,
            overlayPhase: state.overlay.debugLabel,
            interactionSequence: companion.interactionProjectionSequence,
            pendingTextInputCount: state.pendingTextInputs.count,
            pendingVoiceInputCount: state.pendingVoiceInputs.count,
            trackedContextCount: state.contextOwnership.count,
            queuedSpeechCount: state.queuedSpeechReplies.count,
            activeInputId: state.debugActiveInputID?.uuidString,
            activeContextId: state.debugActiveContextID,
            activeSpeechId: state.debugActiveSpeechID?.uuidString,
            armedSessionId: companion.selectionStore.screenContextTargetSessionID,
            selectedSessionId: companion.selectionStore.selectedSessionID,
            voiceState: companion.voiceState.debugLabel,
            voicePhase: companion.voiceInteractionState.phase.debugLabel,
            pushToTalkHeld: companion.isPushToTalkShortcutHeld,
            dictationInProgress: dictation.isDictationInProgress,
            dictationFinalizing: dictation.isFinalizingTranscript,
            transcriptionProviderConfigured: dictation.isTranscriptionProviderConfigured,
            ttsPlaybackEnabled: companion.ttsPlaybackEnabled,
            daemonChannelAvailable: true,
            accessibilityGranted: permissions.hasAccessibility,
            screenRecordingGranted: permissions.hasScreenRecording,
            microphoneGranted: permissions.hasMicrophone,
            screenContentGranted: permissions.hasScreenContent,
            sendingDirectMessage: companion.isSendingDirectMessage,
            waitingForCursorResponse: companion.isWaitingForCursorResponse,
            quickInputPanelVisible: companion.isQuickInputPanelVisible,
            tracePendingCount: recorder?.pendingCount ?? 0,
            tracePendingCapacity: recorder?.pendingCapacity ?? 0,
            traceRecordedCount: recorder?.recordedCount ?? 0,
            traceDroppedCount: recorder?.droppedCount ?? 0,
            traceTransportFailureCount: recorder?.transportFailureCount ?? 0
        )
    }

    private func wireDockGroupsProvider(on router: PickyAgentClientRouter) {
        router.pickleSessionSummariesProvider = { [weak self] in
            self?.hudSessionViewModel.pickleSessionSummariesForCLI() ?? []
        }
        router.cliSessions.projectedSessionRevisionProvider = { [weak self] sessionID in
            self?.hudSessionViewModel.projectedSessionRevisionForCLI(sessionID: sessionID)
        }
        hudSessionViewModel.onSessionProjectionStorageChanged = { [weak router] in
            router?.sessionProjectionStorageDidChange()
        }
        router.onSessionProjectionSnapshotReceived = { [weak self] in
            self?.hudSessionViewModel.handleSessionProjectionSnapshotReceived()
        }
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard !Self.isRunningUnitTests else { return .terminateNow }
        let coreSettings = coreSettingsMirror
        guard settingsPersistence.hasPendingWork || coreSettings?.hasUndeliveredEdits == true else { return .terminateNow }
        _ = settingsTerminationDrain.beginRace(
            drain: { [settingsPersistence] completion in
                settingsPersistence.drain { result in
                    guard (try? result.get()) != nil else {
                        completion(false)
                        return
                    }
                    // Edits saved just before quitting still go to the daemon that owns
                    // them. Best effort only: a daemon that does not answer never keeps
                    // Picky from quitting.
                    Task { @MainActor in
                        await coreSettings?.deliverEdits(within: 1.5)
                        completion(true)
                    }
                }
            },
            scheduleTimeout: { completion in
                DispatchQueue.main.asyncAfter(deadline: .now() + 5, execute: completion)
            },
            onSettled: { didDrain in
                if didDrain {
                    sender.reply(toApplicationShouldTerminate: true)
                } else {
                    PickyRelauncher.cancelPendingRelaunch()
                    print("⚠️ Picky settings drain failed or timed out; cancelling termination to preserve accepted writes.")
                    sender.reply(toApplicationShouldTerminate: false)
                }
            }
        )
        return .terminateLater
    }

    func applicationDidBecomeActive(_ notification: Notification) {
        hudActualPanelVisibilityStore.revisitVisibleConversations()
    }

    func applicationWillTerminate(_ notification: Notification) {
        if Self.isRunningUnitTests {
            PickyRuntimeEnvironment.resetUnitTestUserDefaults()
            return
        }
        if let observer = settingsSaveObserver {
            NotificationCenter.default.removeObserver(observer)
            settingsSaveObserver = nil
        }
        if let observer = localeChangeObserver {
            NotificationCenter.default.removeObserver(observer)
            localeChangeObserver = nil
        }
        // Drafts are persisted on a debounce; keep the last keystrokes on quit.
        hudSessionViewModel.composerDraftController.saveForQuit()
        PickyReviewWindowPresenter.shared.flushUnsentReviews()
        stopMainThreadWatchdog()
        secureSurfaceWindowCoordinator.stop()
        companionManager.stop()
        remoteAccessController?.stopForAppTermination()
        chromeAutoAllow.stop()
        deviceControlCoordinator.stopForTermination()
        hudOverlayManager.stop()
        // Stopping the Host is what stops the children; see the update relaunch hook above. A background
        // Host keeps running with its Pickles: the launcher only lets go of it.
        daemonLauncher.stopAndWaitForExit()
        _ = lifecycleDiagnosticsStore.markCurrentRunClean(reason: .normal)
    }

    private func startMainThreadWatchdog() {
        let settings = settingsStore.load()
        guard settings.mainThreadWatchdogEnabled else {
            print("🎯 Picky: main-thread watchdog disabled by setting")
            return
        }
        let logsDir = PickyAppSupport.defaultRoot().appendingPathComponent("Logs", isDirectory: true)
        let store = PickyWatchdogSampleStore(directory: logsDir)
        let responder = PickyWatchdogResponder(
            pid: ProcessInfo.processInfo.processIdentifier,
            capturer: store,
            launcher: PickyWatchdogHelperLauncher()
        )
        let watchdog = PickyMainThreadWatchdog { [weak responder] in
            responder?.handleSpinDetected()
        }
        // Capture on the soft-stall edge: the spin edge fires as the main
        // thread is already recovering, so a sample started there records the
        // aftermath instead of the hang.
        watchdog.onSoftStallDetected = { [weak responder] age, _ in
            responder?.handleSoftStallDetected(age: age)
        }
        watchdog.onSoftStallRecovered = { [weak responder] _ in
            responder?.handleStallRecovered()
        }
        responder.heartbeatAge = { [weak watchdog] in watchdog?.heartbeatAge(at: Date()) }
        store.heartbeatAgeProvider = { [weak watchdog] in watchdog?.heartbeatAge(at: Date()) }
        watchdog.start()
        mainThreadWatchdog = watchdog
        mainThreadWatchdogResponder = responder

        // `sample` starts at the 2 s soft-stall edge and usually misses a stall
        // that ends a second later; this reads main's stack in-process while the
        // stall is still happening. Runs on main, so the port is main's.
        let stallStore = PickyStallReportStore(directory: logsDir)
        let sampler = PickyMainThreadStackSampler(
            busyStretch: { [weak watchdog] date in watchdog?.mainThreadBusyStretch(at: date) },
            captureStack: PickyMainThreadStackSampler.stackCapture(for: pthread_mach_thread_np(pthread_self())),
            onStallFinished: { stall in
                stallStore.save(stall, interval: PickyMainThreadStackSampler.defaultInterval)
            }
        )
        sampler.start()
        mainThreadStackSampler = sampler

        mainThreadWatchdogWorkspaceObservers = [
            NSWorkspace.shared.notificationCenter.addObserver(
                forName: NSWorkspace.didWakeNotification,
                object: nil,
                queue: mainThreadWatchdogNotificationQueue
            ) { [weak watchdog] _ in
                watchdog?.noteWoke(at: Date())
            },
            NSWorkspace.shared.notificationCenter.addObserver(
                forName: NSWorkspace.screensDidSleepNotification,
                object: nil,
                queue: mainThreadWatchdogNotificationQueue
            ) { [weak watchdog] _ in
                watchdog?.suspendMonitoring(for: .displaySleep, at: Date())
            },
            NSWorkspace.shared.notificationCenter.addObserver(
                forName: NSWorkspace.screensDidWakeNotification,
                object: nil,
                queue: mainThreadWatchdogNotificationQueue
            ) { [weak watchdog] _ in
                watchdog?.resumeMonitoring(for: .displaySleep, at: Date())
            },
        ]

        let distributedCenter = DistributedNotificationCenter.default()
        mainThreadWatchdogDistributedObservers = [
            distributedCenter.addObserver(
                forName: Notification.Name("com.apple.screenIsLocked"),
                object: nil,
                queue: mainThreadWatchdogNotificationQueue
            ) { [weak watchdog] _ in
                watchdog?.suspendMonitoring(for: .screenLock, at: Date())
            },
            distributedCenter.addObserver(
                forName: Notification.Name("com.apple.screenIsUnlocked"),
                object: nil,
                queue: mainThreadWatchdogNotificationQueue
            ) { [weak watchdog] _ in
                watchdog?.resumeMonitoring(for: .screenLock, at: Date())
            },
        ]

        reconcileInitialWatchdogSuspensionState(watchdog)
    }

    private func reconcileInitialWatchdogSuspensionState(_ watchdog: PickyMainThreadWatchdog) {
        let now = Date()
        if Self.currentSessionIsScreenLocked() {
            watchdog.suspendMonitoring(for: .screenLock, at: now)
        }
        if Self.mainDisplayIsAsleep() {
            watchdog.suspendMonitoring(for: .displaySleep, at: now)
        }
    }

    private static func currentSessionIsScreenLocked() -> Bool {
        guard let session = CGSessionCopyCurrentDictionary() as? [String: Any] else { return false }
        if let locked = session["CGSSessionScreenIsLocked"] as? Bool { return locked }
        if let locked = session["CGSSessionScreenIsLocked"] as? NSNumber { return locked.boolValue }
        return false
    }

    private static func mainDisplayIsAsleep() -> Bool {
        CGDisplayIsAsleep(CGMainDisplayID()) != 0
    }

    private func stopMainThreadWatchdog() {
        for observer in mainThreadWatchdogWorkspaceObservers {
            NSWorkspace.shared.notificationCenter.removeObserver(observer)
        }
        mainThreadWatchdogWorkspaceObservers.removeAll()

        let distributedCenter = DistributedNotificationCenter.default()
        for observer in mainThreadWatchdogDistributedObservers {
            distributedCenter.removeObserver(observer)
        }
        mainThreadWatchdogDistributedObservers.removeAll()

        mainThreadStackSampler?.stop()
        mainThreadStackSampler = nil
        mainThreadWatchdog?.stop()
        mainThreadWatchdog = nil
        mainThreadWatchdogResponder = nil
    }

    private static var isRunningUnitTests: Bool {
        PickyRuntimeEnvironment.isRunningUnitTests
    }

    private func wireDaemonHealth() {
        daemonHealthStore.actionHandler = { [weak self] action in
            self?.performDaemonHealthAction(action)
        }
        hudOverlayManager.attachDaemonHealth(daemonHealthStore) { [weak self] in
            self?.statusItemController?.showHub()
            self?.hubNavigator.select(.dashboard)
        }
    }

    private func performDaemonHealthAction(_ action: PickyDaemonHealthAction) {
        switch action {
        case .retry:
            daemonLauncher.retryAfterFailure()
        case .openDownloadPage:
            NSWorkspace.shared.open(PickyDaemonHealthPresentation.downloadPageURL)
        case .reportProblem:
            statusItemController?.showFeedback()
        case .stopOtherHostAndStart:
            confirmStoppingOtherHost()
        case .switchNow:
            daemonLauncher.switchHostNow()
        case .viewLogs:
            let logs = daemonConfiguration.appSupportRoot.appendingPathComponent("Logs", isDirectory: true)
            let stderrLog = logs.appendingPathComponent("agentd.stderr.log")
            if FileManager.default.fileExists(atPath: stderrLog.path) {
                NSWorkspace.shared.activateFileViewerSelecting([stderrLog])
            } else {
                NSWorkspace.shared.open(logs)
            }
        }
    }

    /// Stopping the other Picky's background Host stops the Pickles it runs, so the user confirms it first.
    private func confirmStoppingOtherHost() {
        guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return }
        let alert = NSAlert()
        alert.messageText = L10n.t("daemonHealth.otherHost.confirm.title")
        alert.informativeText = L10n.t("daemonHealth.otherHost.confirm.body")
        alert.addButton(withTitle: L10n.t("daemonHealth.otherHost.confirm.stop"))
        alert.addButton(withTitle: L10n.t("common.cancel"))
        // Accepting stops the other Picky's running Pickles partway, so it looks like the warning it is and Return does not
        // accept it by habit.
        alert.alertStyle = .warning
        alert.buttons.first?.hasDestructiveAction = true
        // The button is usually on the HUD status panel, which does not activate Picky: a plain runModal() could wait behind
        // the HUD for a prompt nobody sees.
        guard PickyHUDModalAlert.run(alert) == .alertFirstButtonReturn else { return }
        daemonLauncher.stopOtherHostAndStart()
    }

    // MARK: - Global app font scale (View > Font Size menu, ⌘+ / ⌘- / ⌘0)
    //
    // Wired via the responder chain by `PickyAppMenuInstaller`. Any key panel
    // without its own local zoom shortcut routes the keyEquivalent up to NSApp,
    // which walks the chain to the delegate. Report / terminal panels claim
    // the same shortcuts from inside their SwiftUI view tree, so detached
    // panels keep their per-panel zoom and only the global menu falls through.

    @objc func pickyIncreaseAppFontScale(_ sender: Any?) {
        fontScaleStore.increase()
    }

    @objc func pickyDecreaseAppFontScale(_ sender: Any?) {
        fontScaleStore.decrease()
    }

    @objc func pickyResetAppFontScale(_ sender: Any?) {
        fontScaleStore.reset()
    }
}

extension CompanionAppDelegate {
    /// Alarms and mailbox arrivals both show inside the docks.
    fileprivate func attachDockNotices() {
        hudOverlayManager.attachAlarms(companionManager.alarms)
        hudOverlayManager.noticePanels.attachDictationRecovery(
            companionManager.buddyDictationManager.sessionEventPublisher.compactMap(\.recoveryNotice).eraseToAnyPublisher()
        )
        attachInboxArrivalNotices()
        attachMeetings()
        attachVaultNotices()
    }

    /// A Vault use that waits out its seconds shows as a card in the notice corner until it goes ahead or the user stops it.
    fileprivate func attachVaultNotices() {
        let store = vaultStore
        let noticePanels = hudOverlayManager.noticePanels
        // The cards follow the Host's list of waiting uses and what became of the user's answers to them.
        vaultNoticesCancellable = Publishers.CombineLatest(store.$notices, store.$noticeResolutions)
            .receive(on: DispatchQueue.main)
            .sink { notices, resolutions in
                noticePanels.setVaultNotices(notices, resolutions: resolutions) { noticeID, action in
                    Task { @MainActor in await store.resolveNotice(noticeID, action: action) }
                }
            }
    }

    /// Meeting recording shows inside the docks (a row, the New menu entry) and as a card beside them. A finished meeting's
    /// notes arrive in the mailbox, which the arrival notice above already announces.
    fileprivate func attachMeetings() {
        let coordinator = meetingCoordinator
        // A push-to-talk virtual meeting takes the voice shortcut while it runs (PickyVoiceShortcutRoutePolicy).
        companionManager.virtualMeetingShortcut = coordinator
        let overlay = hudOverlayManager
        let sessions = hudSessionViewModel
        let appearance = appearanceStore
        let fontScale = fontScaleStore
        let banners = PickySystemNotificationCenter()
        let handoffWindow = PickyMeetingHandoffWindowController.live(appearanceStore: appearance, fontScaleStore: fontScale)
        let noticePanels = overlay.noticePanels
        let dockMeetingState = noticePanels.dockMeetingState
        let cardPanel = PickyMeetingCardPanelController(environment: .init(
            openingDisplay: { [weak overlay] in overlay.flatMap { PickyMeetingCardAnchor.openingDisplay(in: $0) } },
            anchor: { [weak overlay] displayID in overlay.map { PickyMeetingCardAnchor.lookup(displayID: displayID, in: $0) } ?? .disconnected },
            makeHostingView: PickyMeetingHandoffWindowController.makeHostingView(appearanceStore: appearance, fontScaleStore: fontScale),
            dockVisibilityChanges: hudVisibilityStore.$snapshot.map { _ in }.eraseToAnyPublisher(),
            hoverChanged: { displayID in
                if dockMeetingState.cardHoverDisplayID != displayID { dockMeetingState.cardHoverDisplayID = displayID }
            }
        ))
        noticePanels.meetingCardContains = { [weak cardPanel] in cardPanel?.contains($0) ?? false }
        meetingHUDController = PickyMeetingHUDController(
            store: meetingStore,
            coordinator: coordinator,
            dockState: noticePanels.dockMeetingState,
            cardPanel: cardPanel,
            handoffWindow: handoffWindow,
            // Asks "기록할까요?" when a call app uses the microphone while nothing records (Hub > 회의 > 통화 감지).
            callDetector: PickyMeetingCallDetector(source: PickyCoreAudioInputProcessMonitor(log: { pickySessionLog($0) })),
            environment: .init(
                pickleTitle: { id in sessions.sessions.first { $0.id == id }?.title },
                handOffFolders: { .live(sessions) },
                focusPickle: { overlay.focusSession(id: $0) },
                openMeetingPage: { [weak self] id in
                    self?.meetingStore.select(id)
                    self?.statusItemController?.present(deepLink: PickyDeepLink(tab: .hub(.meetings)))
                },
                openInboxItem: { [weak self] in self?.openInboxItem(id: $0) },
                // The planned meeting's card previews its briefing: the body loads without opening the post.
                briefingBody: { [weak self] in self?.inboxStore.loadedItems[$0]?.body },
                loadBriefing: { [weak self] in self?.inboxStore.preloadBody($0) },
                briefingChanges: inboxStore.$loadedItems.map { _ in }.eraseToAnyPublisher(),
                reportProblem: { message in
                    banners.deliver(
                        title: L10n.t("meeting.error.title"), subtitle: nil, body: message,
                        identifier: "meeting-problem", playsSound: false, replacing: "meeting-problem"
                    )
                },
                isDockShown: { [weak overlay] in
                    guard let overlay else { return false }
                    return overlay.panelsByDisplayID.keys.contains { overlay.isDockShown(on: $0) }
                },
                postNotesBanner: { banner in
                    banners.deliver(
                        title: banner.title, subtitle: banner.subtitle, body: banner.body,
                        identifier: banner.identifier, playsSound: false, replacing: banner.identifier
                    )
                },
                submitToMainAgent: { [weak self] submission in
                    guard let companion = self?.companionManager else { return }
                    _ = try await companion.submitToMainAgent(submission)
                }
            )
        )
    }

    /// Arrivals show in the docks, or as a macOS banner while no dock is on screen (docs/inbox-plan.md 4.4).
    fileprivate func attachInboxArrivalNotices() {
        let identity = mainAgentIdentity
        let banners = PickySystemNotificationCenter()
        hudOverlayManager.attachInbox(
            arrivals: inboxStore.arrivals.eraseToAnyPublisher(),
            isEnabled: { [settingsStore] in settingsStore.load().inbox.arrivalNotices },
            sourceLabel: { PickyHubInboxPresentation.sourceLabel($0, mainAgentName: identity.displayName) },
            postBanner: { banner in
                banners.deliver(
                    title: banner.title, subtitle: banner.subtitle, body: banner.body,
                    identifier: banner.identifier, playsSound: false, replacing: banner.replacing
                )
            },
            openItem: { [weak self] in self?.openInboxItem(id: $0) }
        )
    }

    /// The same destination as `picky://inbox/<id>`.
    fileprivate func openInboxItem(id: String) {
        statusItemController?.present(deepLink: PickyDeepLink(tab: .hub(.inbox), inboxItemID: id))
    }
}

extension CompanionAppDelegate: UNUserNotificationCenterDelegate {
    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
    ) {
        completionHandler(PickyNotificationPresentationPolicy.foregroundOptions)
    }

    /// Completion, failure, and input-request notification identifiers start
    /// with the source session ID, followed by a colon and a deduplication key.
    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping () -> Void
    ) {
        // A banner about a Hub page (an inbox arrival, finished meeting notes, a device asking to pair) opens that page;
        // the session routing below is for Pickles.
        if response.actionIdentifier == UNNotificationDefaultActionIdentifier,
           let link = PickyNotificationHubRoute.deepLink(forIdentifier: response.notification.request.identifier) {
            Task { @MainActor [weak self] in
                self?.statusItemController?.present(deepLink: link)
                completionHandler()
            }
            return
        }
        guard response.actionIdentifier == UNNotificationDefaultActionIdentifier,
              let notificationResponse = appActivationRouter.recordNotificationResponse(
                identifier: response.notification.request.identifier
              ) else {
            completionHandler()
            return
        }
        Task { @MainActor [weak self] in
            self?.hudOverlayManager.armFocusDiagnostics(reason: "notification response")
            self?.appActivationRouter.handleNotificationResponse(notificationResponse) { [weak self] sessionID in
                self?.hudOverlayManager.focusSession(id: sessionID)
            }
            completionHandler()
        }
    }
}
