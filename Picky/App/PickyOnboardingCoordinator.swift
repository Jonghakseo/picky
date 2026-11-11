import AppKit
import AVFoundation
import Combine
import Speech

/// Connects setup to existing desktop input and permission owners. Remote and
/// CLI commands retain their own contracts and never present this Mac UI.
@MainActor
final class PickyOnboardingCoordinator {
    let store: PickyOnboardingStore
    let oauth: PickyPiOAuthLoginController
    private let companion: CompanionManager
    private let settingsStore: PickySettingsStore
    private let navigator: PickyHubNavigator
    private let environment: Environment
    private var quickInputShortcutLabel: String
    private var cancellables = Set<AnyCancellable>()
    private var didLoadAccountStatuses = false
    var showHub: () -> Void = {}
    var dismissHub: () -> Void = {}

    /// The few effects on the user's Mac that setup performs. Tests replace
    /// them, so no browser opens and the clipboard stays untouched.
    struct Environment {
        var sampleURL: @MainActor () -> URL? = {
            // One file per language: a file URL opened through LaunchServices arrives without its
            // #fragment, so a page that chose its language from the fragment always showed English.
            let korean = LocaleManager.shared.effectiveLocale.language.languageCode?.identifier == "ko"
            return Bundle.main.url(forResource: korean ? "onboarding-sample-ko" : "onboarding-sample", withExtension: "html")
        }
        var openURL: @MainActor (URL) -> Bool = {
            PickyRuntimeEnvironment.allowsUserEnvironmentEffects && NSWorkspace.shared.open($0)
        }
        var copyText: @MainActor (String) -> Void = { text in
            guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return }
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(text, forType: .string)
        }
    }

    init(
        store: PickyOnboardingStore,
        companion: CompanionManager,
        settingsStore: PickySettingsStore,
        navigator: PickyHubNavigator,
        environment: Environment = Environment()
    ) {
        self.store = store
        self.environment = environment
        quickInputShortcutLabel = PickyOnboardingActions.shortcutLabel(for: settingsStore.load().quickInputShortcut)
        self.companion = companion
        self.settingsStore = settingsStore
        self.navigator = navigator
        oauth = PickyPiOAuthLoginController(
            runner: companion.makePiOAuthLoginRunner(),
            onAccountsChanged: { [weak companion] in companion?.refreshMainAgentModelOptions() }
        )
        companion.onboarding = PickyOnboardingRequestTracker(store: store)
        companion.requestReadinessGate = { [weak self] in self?.admitRequest() ?? false }
        companion.buddyDictationManager.requestReadinessGate = { [weak self] in self?.admitRequest() ?? false }
        store.onRequestPresentation = { [weak self] in
            self?.navigator.showConversation()
            self?.showHub()
        }
        companion.permissions.readinessChanged.sink { [weak self] in
            self?.refreshReadiness()
        }.store(in: &cancellables)
        let conversation = companion.mainConversation
        Publishers.CombineLatest4(
            conversation.$modelOptions,
            conversation.$isLoadingModelOptions,
            conversation.$hasLoadedModelOptions,
            conversation.$modelOptionsError
        )
        .receive(on: DispatchQueue.main)
        .sink { [weak self] _ in self?.refreshReadiness() }
        .store(in: &cancellables)
        NotificationCenter.default.publisher(for: .pickySettingsDidSave)
            .receive(on: DispatchQueue.main)
            .sink { [weak self] _ in
                guard let self else { return }
                quickInputShortcutLabel = PickyOnboardingActions.shortcutLabel(for: self.settingsStore.load().quickInputShortcut)
                refreshReadiness()
            }
            .store(in: &cancellables)
        refreshReadiness()
    }

    func refreshReadiness() {
        let permissions = companion.permissions
        let conversation = companion.mainConversation
        var readiness = PickyOnboardingReadiness()
        // A list that was usable stays usable while it refreshes or after a
        // refresh could not reach the daemon. Only a fresh lookup waits, and only
        // a real empty or failed answer is reported as a problem.
        if conversation.hasLoadedModelOptions, !conversation.modelOptions.isEmpty {
            readiness.modelState = .ready
        } else if let error = conversation.modelOptionsError {
            readiness.modelState = .failed(error)
        } else if conversation.isLoadingModelOptions || !conversation.hasLoadedModelOptions {
            readiness.modelState = .checking
        } else {
            readiness.modelState = .missing
        }
        readiness.accessibility = permissions.hasAccessibility
        readiness.microphone = permissions.hasMicrophone
        readiness.screenRecording = permissions.hasScreenRecording
        readiness.screenContent = permissions.hasScreenContent
        readiness.speechRecognition = permissions.speechRecognitionStatus == .authorized
        readiness.requiresSpeechRecognition = companion.buddyDictationManager.requiresSpeechRecognitionPermission
        readiness.speechAuthorizationDenied = permissions.speechRecognitionStatus == .denied
            || permissions.speechRecognitionStatus == .restricted
        store.updateReadiness(readiness)
        loadAccountStatusesOnce(modelReady: readiness.accountReady)
    }

    /// Which account is connected is only known after asking the daemon, and setup never did:
    /// after reopening Picky the ready screen could not name the account. Ask once, when the
    /// model list proves the daemon answers, so a slow start is not shown as a failed account.
    private func loadAccountStatusesOnce(modelReady: Bool) {
        guard modelReady, !didLoadAccountStatuses else { return }
        didLoadAccountStatuses = true
        oauth.refreshAll()
    }

    @discardableResult
    func admitRequest() -> Bool {
        companion.permissions.refresh()
        refreshReadiness()
        // Previously configured users can submit while the first model list loads.
        // Only a confirmed missing/failed account should reopen setup for them.
        let checkingExistingSetup = store.progress.isCompleted && store.readiness.modelState == .checking
        guard store.readiness.permissionsReady && (store.readiness.canStartRequests || checkingExistingSetup) else {
            store.requestPresentation()
            return false
        }
        return true
    }

    var actions: PickyOnboardingActions {
        var actions = PickyOnboardingActions()
        actions.refreshModels = { [weak self] in self?.companion.refreshMainAgentModelOptions() }
        actions.requestMicrophone = { [weak self] in self?.requestMicrophone() }
        actions.requestSpeechRecognition = { [weak self] in self?.requestSpeechRecognition() }
        actions.requestAccessibility = { [weak self] in
            _ = WindowPositionManager.requestAccessibilityPermission()
            self?.companion.permissions.refresh()
        }
        actions.requestScreenRecording = { [weak self] in
            _ = WindowPositionManager.requestScreenRecordingPermission()
            self?.companion.permissions.refresh()
        }
        actions.requestScreenContent = { [weak self] in self?.companion.permissions.requestScreenContent() }
        actions.restart = { [weak self] in self?.confirmRestart() }
        actions.openSamplePage = { [weak self] in self?.openSamplePage() }
        actions.retryPractice = { [weak self] in self?.openSamplePage(afterFailure: true) }
        actions.copyExample = { [weak self] in self?.environment.copyText(L10n.t("onboarding.practice.example.text")) }
        actions.retrySave = { [weak self] in self?.store.retryPersistence() }
        actions.continueLater = { [weak self] in
            self?.store.endRepair()
            self?.dismissHub()
        }
        actions.openConversation = { [weak self] in self?.openConversation() }
        actions.openSettings = { [weak self] in self?.navigator.showSettings(group: .general) }
        actions.openHelp = { [weak self] in self?.navigator.select(.guides) }
        actions.quickInputShortcutLabel = quickInputShortcutLabel
        actions.dismiss = { [weak self] in self?.dismissHub() }
        return actions
    }

    func openConversation() {
        store.returnToConversation()
        navigator.showConversation(replyDate: store.firstReplyDate)
        showHub()
    }

    /// The guides feed starts with the voice guide, so voice is learned there
    /// rather than behind a configuration page.
    func openVoicePractice() {
        navigator.select(.guides)
        showHub()
    }

    func prepareFirstPickle() {
        // Choosing a workflow is still explicit. Opening this page creates no task.
        navigator.select(.quickStart)
        showHub()
    }

    /// The only place the practice is armed: after the gate passed and the page
    /// really opened. A failed open is shown and leaves the step as it was.
    private func openSamplePage(afterFailure: Bool = false) {
        guard admitRequest() else { return }
        guard store.stage == .ready || store.stage == .practice else { return }
        guard let url = environment.sampleURL(), environment.openURL(url) else {
            store.noteSampleOpenFailed(L10n.t("onboarding.sample.openFailed"))
            return
        }
        store.noteSampleOpened()
        store.beginPractice()
        if afterFailure { store.dismissFailedRequests() }
    }

    private func requestMicrophone() {
        guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return }
        if AVCaptureDevice.authorizationStatus(for: .audio) == .denied
            || AVCaptureDevice.authorizationStatus(for: .audio) == .restricted {
            openPrivacySettings("Microphone")
            return
        }
        Task {
            _ = try? await PickySystemPermissionGateway.shared.requestMicrophoneAccess()
            companion.permissions.refresh()
        }
    }

    private func requestSpeechRecognition() {
        guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return }
        if companion.permissions.speechRecognitionStatus == .denied
            || companion.permissions.speechRecognitionStatus == .restricted {
            openPrivacySettings("SpeechRecognition")
            return
        }
        Task {
            _ = try? await PickySystemPermissionGateway.shared.requestSpeechRecognitionAuthorization()
            companion.permissions.refresh()
        }
    }

    private func openPrivacySettings(_ pane: String) {
        guard let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_\(pane)") else { return }
        NSWorkspace.shared.open(url)
    }

    private func confirmRestart() {
        guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return }
        let alert = NSAlert()
        alert.messageText = L10n.t("footer.restart.title")
        alert.informativeText = L10n.t("footer.restart.body")
        alert.addButton(withTitle: L10n.t("common.restart"))
        alert.addButton(withTitle: L10n.t("common.cancel"))
        guard alert.runModal() == .alertFirstButtonReturn else { return }
        PickyRelauncher.relaunchAndTerminate()
    }
}
