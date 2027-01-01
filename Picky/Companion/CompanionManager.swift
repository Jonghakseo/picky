//
//  CompanionManager.swift
//  Picky
//
//  Central state manager for the companion voice mode. Owns the push-to-talk
//  pipeline (dictation manager + global shortcut monitor + overlay) and
//  exposes observable voice state for the panel UI.
//

import AppKit
import Combine
import Foundation
import OSLog
import SwiftUI

// Shared only by CompanionManager's speech-lifecycle extension; the manager remains
// the sole mutable owner of speech state.
enum PickySpeechPollResult {
    case speaking
    case finished
    case timedOut
    case inactive
}

@MainActor
final class CompanionManager: ObservableObject {
    // Internal (not private) so tests can derive waits from the real value
    // instead of hardcoding sleeps tuned to it.
    static let minimumVoiceProcessingDisplayDuration: TimeInterval = 1.0
    /// How long the recognized-transcript bubble stays on screen after STT
    /// finishes. The agent may still be processing — the bubble auto-hides so
    /// it doesn't sit on the cursor for the entire response wait.
    // Used by the main-turn lifecycle extension; state ownership remains here.
    static let recognizedTranscriptVisibleDuration: TimeInterval = 3.0
    /// Mutated only by CompanionManager and its lifecycle extensions.
    @Published var voiceState: CompanionVoiceState = .idle {
        didSet { updateMainCancelPillPresentation() }
    }
    @Published private(set) var lastTranscript: String?
    /// Mutated only by CompanionManager and its main-turn lifecycle extension.
    @Published var currentVoicePromptPreview: String?
    /// Mutated only by CompanionManager and its main-turn lifecycle extension.
    @Published var voicePromptBubbleState: CompanionVoicePromptBubbleState = .hidden {
        didSet {
            // Any transition into .hidden (whether from finishAwaitingAgentResponse,
            // a fresh PTT, or the presentation reducer) makes the auto-hide task
            // redundant. Cancel it so we don't race a stale hide against a future
            // .recognized state from the next utterance.
            if case .hidden = voicePromptBubbleState {
                voicePromptBubbleAutoHideTask?.cancel()
                voicePromptBubbleAutoHideTask = nil
            }
        }
    }
    /// Mutated only by CompanionManager and its main-turn lifecycle extension.
    @Published var latestAgentSessionSummary: String?
    @Published private(set) var isProgressiveResponseVisible = false
    @Published private(set) var hasActiveVisualNarration = false
    /// Which reply or visual narration segment `latestAgentSessionSummary` belongs to. The cursor
    /// bubble keys its layout cache on it.
    @Published private(set) var responseBubbleContentIdentity: String?
    /// The sentence of `latestAgentSessionSummary` the voice is reading, nil while nothing is spoken.
    @Published private(set) var responseBubbleReadingPosition: PickyResponseReadingPosition?
    @Published private(set) var hasActivePointVisualNarration = false
    /// Main-agent transcript, Pi session location, and model options. Observe
    /// it directly from views.
    let mainConversation = PickyMainAgentConversationStore()
    /// Live turn presence (activity chips, pending extension-UI question).
    /// Observe it directly from views.
    let mainActivity = PickyMainAgentActivityStore()
    let mainTasks = PickyMainTaskStore()
    /// Alarms set with `picky alarm-add`; the HUD shows the ringing and missed ones.
    let alarms = PickyAlarmStore()
    @Published private(set) var isSendingDirectMessage = false
    @Published private(set) var isResettingMainAgentSession = false
    @Published private(set) var directMessageError: String?
    /// Owner of the macOS permission flags. Observe it directly from views;
    /// CompanionManager only reacts to its transitions (event tap, cursor overlay).
    let permissions: PickyPermissionMonitor
    var requestReadinessGate: (() -> Bool)?
    var onboarding: PickyOnboardingRequestTracker?
    /// Single owner of the Companion-side armed screen-context target.
    let screenContextTarget: PickyScreenContextTargetController

    /// Screen location (global AppKit coords) of a highlighted UI point;
    /// observed by BlueCursorView to trigger the flight animation.
    @Published var detectedElementScreenLocation: CGPoint?
    /// The display frame (global AppKit coords) of the screen the detected
    /// element is on, so BlueCursorView knows which screen overlay should animate.
    @Published var detectedElementDisplayFrame: CGRect?
    /// Custom speech bubble text for the pointing animation. When set,
    /// BlueCursorView uses this instead of a random pointer phrase.
    @Published var detectedElementBubbleText: String?
    /// How long the buddy should keep the pointer bubble visible after arriving.
    @Published var detectedElementDisplayDuration: TimeInterval?
    /// Whether this visit is the last in its sequence and should spring back to the real cursor.
    @Published var detectedElementReturnsToCursor = true
    /// Keeps the final annotation target in place until its streamed turn settles.
    @Published var detectedElementParksAtTarget = false
    /// Stable id for the active pointer animation. Every delayed BlueCursorView
    /// callback validates this id before mutating or clearing pointer state.
    @Published var detectedElementPointerID: String?
    /// Resolved AI annotations, rendered independently from user ink and pointer animation.
    @Published private(set) var agentAnnotations: [PickyAgentAnnotation] = []
    /// True only while settled annotations remain visible and can be explicitly dismissed.
    @Published private(set) var showsAgentAnnotationDismissControl = false
    /// Most recent main-agent context submitted by this app and the newest overlay
    /// generation accepted for it. Overlay events from an older capture must not
    /// guide the user against a newer desktop state.
    /// Read and written by CompanionManager+AgentAnnotationOverlay.swift, which is
    /// why the overlay/annotation state below is internal rather than private.
    var latestOverlayContextID: String?
    var latestOverlayContextGeneration = 0
    /// Exact app-local screenshot samples for the latest overlay context, keyed
    /// by both screen id and screenshot id. Never serialized to agentd.
    var latestOverlayScreenshotsByID: [String: PickyScreenshotContext] = [:]
    /// App/window/URL identity captured with the exact screenshots above. The scene
    /// monitor keeps this app-local and never extends the app-agentd protocol.
    var latestAnnotationSceneBaseline: PickyAnnotationSceneBaseline?
    var activeAnnotationSceneIdentity: PickyAnnotationSceneIdentity?
    private var projectedAnnotationSceneIdentity: PickyAnnotationSceneIdentity?
    let annotationSceneMonitor: PickyAnnotationSceneMonitor?
    /// Stable base palette for each streamed context-generation/screen. Individual
    /// shapes may override it only when local contrast falls below the threshold.
    var annotationBasePaletteByTurnScreen: [String: PickyAnnotationPaletteRole] = [:]
    let replaceTextSamples = PickyReplaceTextSampleStore()
    let guideMode = PickyGuideModeCoordinator()
    private var projectedAgentAnnotations: [PickyAgentAnnotation] = []

    let buddyDictationManager: BuddyDictationManager
    /// Per-Pickle composer mic. Shares the dictation engine with global PTT but
    /// fills a composer draft instead of dispatching a voice turn.
    let composerDictation: PickyComposerDictationController
    let globalPushToTalkShortcutMonitor = GlobalPushToTalkShortcutMonitor()
    let globalShortcutArbiter = PickyGlobalShortcutArbiter()
    var quickInputDoubleTapDetector: QuickInputDoubleTapDetector {
        globalShortcutArbiter.quickInputDetector
    }
    let overlayWindowManager = OverlayWindowManager()
    /// Single owner of overlay visibility reasons, the on-screen flag, and the
    /// transient-hide timer. CompanionManager only calls its mutators.
    let overlayVisibility: PickyOverlayVisibilityController
    let mainAgentIdentity: PickyMainAgentIdentityStore
    let quickInputPanelManager: QuickInputPanelManager
    let mainQuestionPanelManager: PickyMainQuestionPanelManager
    let mainCancelPillPanelManager = PickyMainCancelPillPanelManager()
    // Response text is now displayed inline on the cursor overlay via
    // streamingResponseText, so no separate response overlay manager is needed.

    /// Both events (`agentClient.events`) and outbound commands
    /// (`agentClient.send` / `agentClient.submit`) flow through a single
    /// `PickyAgentClient`. In production this is the shared
    /// `PickyAgentClientRouter` so session-scoped commands (steer, followUp,
    /// abort…) reach the right child daemon for sessions that live outside
    /// the primary daemon, AND so server-side unicast responses to
    /// Companion-issued requests (e.g. `listMainAgentModels`) arrive on the
    /// same connection Companion is listening on. The router's multi-
    /// subscriber events stream lets the HUD viewModel subscribe to the
    /// same instance without fighting over a single AsyncStream consumer.
    // Access is internal only for the main-turn lifecycle extension; CompanionManager
    // remains the sole owner of commands sent through this client.
    let agentClient: any PickyAgentClient
    /// Wakes a Pickle's child on the intents this manager sees first: push-to-talk and Quick Input.
    private let warmHints: PickySessionWarmHintController
    /// `true` when `CompanionManager` owns the `agentClient` and is
    /// responsible for its lifecycle. `false` when the client is shared
    /// with another owner (in production the HUD's
    /// `hudAgentClientRouter`) — in that case `stop()` must NOT disconnect,
    /// otherwise it would tear down the primary daemon socket AND every
    /// cached child connection out from under the HUD viewModel. Tests
    /// and headless harnesses that pass their own fake client take the
    /// default (`true`) so the existing teardown behavior is preserved.
    private let ownsAgentClientLifecycle: Bool
    // Shared with the agent-event lifecycle extension for authoritative target cleanup.
    let selectionStore: PickySessionSelectionStoring
    private let transcriptionProviderFactory: (PickySettings) -> any BuddyTranscriptionProvider
    private let speechPlaybackProviderFactory: (PickySettings) -> any PickySpeechPlaybackProvider
    private let interactionTimerScheduler: any PickyInteractionTimerScheduling
    // Mutated only by CompanionManager; read and driven by its speech-lifecycle extension.
    var speechPlaybackProvider: any PickySpeechPlaybackProvider { didSet { speechPlaybackProvider.setPlaybackMilestoneHandler(onSpeechPlaybackMilestone) } }
    var onSpeechPlaybackMilestone: ((PickySpeechPlaybackMilestone) -> Void)? { didSet { speechPlaybackProvider.setPlaybackMilestoneHandler(onSpeechPlaybackMilestone) } } // picky-debug latency
    private var appliedVoiceProviderSettings: PickyVoiceProviderSettings
    var ttsPlaybackEnabled: Bool
    private let speechWatchdogTimeoutOverride: TimeInterval?
    let voiceContextCaptureCoordinator: PickyVoiceContextCaptureCoordinator
    let voiceContextCapturePipeline: PickyVoiceContextCapturePipeline
    private var armedPickleDispatchMode: PickyArmedPickleDispatchMode
    /// Mirrors the persisted screen-context scope so overlay views can gate the
    /// capture-context border to the display(s) that will actually be captured.
    @Published private(set) var screenContextScope: PickyScreenContextScope
    /// Mirrors the persisted "attach screenshots only when drawn" toggle so the
    /// capture-context border tracks the per-screen ink attachment gate.
    @Published private(set) var attachScreenshotsOnlyWhenInked: Bool
    /// Per-turn display choices from the status pill; manual choices override scope and ink gating.
    @Published var screenContextDisplayOverrides: PickyScreenContextDisplayOverrides = [:]
    /// Physical display containing the pointer, updated only when the pointer crosses displays.
    @Published var screenContextFocusedDisplayID: CGDirectDisplayID?
    let quickInputScreenContext = PickyQuickInputScreenContextController()

    init(
        agentClient: any PickyAgentClient = LocalStubPickyAgentClient(),
        ownsAgentClientLifecycle: Bool = true,
        selectionStore: PickySessionSelectionStoring = PickyUserDefaultsSessionSelectionStore.shared,
        buddyDictationManager: BuddyDictationManager? = nil,
        speechPlaybackProvider: (any PickySpeechPlaybackProvider)? = nil,
        initialSettings: PickySettings? = nil,
        transcriptionProviderFactory: ((PickySettings) -> any BuddyTranscriptionProvider)? = nil,
        speechPlaybackProviderFactory: ((PickySettings) -> any PickySpeechPlaybackProvider)? = nil,
        interactionTimerScheduler: (any PickyInteractionTimerScheduling)? = nil,
        voiceContextCaptureCoordinator: PickyVoiceContextCaptureCoordinator? = nil,
        inkCaptureCoordinator: any PickyInkCaptureCoordinating = PickyInkCaptureCenter.shared,
        appearanceStore: PickyAppearanceStore? = nil,
        fontScaleStore: PickyAppFontScaleStore? = nil,
        mainAgentIdentity: PickyMainAgentIdentityStore? = nil,
        speechWatchdogTimeout: TimeInterval? = nil,
        armedPickleDispatchMode: PickyArmedPickleDispatchMode? = nil,
        annotationSceneMonitor: PickyAnnotationSceneMonitor? = nil,
        permissions: PickyPermissionMonitor? = nil
    ) {
        self.permissions = permissions ?? PickyPermissionMonitor()
        let resolvedInitialSettings = initialSettings
            ?? PickyLegacyCursorPreferenceMigration.applyIfNeeded(store: PickySettingsStore())
        self.mainAgentIdentity = mainAgentIdentity ?? PickyMainAgentIdentityStore(initialSettings: resolvedInitialSettings)
        self.isCursorPreferenceEnabled = resolvedInitialSettings.cursor.showPiCursor
        let resolvedTranscriptionProviderFactory = transcriptionProviderFactory
            ?? { BuddyTranscriptionProviderFactory.makeDefaultProvider(settings: $0) }
        let resolvedSpeechPlaybackProviderFactory = speechPlaybackProviderFactory
            ?? { PickySpeechPlaybackProviderFactory.makeDefaultProvider(settings: $0) }
        self.agentClient = agentClient
        self.warmHints = PickySessionWarmHintController(sendCommand: { try await agentClient.send($0) })
        self.ownsAgentClientLifecycle = ownsAgentClientLifecycle
        self.selectionStore = selectionStore
        let overlayVisibility = PickyOverlayVisibilityController()
        self.overlayVisibility = overlayVisibility
        self.screenContextTarget = PickyScreenContextTargetController(
            selectionStore: selectionStore,
            overlayVisibility: overlayVisibility
        )
        self.transcriptionProviderFactory = resolvedTranscriptionProviderFactory
        self.speechPlaybackProviderFactory = resolvedSpeechPlaybackProviderFactory
        self.interactionTimerScheduler = interactionTimerScheduler ?? PickyTaskInteractionTimerScheduler()
        let resolvedDictationManager = buddyDictationManager ?? BuddyDictationManager(
            transcriptionProvider: resolvedTranscriptionProviderFactory(resolvedInitialSettings)
        )
        self.buddyDictationManager = resolvedDictationManager
        self.composerDictation = PickyComposerDictationController(driver: resolvedDictationManager)
        self.speechPlaybackProvider = speechPlaybackProvider ?? resolvedSpeechPlaybackProviderFactory(resolvedInitialSettings)
        self.appliedVoiceProviderSettings = PickyVoiceProviderSettings(resolvedInitialSettings)
        self.ttsPlaybackEnabled = speechPlaybackProvider == nil ? resolvedInitialSettings.ttsEnabled : true
        self.speechWatchdogTimeoutOverride = speechWatchdogTimeout
        let resolvedVoiceContextCaptureCoordinator = voiceContextCaptureCoordinator ?? PickyVoiceContextCaptureCoordinator()
        self.voiceContextCaptureCoordinator = resolvedVoiceContextCaptureCoordinator
        self.voiceContextCapturePipeline = PickyVoiceContextCapturePipeline(
            coordinator: resolvedVoiceContextCaptureCoordinator
        )
        self.armedPickleDispatchMode = armedPickleDispatchMode ?? resolvedInitialSettings.armedPickleDispatchMode
        self.screenContextScope = resolvedInitialSettings.screenContextScope
        self.attachScreenshotsOnlyWhenInked = resolvedInitialSettings.attachScreenshotsOnlyWhenInked
        self.annotationSceneMonitor = annotationSceneMonitor
            ?? (PickyRuntimeEnvironment.isRunningUnitTests ? nil : PickyAnnotationSceneMonitor())
        self.inkCaptureCoordinator = inkCaptureCoordinator
        // One store for every surface beside the pointer, so they flip together.
        let resolvedAppearanceStore = appearanceStore ?? PickyAppearanceStore()
        self.quickInputPanelManager = QuickInputPanelManager(
            appearanceStore: resolvedAppearanceStore,
            fontScaleStore: fontScaleStore,
            mainAgentIdentity: self.mainAgentIdentity
        )
        self.mainQuestionPanelManager = PickyMainQuestionPanelManager(
            appearanceStore: resolvedAppearanceStore,
            fontScaleStore: fontScaleStore,
            mainAgentIdentity: self.mainAgentIdentity
        )
        overlayWindowManager.followAppearance(of: resolvedAppearanceStore)
        mainCancelPillPanelManager.followAppearance(of: resolvedAppearanceStore)
        self.overlayVisibility.windowEffects = PickyOverlayWindowEffects(
            show: { [weak self] in
                guard let self else { return }
                guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return }
                overlayWindowManager.showOverlay(onScreens: NSScreen.screens, companionManager: self)
            },
            hide: { [weak self] in self?.overlayWindowManager.hideOverlay() },
            fadeOutAndHide: { [weak self] in self?.overlayWindowManager.fadeOutAndHideOverlay() }
        )
        self.mainActivity.onLiveTurnPresenceChanged = { [weak self] in
            self?.updateMainCancelPillPresentation()
        }
        self.mainTasks.send = { [weak self] command in try await self?.agentClient.sendAwaitingError(command, timeout: 1.0) ?? nil }
        self.quickInputPanelManager.attachMainTasks(mainTasks)
        self.alarms.send = { [weak self] command in try await self?.agentClient.sendAwaitingError(command, timeout: 2.0) ?? nil }
        self.alarms.onRing = { [weak self] alarm, isReminder in
            guard let self else { return }
            // The chime always plays; the message is said once, and only when it interrupts nothing.
            PickyAlarmRingPresenter.present(alarm, isReminder: isReminder,
                isIdle: voiceState == .idle && pendingAgentResponseStartedAt == nil && !shouldSuppressSpokenAudioForVoiceInput,
                say: ttsPlaybackEnabled ? { self.speakSystemMessage($0) } : { self.reduceVoiceInteraction(.textReply(text: $0)); self.scheduleTransientHideIfNeeded() })
        }
        self.inkCaptureCoordinator.onStateChange = { [weak self] state in
            // Capture commands and the CGEvent tap both run on the main run loop.
            MainActor.assumeIsolated {
                guard let self else { return }
                if self.inkOverlayStore.update(state) {
                    self.overlayVisibility.setLocalReason(.activeInkCapture, visible: state.isActive)
                }
            }
        }
        self.inkCaptureCoordinator.shouldPassThroughMouseEvent = { [weak self] point, source in
            self?.shouldPassThroughInkMouseEvent(point: point, source: source) == true
        }
        self.annotationSceneMonitor?.onOutput = { [weak self] output in
            self?.applyAnnotationSceneMonitorOutput(output)
        }
        resolvedDictationManager.bindMainAgentIdentity(self.mainAgentIdentity)
        mainConversationCancellable = mainConversation.$messages
            .dropFirst()
            .sink { [weak self] messages in
                self?.quickInputPanelManager.updateRecentMessages(messages)
            }
    }

    /// The currently running AI response task, if any. Cancelled when the user
    /// speaks again so a new response can begin immediately.
    var currentResponseTask: Task<Void, Never>?
    // Owned by CompanionManager; installed and cancelled by its agent-event lifecycle extension.
    var agentEventTask: Task<Void, Never>?
    private var directMessageContinuations: [UUID: CheckedContinuation<Bool, Never>] = [:]
    let inkCaptureCoordinator: any PickyInkCaptureCoordinating
    let pendingInkCaptures = PickyPendingInkCaptureStore()
    var voiceInputTargetSnapshotsByInputID: [UUID: PickyVoiceInputTargetSnapshot] = [:]
    var invalidatedVoiceInputIDs = Set<UUID>()
    var screenContextDisplayOverridesByTextInputID: [UUID: PickyScreenContextDisplayOverrides] = [:]
    var screenContextDisplaySelectionSnapshotsByTextInputID: [UUID: PickyScreenContextDisplaySelectionSnapshot] = [:]
    /// The message a typed main-agent message replies to, until its context is captured.
    var replyByTextInputID: [UUID: PickyReplyReference] = [:]
    private var failedQuickInputInkCapture: PickyInkCapture?
    var screenContextControlHitTest: (CGPoint) -> Bool = { _ in false }
    /// True when the point sits over visibly rendered HUD chrome (dock rail,
    /// conversation card, toast). Wired by the app to the HUD overlay manager.
    var hudInkPassThroughHitTest: (CGPoint) -> Bool = { _ in false }
    var onFocusPickleShortcut: (CGPoint) -> Void = { _ in }
    /// Monotonic marker for observing when queued interaction events have published.
    private(set) var interactionProjectionSequence: UInt64 = 0
    lazy var interactionCoordinator: PickyInteractionCoordinator = {
        let effectRunner = CompanionInteractionEffectRunner(
            manager: self,
            captureTextContext: { [weak self] in self?.runCaptureTextContextEffect(inputID: $0, text: $1) },
            submitText: { [weak self] in self?.runSubmitTextEffect(inputID: $0, context: $1, text: $2) },
            captureVoiceContext: { [weak self] in self?.runCaptureVoiceContextEffect(inputID: $0, transcript: $1, targetSessionID: $2) },
            submitMain: { [weak self] in self?.runSubmitMainEffect(inputID: $0, transcript: $1, context: $2) },
            followUpPickle: { [weak self] in self?.runFollowUpPickleEffect(inputID: $0, sessionID: $1, transcript: $2, context: $3) },
            scheduleMinimumDisplay: { [weak self] in self?.runMinimumDisplayTimerEffect(timerID: $0, speechID: $1, inputID: $2, delay: $3) },
            speak: { [weak self] in self?.runSpeakEffect(speechID: $0, text: $1, contextID: $2) },
            prefetchSpeech: { [weak self] in self?.runPrefetchSpeechEffect(text: $0) },
            stopSpeech: { [weak self] in self?.stopCurrentInteractionSpeech(speechID: $0) },
            scheduleAnnotationReveal: { [weak self] in self?.runAnnotationRevealEffect(id: $0, delay: $1) },
            scheduleAnnotationRecoveryExpiry: { [weak self] in self?.runAnnotationRecoveryExpiryEffect(identity: $0, delay: $1) }
        )
        let coordinator = PickyInteractionCoordinator(
            envelopeMaker: PickyInteractionStaticEnvelopeMaker(),
            effectRunner: effectRunner
        )
        coordinator.onProjectionPublished = { [weak self] sequence, projection in
            self?.interactionProjectionSequence = sequence
            self?.applyInteractionProjection(projection)
        }
        return coordinator
    }()

    private var shortcutTransitionCancellable: AnyCancellable?
    /// Where the voice shortcut's press that is still down went (`PickyVoiceShortcutRoutePolicy`).
    private var voiceShortcutRoute = PickyVoiceShortcutRoutePolicy.State()
    /// The virtual meeting's conversation, which may take the voice shortcut while it runs; one that starts stops the main Picky's speech.
    weak var virtualMeetingShortcut: (any PickyVirtualMeetingShortcutTarget)? { didSet { virtualMeetingShortcut?.onConversationStarts = { [weak self] in self?.stopSpeakingForVirtualMeeting() } } }
    private var quickInputDoubleTapCancellable: AnyCancellable?
    var focusPickleShortcutCancellable: AnyCancellable?
    private var mainQuestionPanelCancellable: AnyCancellable?
    private var mainCancelPillKeyWindowObservers: [NSObjectProtocol] = []
    /// Command ids currently awaiting an answer rejection from agentd. Their
    /// correlated error events keep the question panel open instead of taking
    /// the global connection-loss cleanup path.
    private var pendingMainQuestionAnswerCommandIDs = Set<String>()
    /// Cancellation rejections are delivered both to `sendAwaitingError` and
    /// the general event stream. Keep their errors from clearing a still-running
    /// turn before the cancellation attempt can restore a retryable pill.
    var pendingMainTurnCancellationCommandIDs = Set<String>()
    /// A router may resume the cancellation waiter before its broadcast event
    /// reaches this manager. Command ids are UUIDs, so retaining the completed
    /// ids prevents that later copy from being mistaken for a connection-wide
    /// failure without risking a future command collision.
    var completedMainTurnCancellationCommandIDs = Set<String>()
    /// Deferred clear for the cursor activity chips. The daemon emits a clear
    /// (`mainActivityUpdated(nil)`) at turn terminal, right before the reply. We
    /// hold the chips a short beat so they linger beside the response bubble and
    /// fade, instead of vanishing the instant the response appears. A fresh
    /// activity or a hard reset cancels it.
    private var shortcutCaptureObserver: NSObjectProtocol?
    /// Tracks how many `ShortcutCaptureRecorder` instances are currently in
    /// capture mode. While > 0 the global PTT monitor and Quick Input
    /// detector are paused so the user can press their existing shortcut to
    /// rebind it without dismissing the Settings panel or triggering a voice
    /// session.
    private var activeShortcutCaptureCount: Int = 0
    private var voiceStateCancellable: AnyCancellable?
    private var dictationErrorCancellable: AnyCancellable?
    private var settingsChangeCancellable: AnyCancellable?
    private var permissionCancellables = Set<AnyCancellable>()
    var sessionProjectionTransitionCancellables = Set<AnyCancellable>()
    var sessionProjectionTransitionSource: PickySessionProjectionTransitionPublisher?
    private var mainConversationCancellable: AnyCancellable?
    private var pendingKeyboardShortcutStartTask: Task<Void, Never>?
    // Lifecycle task state is mutable only through CompanionManager's extensions.
    // Internal visibility permits those coherent responsibilities to stay in named files.
    var responseStateTask: Task<Void, Never>?
    var deferredInteractionSpeechTask: Task<Void, Never>?
    var deferredFinishAwaitingAgentResponseTask: Task<Void, Never>?
    var deferredFinishAwaitingAgentResponseSessionID: String?
    /// Caps how long the recognized-transcript bubble lingers after STT.
    var voicePromptBubbleAutoHideTask: Task<Void, Never>?
    struct ArmedPickleDispatch {
        let token: UUID
        let generation: UInt64
        var contextID: String?
    }

    // Shared only with CompanionManager+MainTurnLifecycle.swift.
    struct MainTurnCancellation {
        let shouldSettleLocalState: Bool
        let followUpSessionID: String?
        let generation: UInt64
        let armedPickleDispatchToken: UUID?
    }

    /// Increments when a new main turn starts so late cancellation completions
    /// cannot reset that newer turn's local projection.
    var mainTurnGeneration: UInt64 = 0
    /// Identity of the armed Pickle dispatch currently capturing or awaiting
    /// agentd. Its token prevents stale capture completions and settled events
    /// from affecting a newer armed Pickle turn.
    var activeArmedPickleDispatch: ArmedPickleDispatch?

    var voiceInteractionState = PickyVoiceInteractionState()
    var activeSpeechID: UUID?
    private var quickReplyTTSDeduplicator = PickyQuickReplyTTSDeduplicator()
    var interactionSpeechID: UUID?
    var interactionVoiceInputID: UUID?
    /// Tracks the physical push-to-talk hold separately from dictation state so
    /// audio stays suppressed even if recording fails before the key is released.
    var isPushToTalkShortcutHeld = false
    /// Suppresses local spoken audio while the user is starting, holding,
    /// or finalizing voice input. If a voice-owned reply arrives during the
    /// finalizing→idle transition, speech is deferred briefly rather than failed
    /// so fast agent replies are not dropped by the tail of the same utterance.
    var isVoiceInputAudioSuppressionActive = false
    var pendingAgentResponseStartedAt: Date? {
        didSet { updateMainCancelPillPresentation() }
    }
    /// Follow-up destination while Picky owns the pending delivery. Voice uses
    /// its utterance snapshot; Quick Input releases its target after a successful
    /// handoff so main-turn cancellation cannot stop independent Pickle work.
    var activeMainTurnFollowUpSessionID: String? {
        didSet { updateMainCancelPillPresentation() }
    }
    /// Voice follow-up target captured at PTT press time and used by the response
    /// task to route the utterance. Exposed read-only at module scope so tests can
    /// guard the race-condition fix in `updateVoicePresentation` (see also the
    /// regression test in PickyCompanionManagerTests). Mutate only via
    /// `setVoiceFollowUpSessionIDForCurrentUtterance(_:)`.
    private(set) var voiceFollowUpSessionIDForCurrentUtterance: String?

    @Published private(set) var isQuickInputPanelVisible: Bool = false
    /// The frame of the screen that shows the main question panel, nil while no question is up. See
    /// `PickyMainQuestionPanelManager.onPresentedScreenFrameChange`.
    @Published private(set) var mainQuestionPanelScreenFrame: CGRect?
    @Published private(set) var isWaitingForCursorResponse: Bool = false {
        didSet { updateMainCancelPillPresentation() }
    }
    let inkOverlayStore = PickyInkOverlayStore()
    var inkOverlayState: PickyInkOverlayState { inkOverlayStore.latestState }

    /// Whether the cursor overlay windows should exist at all. Sourced from
    /// Settings → Cursor → "Show Picky cursor" (`cursor.showPiCursor`) — the
    /// same key the rendering layer (`BlueCursorView`) reads — so the window
    /// lifecycle and rendering can never disagree. Refreshed on settings save.
    var isCursorPreferenceEnabled: Bool

    func makePiOAuthLoginRunner() -> PickyPiOAuthLoginRunning {
        PickyPiOAuthLoginAgentRunner(client: agentClient)
    }

    /// Applies the "Show Picky cursor" preference to the overlay window
    /// lifecycle. Turning it off tears every overlay reason down immediately;
    /// turning it back on restores the always-on cursor once permissions allow.
    func applyCursorPreferenceFromSettings(_ settings: PickySettings) {
        let enabled = settings.cursor.showPiCursor
        guard enabled != isCursorPreferenceEnabled else { return }
        isCursorPreferenceEnabled = enabled
        overlayVisibility.cancelTransientHide()

        if enabled {
            if permissions.allGranted {
                overlayVisibility.setLocalReason(.cursorPreferenceEnabled, visible: true)
            }
        } else {
            overlayVisibility.clearAllReasons(animatedHide: false)
        }
    }

    func start() {
        if !PickyRuntimeEnvironment.isRunningUnitTests {
            bindAgentEvents()
            Task { await agentClient.connect() }
        }
        wireQuickInputPanel()
        wireMainQuestionPanel()
        wireMainCancelPill()
        guideMode.manager = self
        applyShortcutSpecsFromSettings()
        bindShortcutCaptureLifecycle()
        bindPermissionTransitions()
        if PickyRuntimeEnvironment.allowsUserEnvironmentEffects {
            permissions.refresh()
            print("🔑 Picky start — accessibility: \(permissions.hasAccessibility), screen: \(permissions.hasScreenRecording), mic: \(permissions.hasMicrophone), screenContent: \(permissions.hasScreenContent)")
            permissions.startPolling()
        }
        bindVoiceStateObservation()
        bindDictationErrors()
        bindShortcutTransitions()
        bindQuickInputDoubleTap()
        quickInputScreenContext.bind(companion: self, panel: quickInputPanelManager)
        bindFocusPickleShortcut()
        screenContextTarget.bind()
        subscribeToSessionProjectionTransitions()
        bindSettingsChanges()
        // Show the cursor as soon as all permissions are available and the
        // cursor preference is enabled.
        if permissions.allGranted && isCursorPreferenceEnabled {
            overlayVisibility.setLocalReason(.cursorPreferenceEnabled, visible: true)
        }
    }

    func stop() {
        globalPushToTalkShortcutMonitor.stop()
        globalPushToTalkShortcutMonitor.eventArbiter = nil
        globalPushToTalkShortcutMonitor.eventTapDidReset = nil
        globalShortcutArbiter.reset()
        quickInputPanelManager.dismiss()
        mainQuestionPanelManager.dismiss()
        mainCancelPillPanelManager.dismiss()
        mainCancelPillKeyWindowObservers.forEach(NotificationCenter.default.removeObserver)
        mainCancelPillKeyWindowObservers.removeAll()
        cancelInkCapture()
        inkCaptureCoordinator.teardownEventTap()
        buddyDictationManager.cancelCurrentDictation()
        // Through the owner, so `isOverlayVisible` cannot disagree with the window.
        overlayVisibility.clearAllReasons(animatedHide: false)
        overlayVisibility.cancelTransientHide()
        annotationSceneMonitor?.stop()
        activeAnnotationSceneIdentity = nil

        currentResponseTask?.cancel()
        currentResponseTask = nil
        voiceContextCapturePipeline.cancelAll()
        responseStateTask?.cancel()
        responseStateTask = nil
        deferredFinishAwaitingAgentResponseTask?.cancel()
        deferredFinishAwaitingAgentResponseTask = nil
        deferredFinishAwaitingAgentResponseSessionID = nil
        activeSpeechID = nil
        quickReplyTTSDeduplicator = PickyQuickReplyTTSDeduplicator()
        speechPlaybackProvider.stopSpeaking()
        pendingAgentResponseStartedAt = nil
        currentVoicePromptPreview = nil
        reduceVoiceInteraction(.reset)
        agentEventTask?.cancel()
        agentEventTask = nil
        // Only tear down the agentClient if Companion owns it. When the
        // client is shared (in production, the HUD's router) the owner is
        // responsible for `disconnect()` — calling it from here would
        // also kill the HUD viewModel's primary socket + every cached
        // child connection.
        if ownsAgentClientLifecycle {
            agentClient.disconnect()
        }
        shortcutTransitionCancellable?.cancel()
        quickInputDoubleTapCancellable?.cancel()
        focusPickleShortcutCancellable?.cancel()
        mainQuestionPanelCancellable?.cancel()
        mainQuestionPanelCancellable = nil
        screenContextTarget.unbind()
        if let shortcutCaptureObserver {
            NotificationCenter.default.removeObserver(shortcutCaptureObserver)
            self.shortcutCaptureObserver = nil
        }
        activeShortcutCaptureCount = 0
        globalPushToTalkShortcutMonitor.isCapturePaused = false
        voiceStateCancellable?.cancel()
        dictationErrorCancellable?.cancel()
        settingsChangeCancellable?.cancel()
        permissionCancellables.removeAll()
        sessionProjectionTransitionCancellables.removeAll()
        permissions.stopPolling()
    }

    /// Accessibility gates the global event taps; the first fully granted state
    /// reveals the always-on cursor when the preference allows it.
    private func bindPermissionTransitions() {
        guard permissionCancellables.isEmpty else { return }
        permissions.accessibilityProbed
            .sink { [weak self] granted in
                guard let self else { return }
                if granted {
                    globalPushToTalkShortcutMonitor.start()
                    // Pre-warm the shared suppressing mouse tap so the first ink draw
                    // doesn't leak its opening mouse-down while a fresh tap is created.
                    inkCaptureCoordinator.ensureEventTapInstalled()
                } else {
                    globalPushToTalkShortcutMonitor.stop()
                    inkCaptureCoordinator.teardownEventTap()
                }
            }
            .store(in: &permissionCancellables)
        permissions.becameAllGranted
            .sink { [weak self] in
                guard let self, isCursorPreferenceEnabled else { return }
                overlayVisibility.setLocalReason(.cursorPreferenceEnabled, visible: true)
            }
            .store(in: &permissionCancellables)
    }

    /// Explicit user action from the post-narration annotation close control.
    /// Stop scene monitoring immediately; the reducer clear then removes projection state.
    func dismissAgentAnnotations() {
        guard showsAgentAnnotationDismissControl else { return }
        replaceTextSamples.reset()
        annotationBasePaletteByTurnScreen.removeAll()
        annotationSceneMonitor?.stop()
        activeAnnotationSceneIdentity = nil
        interactionCoordinator.accept(
            .agentAnnotationsRequested(mode: .clear, annotations: []),
            correlation: PickyInteractionCorrelation(source: .system)
        )
    }

    // MARK: - Private

    func shouldPassThroughInkMouseEvent(point: CGPoint, source: PickyInkCaptureSource) -> Bool {
        if screenContextControlHitTest(point) { return true }
        guard source == .text else { return false }
        if quickInputPanelManager.containsInteractiveGlobalPoint(point) { return true }
        // The HUD panel's frame reserves a transparent card-width column beside
        // the dock rail. Only visibly rendered chrome may claim the gesture; a
        // click on transparent pixels would fall through to the app underneath
        // and steal key focus mid-ink. Wired to the HUD overlay manager, which
        // tracks the SwiftUI-reported chrome frames per display.
        return hudInkPassThroughHitTest(point)
    }

    private func beginInkCapture(
        source: PickyInkCaptureSource,
        priorCapture: PickyInkCapture? = nil
    ) {
        // A fresh input is unrelated to a failed Quick Input retry. Only the
        // explicit retry path below is allowed to keep its prior user marks.
        if priorCapture == nil {
            failedQuickInputInkCapture = nil
        }
        interactionCoordinator.accept(.agentAnnotationsClearedForUserInput, correlation: PickyInteractionCorrelation(source: .text))
        if inkCaptureCoordinator.isActive {
            overlayVisibility.setLocalReason(.activeInkCapture, visible: true)
            return
        }
        if !inkCaptureCoordinator.begin(
            source: source,
            origin: NSEvent.mouseLocation,
            priorCapture: priorCapture
        ) {
            overlayVisibility.setLocalReason(.activeInkCapture, visible: false)
        }
    }

    private func cancelInkCapture() {
        failedQuickInputInkCapture = nil
        inkCaptureCoordinator.cancel()
        overlayVisibility.setLocalReason(.activeInkCapture, visible: false)
    }

    // Internal so tests can exercise production terminal-event teardown without
    // starting microphone hardware or the global event tap.
    func bindDictationErrors() {
        dictationErrorCancellable = buddyDictationManager.sessionEventPublisher
            .sink { [weak self] event in
                self?.handleDictationSessionEvent(event)
            }
    }

    func handleDictationSessionEvent(_ event: BuddyDictationSessionEvent) {
        // Composer mic sessions report to their own controller, never to the
        // cursor or the main-agent voice turn.
        if composerDictation.owns(inputID: event.inputID) { return }
        switch event {
        case .failed(let inputID, let message, _):
            guard let inputID else {
                guard interactionVoiceInputID == nil else { return }
                finishAwaitingAgentResponse(visibleText: message, spokenText: message)
                return
            }
            voiceContextCapturePipeline.cancel(inputID: inputID)
            interactionCoordinator.accept(
                .voiceStartFailed(message: message, inputID: inputID),
                correlation: PickyInteractionCorrelation(inputID: inputID, source: .voice)
            )
            reduceVoiceInteraction(.sttFailed(inputID: inputID, message: message))
            guard completeVoiceInteractionIfCurrent(inputID: inputID) else { return }
            // Nothing reached the armed Pickle (no speech, STT or microphone
            // failure), so its target stays armed for the next input, the same
            // as a discarded press. Only a delivery outcome changes the target.
            setVoiceFollowUpSessionIDForCurrentUtterance(nil, caller: "dictation-error")
            finishAwaitingAgentResponse(visibleText: message, spokenText: message)

        case .discarded(let inputID):
            guard let inputID else { return }
            voiceContextCapturePipeline.cancel(inputID: inputID)
            interactionCoordinator.accept(
                .voiceStartFailed(message: "Voice input discarded", inputID: inputID),
                correlation: PickyInteractionCorrelation(inputID: inputID, source: .voice)
            )
            reduceVoiceInteraction(.sttFailed(inputID: inputID, message: "Voice input discarded"))
            guard completeVoiceInteractionIfCurrent(inputID: inputID) else { return }
            setVoiceFollowUpSessionIDForCurrentUtterance(nil, caller: "dictation-discarded")
            updateVoicePresentation()
        }
    }

    func refreshMainAgentModelOptions() {
        mainConversation.refreshModelOptions(using: agentClient)
    }

    private func bindSettingsChanges() {
        settingsChangeCancellable = NotificationCenter.default.publisher(for: .pickySettingsDidSave)
            .receive(on: DispatchQueue.main)
            .sink { [weak self] _ in
                let settings = PickySettingsStore().load()
                self?.applyCursorPreferenceFromSettings(settings)
                self?.reloadVoiceProvidersFromSettings(settings)
                self?.armedPickleDispatchMode = settings.armedPickleDispatchMode
                self?.screenContextScope = settings.screenContextScope
                self?.attachScreenshotsOnlyWhenInked = settings.attachScreenshotsOnlyWhenInked
                self?.syncDaemonSettings(settings)
                self?.applyShortcutSpecsFromSettings(settings)
            }
    }

    func reloadVoiceProvidersFromSettings(_ settings: PickySettings = PickySettingsStore().load()) {
        let updatedVoiceProviderSettings = PickyVoiceProviderSettings(settings)
        guard updatedVoiceProviderSettings != appliedVoiceProviderSettings else { return }
        appliedVoiceProviderSettings = updatedVoiceProviderSettings

        buddyDictationManager.updateTranscriptionProvider(
            transcriptionProviderFactory(settings)
        )
        ttsPlaybackEnabled = settings.ttsEnabled
        if speechPlaybackProvider.isSpeaking {
            if let interactionSpeechID, isCurrentInteractionSpeechOutput(interactionSpeechID) {
                // Provider replacement is a real interruption. Settle the canonical
                // interaction state as well as the legacy voice presentation state so
                // a later projection cannot resurrect this reply bubble.
                stopCurrentInteractionSpeech(speechID: interactionSpeechID)
            } else {
                stopCurrentSpeech()
            }
        }
        speechPlaybackProvider = speechPlaybackProviderFactory(settings)
        print("🎛️ Voice settings applied — STT: \(settings.sttProvider.rawValue), TTS: \(settings.ttsEnabled ? settings.ttsProvider.rawValue : "off"), Azure STT language: \(settings.azureSTTPreferredLanguage.isEmpty ? "auto" : settings.azureSTTPreferredLanguage)")
    }

    func syncDaemonSettings(_ settings: PickySettings = PickySettingsStore().load()) {
        Task {
            // The default Pickle folder, the main agent's model, thinking level, fast mode, name,
            // disabled tools, and the Task models are core settings the daemon owns and applies
            // itself; PickyCoreSettingsMirror sends edits to it. (PickyMainAgentIdentityStore
            // still confirms a rename separately.)
            do {
                // A changed main model also changes what automatic means for each Task level.
                try await agentClient.send(PickyCommandEnvelope(type: .getMainTaskModelPresets))
            } catch {
                print("⚠️ Failed to refresh automatic Task models: \(error.localizedDescription)")
            }
            do {
                try await agentClient.send(PickyCommandEnvelope(
                    type: .setMainAgentTTSEnabled,
                    enabled: settings.ttsEnabled
                ))
                print("🔊 Picky tts enabled applied — \(settings.ttsEnabled)")
            } catch {
                print("⚠️ Failed to apply Picky tts enabled: \(error.localizedDescription)")
            }
        }
    }

    private func bindVoiceStateObservation() {
        voiceStateCancellable = buddyDictationManager.$isRecordingFromKeyboardShortcut
            .combineLatest(
                buddyDictationManager.$isRecordingFromMicrophoneButton,
                buddyDictationManager.$isFinalizingTranscript,
                buddyDictationManager.$isPreparingToRecord
            )
            .receive(on: DispatchQueue.main)
            .sink { [weak self] isKeyboardRecording, isMicrophoneRecording, isFinalizing, isPreparing in
                self?.updateVoicePresentation(
                    isKeyboardRecording: isKeyboardRecording,
                    isMicrophoneRecording: isMicrophoneRecording,
                    isFinalizing: isFinalizing,
                    isPreparing: isPreparing
                )
            }
    }

    // Internal (instead of private) so PickyCompanionManagerTests can replay the
    // PTT-released idle window where a race used to clear the captured target.
    func updateVoicePresentation(
        isKeyboardRecording: Bool? = nil,
        isMicrophoneRecording: Bool? = nil,
        isFinalizing: Bool? = nil,
        isPreparing: Bool? = nil
    ) {
        let isKeyboardRecording = isKeyboardRecording ?? buddyDictationManager.isRecordingFromKeyboardShortcut
        let isMicrophoneRecording = isMicrophoneRecording ?? buddyDictationManager.isRecordingFromMicrophoneButton
        let isSharedFinalizing = isFinalizing ?? buddyDictationManager.isFinalizingTranscript
        let isSharedPreparing = isPreparing ?? buddyDictationManager.isPreparingToRecord
        // The microphone-button source is the composer mic. It still mutes
        // speech playback, but it is not a cursor voice turn, so the shared
        // finalizing/preparing flags count only while the composer is idle.
        let composerOwnsDictation = isMicrophoneRecording
            || composerDictation.phase.isActive
            || buddyDictationManager.isMicrophoneButtonSessionBusy
        let isFinalizing = isSharedFinalizing && !composerOwnsDictation
        let isPreparing = isSharedPreparing && !composerOwnsDictation
        let isCapturing = isPushToTalkShortcutHeld || isKeyboardRecording
        let isVoiceInputActive = isCapturing || isMicrophoneRecording || isSharedFinalizing || isSharedPreparing
        updateVoiceInputAudioSuppression(isVoiceInputActive: isVoiceInputActive)

        // Align the voice machine with reality using semantic events only.
        // The cursor presentation itself is derived by
        // PickyCursorVoiceStatePolicy below, so a briefly stale machine can
        // no longer flicker the cursor.
        if isCapturing {
            if voiceInteractionState.phase != .pttInput, let interactionVoiceInputID {
                reduceVoiceInteraction(.pttPressed(inputID: interactionVoiceInputID, targetSessionID: voiceFollowUpSessionIDForCurrentUtterance))
            }
        } else if isFinalizing || isPreparing || pendingAgentResponseStartedAt != nil {
            if voiceInteractionState.phase == .idle {
                reduceVoiceInteraction(.loadingStarted(inputID: interactionVoiceInputID, transcript: currentVoicePromptPreview, targetSessionID: voiceFollowUpSessionIDForCurrentUtterance, now: Date(), promptBubbleVisibility: .visible))
            }
        } else if voiceInteractionState.phase != .speaking {
            reduceVoiceInteraction(.reset)
        }

        applyCursorVoicePresentation(
            isCapturingVoiceInput: isCapturing,
            isFinalizingTranscript: isFinalizing || isPreparing
        )

        // If the user pressed and released the hotkey without saying anything,
        // no response task runs — schedule the transient hide here so the overlay
        // doesn't get stuck. Only do this when no response is in flight, otherwise
        // the brief idle gap between recording and processing would prematurely hide the overlay.
        if voiceState == .idle, pendingAgentResponseStartedAt == nil {
            // Note: target ID reset is intentionally NOT done here. The reducer can
            // briefly report idle right after PTT release (between
            // `stopPushToTalkFromKeyboardShortcut` and the subsequent finalize +
            // `submitDraftText` -> `submitTranscriptToPickyAgent` chain), and clearing
            // `voiceFollowUpSessionIDForCurrentUtterance` here would race the response
            // task into routing voice input to Picky instead of the armed
            // Pickle. Target-ID cleanup is handled explicitly on dictation error,
            // capture failure, and at the end of the response task. See the regression
            // test `idleVoicePresentationDoesNotClearPressedHoverIDBeforeSubmit`.
            scheduleTransientHideIfNeeded()
        }
    }

    @discardableResult
    func reduceVoiceInteraction(_ event: PickyVoiceInteractionEvent) -> PickyVoiceInteractionTransition {
        let transition = PickyVoiceInteractionMachine.reduce(state: voiceInteractionState, event: event)
        voiceInteractionState = transition.state
        applyCursorVoicePresentation()
        let streamedResponseOwnsBubble = interactionCoordinator.projection.state.streamedResponseText != nil
        if !streamedResponseOwnsBubble,
           let responseText = transition.state.context.responseBubbleText,
           !responseText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            // Visual/system speech still relies on the voice machine's current
            // utterance. Cumulative narration is owned by the interaction projection;
            // replacing it here with one sentence causes a one-frame regression.
            latestAgentSessionSummary = responseText
        }
        return transition
    }

    /// The only writer of `voiceState` / `voicePromptBubbleState`. Reads every
    /// axis fresh and resolves them through `PickyCursorVoiceStatePolicy`, so
    /// call sites request a recomputation instead of assigning cursor state.
    /// Capture flags may be passed in when the caller holds newer values than
    /// the dictation manager's published properties (Combine sink delivery).
    func applyCursorVoicePresentation(
        isCapturingVoiceInput: Bool? = nil,
        isFinalizingTranscript: Bool? = nil
    ) {
        let machineProjection = voiceInteractionState.projection
        let isCapturing = isCapturingVoiceInput ?? (
            isPushToTalkShortcutHeld
                || buddyDictationManager.isRecordingFromKeyboardShortcut
        )
        let isFinalizing = isFinalizingTranscript ?? (
            !composerDictation.phase.isActive
                && (buddyDictationManager.isFinalizingTranscript || buddyDictationManager.isPreparingToRecord)
        )
        voiceState = PickyCursorVoiceStatePolicy.resolve(PickyCursorVoiceStatePolicy.Inputs(
            machineState: machineProjection.voiceState,
            isCapturingVoiceInput: isCapturing,
            isFinalizingTranscript: isFinalizing,
            hasPendingAgentResponse: pendingAgentResponseStartedAt != nil,
            isCoordinatorSpeaking: interactionCoordinator.projection.isSpeaking,
            isWaitingForCursorResponse: isWaitingForCursorResponse, isShowingProgressiveResponse: isProgressiveResponseVisible
        ))
        voicePromptBubbleState = machineProjection.promptBubbleState
    }

    // Internal so tests can verify the production Combine bridge remains
    // synchronous without installing a global CGEvent tap.
    func bindShortcutTransitions() {
        shortcutTransitionCancellable = globalPushToTalkShortcutMonitor
            .shortcutTransitionPublisher
            .sink { [weak self] event in
                // GlobalPushToTalkShortcutMonitor publishes synchronously from
                // its main-run-loop event tap. Do not add a scheduler hop here:
                // the armed target snapshot must be taken in the same turn.
                switch event {
                case .pressed:
                    self?.handleShortcutTransition(.pressed)
                case .released:
                    self?.handleShortcutTransition(.released)
                }
            }
    }

    /// Routes the shared listen-only tap through one deterministic shortcut
    /// arbiter. Escape remains a separate utility action, but observes the same
    /// raw event without installing another tap.
    private func wireQuickInputPanel() {
        globalPushToTalkShortcutMonitor.eventArbiter = { [weak self] event, wasPushToTalkPressed in
            MainActor.assumeIsolated {
                guard let self else { return .none }
                let transition = self.globalShortcutArbiter.handle(
                    event,
                    wasPushToTalkPreviouslyPressed: wasPushToTalkPressed
                )
                if !self.globalPushToTalkShortcutMonitor.isShortcutPaused, PickyMainCancelPillPolicy.shouldHandleEscape(
                    eventType: event.eventType,
                    keyCode: event.keyCode,
                    isAutorepeat: event.isAutorepeat
                ) {
                    self.mainCancelPillPanelManager.handleEscape()
                }
                return transition
            }
        }
        globalPushToTalkShortcutMonitor.eventTapDidReset = { [weak self] in
            MainActor.assumeIsolated {
                self?.globalShortcutArbiter.reset()
                self?.resetVoiceShortcutRoute()
            }
        }
        quickInputPanelManager.onSubmit = { [weak self] in self?.handleQuickInputSubmit(text: $0, recipient: $1) }
        quickInputPanelManager.onRecoverMainTurn = PickyMainTurnRecovery.sender(for: self)
        quickInputPanelManager.onStartNewSession = { [weak self] in
            guard let self else { return L10n.t("error.directMessage.fallback") }
            return await self.resetMainAgentSession()
                ? nil
                : self.directMessageError ?? L10n.t("error.directMessage.fallback")
        }
        quickInputPanelManager.onVisibilityChange = { [weak self] isVisible in
            self?.isQuickInputPanelVisible = isVisible
            self?.quickInputScreenContext.setPanelVisible(isVisible)
            if !isVisible {
                self?.failedQuickInputInkCapture = nil
            }
            if !isVisible, self?.inkOverlayState.source == .text {
                self?.cancelInkCapture()
            }
        }
    }

    private func wireMainCancelPill() {
        mainCancelPillPanelManager.onCancel = { [weak self] source in
            guard let self else { return false }
            return await self.cancelMainTurn(source: source)
        }
        mainCancelPillPanelManager.onCancellationAttemptResolved = { [weak self] in
            self?.updateMainCancelPillPresentation()
        }
        mainCancelPillPanelManager.onDismissReply = { [weak self] in
            self?.dismissMainTurnReply()
        }
        let center = NotificationCenter.default
        for name in [NSWindow.didBecomeKeyNotification, NSWindow.didResignKeyNotification] {
            mainCancelPillKeyWindowObservers.append(
                center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                    Task { @MainActor [weak self] in
                        self?.updateMainCancelPillPresentation()
                    }
                }
            )
        }
        updateMainCancelPillPresentation()
    }

    func updateMainCancelPillPresentation() {
        // Lingering chips (deferred clear scheduled after turn settle) are a
        // purely visual afterglow — they must not keep the cancel pill alive
        // for an already-finished turn.
        let isMainTurnInFlight = PickyMainCancelPillPolicy.isMainTurnInFlight(
            hasPendingAgentResponse: pendingAgentResponseStartedAt != nil,
            voiceState: voiceState,
            isWaitingForCursorResponse: isWaitingForCursorResponse,
            hasLiveActivities: mainActivity.hasLiveTurnActivities || mainActivity.deviceControl != nil,
            hasActiveFollowUpTurn: activeMainTurnFollowUpSessionID != nil
        )
        // Only the panels that use ESC as their own close/cancel key may
        // suppress the pill, and only while they are visibly key. Checking
        // `NSApp.keyWindow` broadly was wrong twice over: a submitted Quick
        // Input lingers hidden as key window, and AppKit can hand key status
        // to an unrelated visible Picky window (e.g. the HUD) that has no
        // claim on ESC at all.
        let escOwningPanelIsKey = quickInputPanelManager.visiblyOwnsKeyWindow
            || mainQuestionPanelManager.visiblyOwnsKeyWindow
        mainCancelPillPanelManager.update(
            isMainTurnInFlight: isMainTurnInFlight,
            isPickyPanelKeyWindow: escOwningPanelIsKey,
            isReplyDismissed: isMainTurnReplyDismissed
        )
    }

    private func wireMainQuestionPanel() {
        mainQuestionPanelManager.onAnswer = { [weak self] requestID, value in
            guard let self else { return PickyAgentClientError.disconnected }
            let command = PickyCommandEnvelope(
                type: .answerMainExtensionUi,
                requestId: requestID,
                value: value
            )
            self.pendingMainQuestionAnswerCommandIDs.insert(command.id)
            defer { self.pendingMainQuestionAnswerCommandIDs.remove(command.id) }
            do {
                let answerError = try await self.agentClient.sendAwaitingError(command, timeout: 1.0)
                guard PickyMainQuestionPanelPolicy.shouldClearPendingQuestion(after: answerError) else {
                    return PickyMainQuestionPanelAnswerError(message: answerError?.message ?? "Failed to answer question")
                }
                self.mainActivity.clearPendingQuestion(id: requestID)
                return nil
            } catch {
                return error
            }
        }
        mainQuestionPanelManager.onPresentedScreenFrameChange = { [weak self] frame in
            self?.mainQuestionPanelScreenFrame = frame
        }
        mainQuestionPanelCancellable = mainActivity.$pendingQuestion
            .removeDuplicates()
            .receive(on: DispatchQueue.main)
            .sink { [weak self] request in
                Task { @MainActor [weak self] in
                    self?.mainQuestionPanelManager.update(request: request)
                }
            }
    }

    private func bindQuickInputDoubleTap() {
        quickInputDoubleTapCancellable = quickInputDoubleTapDetector
            .eventPublisher
            .receive(on: DispatchQueue.main)
            .sink { [weak self] event in
                self?.handleQuickInputDoubleTap(event)
            }
    }

    private func handleQuickInputDoubleTap(_ event: QuickInputDoubleTapEvent) {
        // PTT-in-progress and the input panel are mutually exclusive: voice and
        // typed quick input share the same submission lane and we don't want a
        // floating focus stealer mid-utterance.
        guard activeShortcutCaptureCount == 0,
              !isPushToTalkShortcutHeld,
              !buddyDictationManager.isDictationInProgress else { return PickyPanelWindowing.note("quick input blocked | reason=voice-or-shortcut-capture") }
        guard requestReadinessGate?() != false else { return PickyPanelWindowing.note("quick input blocked | reason=not-ready") }
        if !quickInputPanelManager.isPanelVisible {
            resetScreenContextDisplayOverrides()
            beginInkCapture(source: .text)
        }
        // Push the current transcript before creating/showing the hosting view
        // so the first Quick Input frame is already anchored at the last turn.
        quickInputPanelManager.updateRecentMessages(mainConversation.messages)
        let recipient = PickyQuickInputRecipientPolicy.resolve(screenContextTargetSessionID: selectionStore.screenContextTargetSessionID, targetLabel: screenContextTarget.targetLabel)
        if case .pickle(let sessionID, _) = recipient { warmHints.hint(sessionID: sessionID) }
        quickInputScreenContext.begin(at: event.mouseLocation)
        quickInputPanelManager.presentPanel(near: event.mouseLocation, recipient: recipient)
    }

    /// Wires the global "is anyone currently rebinding a shortcut?" signal so
    /// the PTT monitor and Quick Input detector pause while the Settings
    /// capture UI is open.
    private func bindShortcutCaptureLifecycle() {
        if let shortcutCaptureObserver {
            NotificationCenter.default.removeObserver(shortcutCaptureObserver)
        }
        shortcutCaptureObserver = NotificationCenter.default.addObserver(
            forName: .pickyShortcutCaptureDidChange,
            object: nil,
            queue: .main
        ) { [weak self] note in
            guard let self else { return }
            let isCapturing = (note.userInfo?[PickyShortcutCaptureNotificationKeys.isCapturing] as? Bool) ?? false
            Task { @MainActor [weak self] in
                self?.applyShortcutCaptureLifecycleChange(isCapturing: isCapturing)
            }
        }
    }

    private func applyShortcutCaptureLifecycleChange(isCapturing: Bool) {
        if isCapturing {
            activeShortcutCaptureCount += 1
        } else {
            activeShortcutCaptureCount = max(0, activeShortcutCaptureCount - 1)
        }
        let shouldPause = activeShortcutCaptureCount > 0
        globalPushToTalkShortcutMonitor.isCapturePaused = shouldPause
        globalShortcutArbiter.reset()
    }

    private func handleQuickInputSubmit(
        text: String,
        recipient: QuickInputRecipientProjection
    ) {
        let displayOverrides = screenContextDisplayOverrides
        let inkCapture = finishInkCaptureForDeferredTextSubmission()
        let displaySelectionSnapshot = captureScreenContextDisplaySelectionSnapshot(
            inkCapture: inkCapture,
            displayOverrides: displayOverrides
        )
        // The context packet uses the snapshot above. Do not leave controls live
        // while the Quick Input submission is in flight, or the status UI could
        // imply a later choice changes an already-captured payload.
        quickInputScreenContext.freezeForSubmission()
        Task { @MainActor [weak self] in
            guard let self else { return }
            let success = await self.sendDirectMessage(
                text,
                source: .quickInput,
                inkCapture: inkCapture,
                displayOverrides: displayOverrides,
                displaySelectionSnapshot: displaySelectionSnapshot,
                quickInputRecipient: recipient,
                replyTo: recipient == .main ? self.quickInputPanelManager.replyTo : nil
            )

            // The panel hides optimistically while the send is in flight. Do
            // not discard this local capture until the result is known: on a
            // failure the same marks must remain visible and accept additions.
            guard self.quickInputPanelManager.isSending else {
                // Stop/dismiss/cancellation won the race with this send.
                self.failedQuickInputInkCapture = nil
                return
            }
            self.failedQuickInputInkCapture = success ? nil : inkCapture
            self.quickInputPanelManager.panelDidFinishSending(
                success: success,
                errorMessage: success ? nil : self.directMessageError
            )
            if !success, let retainedCapture = self.failedQuickInputInkCapture {
                self.beginInkCapture(source: .text, priorCapture: retainedCapture)
            }
        }
    }

    /// Allows external hardware integrations to drive the same push-to-talk
    /// lifecycle as the global keyboard shortcut through `picky ptt press|release`.
    /// Duplicate presses/releases are ignored so button bounce cannot start a
    /// second voice turn or stop an unrelated microphone-button dictation.
    func controlPushToTalkFromExternal(action: PickyPushToTalkControlAction) {
        switch action {
        case .press:
            guard !isPushToTalkShortcutHeld, !voiceShortcutRoute.isHeld else { return }
            handleShortcutTransition(.pressed)
        case .release:
            // A press the virtual meeting took leaves the main Picky's held flag alone.
            guard isPushToTalkShortcutHeld || voiceShortcutRoute.isHeld else { return }
            handleShortcutTransition(.released)
        }
    }

    // Internal so PickyCompanionManagerTests can exercise the production PTT
    // transition through context capture and coordinator effect dispatch.
    func handleShortcutTransition(_ transition: BuddyPushToTalkShortcut.ShortcutTransition) {
        // Defensive: even though GlobalPushToTalkShortcutMonitor short-circuits
        // its callback while paused, swallowing transitions here too keeps any
        // already-queued event from slipping through and dismissing the panel.
        if activeShortcutCaptureCount > 0 { return }
        // A running virtual meeting may take the key (push to talk) or stop
        // listening while the main Picky has it (hands-free). The press decides
        // and its release follows it; only `.main` reaches the voice machine.
        let effects: [PickyVoiceShortcutRoutePolicy.Effect] = switch transition {
        case .pressed:
            PickyVoiceShortcutRoutePolicy.press(&voiceShortcutRoute, conversation: virtualMeetingShortcut?.shortcutConversation ?? .none)
        case .released:
            PickyVoiceShortcutRoutePolicy.release(&voiceShortcutRoute)
        case .none:
            [.main]
        }
        PickyVoiceShortcutRoutePolicy.perform(effects, meeting: virtualMeetingShortcut, stopMainSpeech: stopSpeakingForVirtualMeeting) { handleMainShortcutTransition(transition) }
    }

    /// The shortcut monitor forgot the key: a press the virtual meeting had is released there, so the next press is routed afresh.
    func resetVoiceShortcutRoute() { PickyVoiceShortcutRoutePolicy.perform(PickyVoiceShortcutRoutePolicy.reset(&voiceShortcutRoute), meeting: virtualMeetingShortcut, stopMainSpeech: {}) {} }

    /// `PickyVoiceShortcutRoutePolicy.Effect.stopMainSpeech`: the reply being spoken is settled as a provider change settles it.
    func stopSpeakingForVirtualMeeting() { if let id = interactionSpeechID, isCurrentInteractionSpeechOutput(id) { stopCurrentInteractionSpeech(speechID: id) } else { stopCurrentSpeech() } }

    private func handleMainShortcutTransition(_ transition: BuddyPushToTalkShortcut.ShortcutTransition) {
        switch transition {
        case .pressed:
            guard requestReadinessGate?() != false else { return }
            isPushToTalkShortcutHeld = true
            guard !buddyDictationManager.isDictationInProgress,
                  !quickInputPanelManager.isSending else { return }
            // A draft and a voice turn must not share one display-choice map.
            // Dismissing an open draft makes PTT the sole owner of the controls.
            quickInputPanelManager.dismiss()
            resetScreenContextDisplayOverrides()
            voiceContextCapturePipeline.beginInput()
            interruptSpokenResponseForVoiceInput()
            pendingAgentResponseStartedAt = nil
            currentVoicePromptPreview = nil
            let armedTarget = normalizedVoiceFollowUpSessionID(selectionStore.screenContextTargetSessionID).map {
                PickyScreenContextTargetSnapshot(
                    sessionID: $0,
                    sticky: selectionStore.screenContextTargetSticky,
                    revision: selectionStore.screenContextTargetRevision
                )
            }
            // Global PTT reaches a Pickle only through an explicit armed
            // target; otherwise it goes to the main agent. The pointer
            // position is deliberately ignored (the composer mic button is the
            // per-Pickle voice entry point).
            let inputID = UUID()
            let targetSnapshot = PickyVoiceInputTargetPolicy.resolve(
                inputID: inputID,
                armedTarget: armedTarget,
                armedDispatchMode: armedPickleDispatchMode
            )
            // Keep older snapshots until their own effect reaches a terminal
            // path. A queued effect may still need its captured steer/follow-up
            // semantics after this newer press becomes current.
            voiceInputTargetSnapshotsByInputID[inputID] = targetSnapshot
            let targetSessionID = targetSnapshot.sessionID
            if let targetSessionID { warmHints.hint(sessionID: targetSessionID) }
            interactionVoiceInputID = inputID
            reduceVoiceInteraction(.pttPressed(inputID: inputID, targetSessionID: targetSessionID))
            beginInkCapture(source: .voice)
            print("🎙️ Picky voice route — PTT pressed; screenContext=\(selectionStore.screenContextTargetSessionID ?? "<nil>") prevTask=\(currentResponseTask != nil)")
            setVoiceFollowUpSessionIDForCurrentUtterance(targetSessionID, caller: "PTT-pressed")
            interactionCoordinator.accept(
                .voicePressed(targetSessionID: targetSessionID),
                correlation: PickyInteractionCorrelation(inputID: inputID, sessionID: targetSessionID, source: .voice)
            )
            if ttsPlaybackEnabled {
                speechPlaybackProvider.prepareForUpcomingSpeech()
            }

            // Cancel any pending transient hide so the overlay stays visible
            overlayVisibility.cancelTransientHide()

            // If the cursor is hidden, bring it back transiently for this interaction
            if !isCursorPreferenceEnabled {
                overlayVisibility.setLocalReason(.activeVoiceInput, visible: true)
            }

            // Cancel any in-progress response from a previous utterance.
            currentResponseTask?.cancel()
            deferredFinishAwaitingAgentResponseTask?.cancel()
            deferredFinishAwaitingAgentResponseTask = nil
            deferredFinishAwaitingAgentResponseSessionID = nil
            clearDetectedElementLocation()
            updateVoicePresentation()

            PickyAnalytics.trackPushToTalkStarted()

            pendingKeyboardShortcutStartTask?.cancel()
            pendingKeyboardShortcutStartTask = Task { [self] in
                await buddyDictationManager.startPushToTalkFromKeyboardShortcut(
                    inputID: inputID,
                    currentDraftText: "",
                    updateDraftText: { _ in
                        // Partial transcripts are hidden (the listening mascot is the only UI)
                    },
                    submitDraftText: { [weak self] finalTranscript in
                        self?.lastTranscript = finalTranscript
                        print("🗣️ Companion received transcript: \(finalTranscript)")
                        PickyAnalytics.trackUserMessageSent(transcript: finalTranscript)
                        self?.submitTranscriptToPickyAgent(transcript: finalTranscript)
                    }
                )
            }
        case .released:
            isPushToTalkShortcutHeld = false
            overlayVisibility.setLocalReason(.activeVoiceInput, visible: false)
            // Cancel the pending start task in case the user released the shortcut
            // before the async startPushToTalk had a chance to begin recording.
            // Without this, a quick press-and-release drops the release event and
            // leaves the listening overlay stuck on screen indefinitely.
            PickyAnalytics.trackPushToTalkReleased()
            pendingKeyboardShortcutStartTask?.cancel()
            pendingKeyboardShortcutStartTask = nil
            if let interactionVoiceInputID {
                let displayOverrides = screenContextDisplayOverrides
                finishInkCapture(inputID: interactionVoiceInputID)
                let inkCapture = pendingInkCaptures.consume(for: interactionVoiceInputID)
                let displaySelectionSnapshot = captureScreenContextDisplaySelectionSnapshot(
                    inkCapture: inkCapture,
                    displayOverrides: displayOverrides
                )
                let unusedInkCapture = voiceContextCapturePipeline.finishInput(
                    inputID: interactionVoiceInputID,
                    voiceFollowUpSessionID: voiceFollowUpSessionIDForCurrentUtterance,
                    inkCapture: inkCapture,
                    displayOverrides: displayOverrides,
                    displaySelectionSnapshot: displaySelectionSnapshot
                )
                if let unusedInkCapture {
                    pendingInkCaptures.store(unusedInkCapture, for: interactionVoiceInputID)
                }
                interactionCoordinator.accept(
                    .voiceReleased(inputID: interactionVoiceInputID),
                    correlation: PickyInteractionCorrelation(inputID: interactionVoiceInputID, source: .voice)
                )
            } else {
                finishInkCapture(inputID: nil)
                voiceContextCapturePipeline.clearInputTiming()
            }
            resetScreenContextDisplayOverrides()
            if let releasedInputID = interactionVoiceInputID {
                reduceVoiceInteraction(.pttReleased(inputID: releasedInputID))
            }
            buddyDictationManager.stopPushToTalkFromKeyboardShortcut()
            if !buddyDictationManager.isDictationInProgress {
                updateVoiceInputAudioSuppression(isVoiceInputActive: false)
            }
            updateVoicePresentation()
        case .none:
            break
        }
    }


    // MARK: - Agent Submission Pipeline

    /// Captures neutral desktop context and submits it to the local Picky
    /// agent client. Phase 1 uses a local stub; later phases connect this
    /// abstraction to picky-agentd and Pi without changing the macOS capture
    /// pipeline.
    // Internal so PickyCompanionManagerTests can finalize a production PTT turn
    // without depending on microphone transcription.
    func submitTranscriptToPickyAgent(transcript: String) {
        currentResponseTask?.cancel()
        if let inputID = interactionVoiceInputID, invalidatedVoiceInputIDs.contains(inputID) {
            completeVoiceInteractionIfCurrent(inputID: inputID)
            return
        }
        beginAwaitingAgentResponse(recognizedTranscript: transcript)

        let voiceFollowUpSessionID = voiceFollowUpSessionIDForCurrentUtterance
        let inputID: UUID
        if let interactionVoiceInputID {
            inputID = interactionVoiceInputID
        } else {
            inputID = UUID()
            interactionVoiceInputID = inputID
            voiceInputTargetSnapshotsByInputID[inputID] = PickyVoiceInputTargetSnapshot(
                inputID: inputID,
                target: voiceFollowUpSessionID.map { .pickle(sessionID: $0, origin: .unarmed) } ?? .main
            )
            interactionCoordinator.accept(
                .voicePressed(targetSessionID: voiceFollowUpSessionID),
                correlation: PickyInteractionCorrelation(inputID: inputID, sessionID: voiceFollowUpSessionID, source: .voice)
            )
            interactionCoordinator.accept(
                .voiceReleased(inputID: inputID),
                correlation: PickyInteractionCorrelation(inputID: inputID, source: .voice)
            )
        }
        print("🎙️ Picky voice route — transcript finalized; captured=\(voiceFollowUpSessionID ?? "<nil>")")
        interactionCoordinator.accept(
            .transcriptFinal(text: transcript, inputID: inputID),
            correlation: PickyInteractionCorrelation(inputID: inputID, sessionID: voiceFollowUpSessionID, source: .voice)
        )
    }

    /// Single funnel for main-agent submissions. Recording the overlay context
    /// here keeps every submit call site honest, so the voice, text, and
    /// follow-up paths cannot forget it.
    func submitToMainAgent(_ submission: PickyAgentSubmission) async throws -> PickyAgentSubmissionReceipt {
        noteMainOverlayContext(submission.context)
        return try await agentClient.submit(submission)
    }

    private func prepareArmedPickleVisualDslContext(
        _ context: PickyContextPacket,
        sessionID: String,
        isArmedTargetSnapshot: Bool = false
    ) -> Bool {
        guard (isArmedTargetSnapshot || selectionStore.screenContextTargetSessionID == sessionID),
              !context.screenshots.isEmpty else { return false }
        interactionCoordinator.accept(
            .agentAnnotationsClearedForUserInput,
            correlation: PickyInteractionCorrelation(contextID: context.id, sessionID: sessionID, source: .agent)
        )
        noteMainOverlayContext(context)
        return true
    }

    private func pickleFollowUpContext(
        _ context: PickyContextPacket,
        sessionID: String,
        preservesScreenContext: Bool = false,
        usesCurrentScreenContextTarget: Bool = true
    ) -> PickyContextPacket {
        let isScreenContextTargeted = preservesScreenContext
            || (usesCurrentScreenContextTarget && selectionStore.screenContextTargetSessionID == sessionID)
        let hasUserMarks = !context.inkMarks.isEmpty
        guard isScreenContextTargeted || hasUserMarks else {
            return context.withScreenshotsCleared()
        }
        return context
    }

    // Internal (instead of private) so PickyCompanionManagerTests can seed the
    // utterance-scoped target ID exactly the way the PTT pressed handler does.
    func setVoiceFollowUpSessionIDForCurrentUtterance(_ sessionID: String?, caller: String = #function) {
        let normalized = normalizedVoiceFollowUpSessionID(sessionID)
        guard voiceFollowUpSessionIDForCurrentUtterance != normalized else { return }
        print("🎙️ Picky voice route — targetID \(voiceFollowUpSessionIDForCurrentUtterance ?? "<nil>") -> \(normalized ?? "<nil>") (from \(caller))")
        voiceFollowUpSessionIDForCurrentUtterance = normalized
    }

    private func normalizedVoiceFollowUpSessionID(_ sessionID: String?) -> String? {
        PickyVoiceTranscriptRoutingPolicy.normalizedSessionID(sessionID)
    }

    private func sendPickleMessageFromInput(
        targetSessionID: String,
        text: String,
        source: String,
        inkCapture: PickyInkCapture?,
        displayOverrides: PickyScreenContextDisplayOverrides,
        displaySelectionSnapshot: PickyScreenContextDisplaySelectionSnapshot?,
        dispatchMode: PickyArmedPickleDispatchMode
    ) async -> Bool {
        let dispatch = ArmedPickleDispatch(
            token: UUID(),
            generation: mainTurnGeneration,
            contextID: nil
        )
        activeArmedPickleDispatch = dispatch
        activeMainTurnFollowUpSessionID = targetSessionID
        // Typing a new instruction takes the floor, as it does for the main agent.
        interactionCoordinator.accept(
            .pickleInputSubmitted(sessionID: targetSessionID),
            correlation: PickyInteractionCorrelation(sessionID: targetSessionID, source: .quickInput)
        )
        do {
            guard let captureResult = try await voiceContextCaptureCoordinator.captureContext(
                transcript: text,
                source: source,
                inkCapture: inkCapture,
                displayOverrides: displayOverrides,
                displaySelectionSnapshot: displaySelectionSnapshot
            ) else {
                guard isCurrentArmedPickleDispatch(dispatch) else { return false }
                directMessageError = L10n.t("error.directMessage.contextEmpty")
                latestAgentSessionSummary = directMessageError
                screenContextTarget.clearIfCurrent(targetSessionID)
                finishArmedPickleDispatch(dispatch)
                return false
            }
            guard isCurrentArmedPickleDispatch(dispatch) else { return false }
            activeArmedPickleDispatch?.contextID = captureResult.contextPacket.id

            // A matching ack confirms success early. A rejection within 1s
            // fails delivery; silence remains a compatibility success.
            let commandType: PickyCommandType
            let context: PickyContextPacket
            switch dispatchMode {
            case .steer:
                commandType = .steer
                context = captureResult.contextPacket
            case .followUp:
                commandType = .followUp
                context = pickleFollowUpContext(
                    captureResult.contextPacket,
                    sessionID: targetSessionID,
                    preservesScreenContext: true
                )
            }
            let visualDslEnabled = prepareArmedPickleVisualDslContext(
                context,
                sessionID: targetSessionID,
                isArmedTargetSnapshot: true
            )
            guard isCurrentArmedPickleDispatch(dispatch) else { return false }
            let rejection = try await agentClient.sendAwaitingError(
                PickyCommandEnvelope(
                    type: commandType,
                    context: context,
                    sessionId: targetSessionID,
                    text: text,
                    visualDslEnabled: visualDslEnabled
                ),
                timeout: 1.0
            )
            guard isCurrentArmedPickleDispatch(dispatch) else { return false }
            if let rejection {
                directMessageError = L10n.t("error.directMessage.sendFailed", rejection.message)
                latestAgentSessionSummary = directMessageError
                screenContextTarget.clearIfCurrent(targetSessionID)
                finishArmedPickleDispatch(dispatch)
                return false
            }
            latestAgentSessionSummary = dispatchMode == .steer
                ? L10n.t("directMessage.steerDelivered")
                : L10n.t("directMessage.followUpDelivered")
            screenContextTarget.clearIfCurrent(targetSessionID)
            // Delivery is over. The Pickle owns the work from here, including
            // queued follow-ups; only its own Stop control should abort it.
            finishArmedPickleDispatch(dispatch)
            return true
        } catch {
            let captureFailureMessage = permissions.screenCaptureFailureMessage(for: error)
            guard isCurrentArmedPickleDispatch(dispatch) else { return false }
            let message = error.localizedDescription
            directMessageError = captureFailureMessage ?? L10n.t("error.directMessage.sendFailed", message)
            latestAgentSessionSummary = directMessageError
            screenContextTarget.clearIfCurrent(targetSessionID)
            finishArmedPickleDispatch(dispatch)
            return false
        }
    }

    /// - Parameter inputID: Reducer identity for this submission. `picky-debug` passes its own so the resulting transitions correlate to one command.
    @discardableResult
    func sendDirectMessage(
        _ text: String,
        source: PickyInteractionSource = .text,
        inkCapture: PickyInkCapture? = nil,
        displayOverrides: PickyScreenContextDisplayOverrides = [:],
        displaySelectionSnapshot: PickyScreenContextDisplaySelectionSnapshot? = nil,
        quickInputRecipient: QuickInputRecipientProjection? = nil,
        inputID: UUID = UUID(),
        replyTo: PickyReplyReference? = nil
    ) async -> Bool {
        let trimmedText = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedText.isEmpty else { return false }
        guard requestReadinessGate?() != false else {
            directMessageError = L10n.t("onboarding.input.finishSetup")
            return false
        }

        // Text submissions can route either to the main agent or an armed
        // Pickle. Advance before context capture so no-screenshot armed paths
        // also invalidate a late cancellation from the previous turn.
        beginMainTurnGeneration()
        directMessageError = nil

        let effectiveDisplaySelectionSnapshot: PickyScreenContextDisplaySelectionSnapshot?
        if source == .quickInput {
            effectiveDisplaySelectionSnapshot = displaySelectionSnapshot
                ?? captureScreenContextDisplaySelectionSnapshot(
                    inkCapture: inkCapture,
                    displayOverrides: displayOverrides
                )
        } else {
            effectiveDisplaySelectionSnapshot = displaySelectionSnapshot
        }
        let recipient = quickInputRecipient ?? PickyQuickInputRecipientPolicy.resolve(screenContextTargetSessionID: selectionStore.screenContextTargetSessionID, targetLabel: screenContextTarget.targetLabel)
        if source == .quickInput,
           case let .pickle(targetSessionID, _) = recipient {
            return await sendPickleMessageFromInput(
                targetSessionID: targetSessionID,
                text: trimmedText,
                source: "text-follow-up",
                inkCapture: inkCapture,
                displayOverrides: displayOverrides,
                displaySelectionSnapshot: effectiveDisplaySelectionSnapshot,
                dispatchMode: armedPickleDispatchMode
            )
        }

        activeMainTurnFollowUpSessionID = nil
        onboarding?.beginRequest(inputID: inputID)
        if source == .quickInput {
            screenContextDisplayOverridesByTextInputID[inputID] = displayOverrides
            if let effectiveDisplaySelectionSnapshot {
                screenContextDisplaySelectionSnapshotsByTextInputID[inputID] = effectiveDisplaySelectionSnapshot
            }
        }
        if let inkCapture, inkCapture.hasVisibleInk {
            pendingInkCaptures.store(inkCapture, for: inputID)
        }
        if let replyTo { replyByTextInputID[inputID] = replyTo }
        return await withCheckedContinuation { continuation in
            directMessageContinuations[inputID] = continuation
            interactionCoordinator.accept(
                .textSubmitted(text: trimmedText, inputID: inputID),
                correlation: PickyInteractionCorrelation(inputID: inputID, source: source)
            )
        }
    }

    func refreshAgentAnnotations() {
        agentAnnotations = replaceTextSamples.applying(to: projectedAgentAnnotations)
    }

    private func applyInteractionProjection(_ projection: PickyInteractionProjection) {
        isSendingDirectMessage = projection.hasPendingTextSubmission
        isWaitingForCursorResponse = projection.isWaitingForCursorResponse
        projectedAgentAnnotations = projection.agentAnnotations
        refreshAgentAnnotations()
        guideMode.observe(projection.agentAnnotations)
        showsAgentAnnotationDismissControl = projection.showsAgentAnnotationDismissControl
        hasActiveVisualNarration = projection.state.activeVisualNarrationIdentity != nil
        hasActivePointVisualNarration = projection.hasActivePointVisualNarration
        isProgressiveResponseVisible = projection.latestDisplayText != nil
            && (hasActiveVisualNarration || projection.state.streamedResponseText != nil)
        if responseBubbleReadingPosition != projection.readingPosition {
            responseBubbleReadingPosition = projection.readingPosition
        }
        if isProgressiveResponseVisible {
            showProjectedResponse(projection)
            if voicePromptBubbleState != .hidden {
                // Route the hide through the machine so the single-writer
                // presentation cannot resurrect the bubble on the next pass.
                reduceVoiceInteraction(.promptBubbleAutoHide)
            }
        }
        let previousProjectedSceneIdentity = projectedAnnotationSceneIdentity
        projectedAnnotationSceneIdentity = projection.state.annotationSceneIdentity
        annotationSceneMonitor?.setAllowsTolerantRestoration(
            projection.state.annotationSceneRecoveryAllowed
        )
        annotationSceneMonitor?.setNarrationActive(
            projection.isSpeaking || projection.state.activeVisualNarrationSentenceCount > 0
        )
        if previousProjectedSceneIdentity != nil,
           projection.state.annotationSceneIdentity == nil,
           activeAnnotationSceneIdentity == previousProjectedSceneIdentity {
            annotationSceneMonitor?.stop()
            activeAnnotationSceneIdentity = nil
        }
        overlayVisibility.applyInteractionPhase(projection.state.overlay)

        switch projection.state.output {
        case .showingTextReply:
            clearPendingAgentResponseTiming()
            showProjectedResponse(projection)
        case .speaking(_, let speechID, _, _, _, _):
            clearPendingAgentResponseTiming()
            interactionSpeechID = speechID
            showProjectedResponse(projection)
            currentVoicePromptPreview = nil
            if voicePromptBubbleState != .hidden {
                reduceVoiceInteraction(.promptBubbleAutoHide)
            }
        case .idle:
            break
        case .suppressedReply:
            clearPendingAgentResponseTiming()
        case .waitingForAgent:
            break
        }

        // Safety net: if the canonical projection is no longer speaking but the
        // voice machine still thinks the tracked interaction utterance plays,
        // interrupt that utterance so the cursor cannot stay `.responding`
        // forever. `.speechInterrupted` is speechID-guarded, so an unrelated
        // `speakSystemMessage` utterance is never clipped by this pass.
        if !projection.isSpeaking, let staleSpeechID = interactionSpeechID {
            if voiceInteractionState.phase == .speaking {
                reduceVoiceInteraction(.speechInterrupted(speechID: staleSpeechID))
            }
            interactionSpeechID = nil
            scheduleTransientHideIfNeeded()
        }
        applyCursorVoicePresentation()
    }

    /// Puts the projected reply text in the cursor bubble. Its content identity changes with the
    /// reply the text belongs to, so the bubble's no-shrink stabilization, meant for rewordings of
    /// one reply, never keeps a longer previous reply on screen after speech moves to the next.
    private func showProjectedResponse(_ projection: PickyInteractionProjection) {
        guard let latestDisplayText = projection.latestDisplayText else { return }
        responseBubbleContentIdentity = projection.latestDisplayIdentity
        latestAgentSessionSummary = latestDisplayText
    }

    private func clearPendingAgentResponseTiming() {
        deferredFinishAwaitingAgentResponseTask?.cancel()
        deferredFinishAwaitingAgentResponseTask = nil
        deferredFinishAwaitingAgentResponseSessionID = nil
        pendingAgentResponseStartedAt = nil
        activeMainTurnFollowUpSessionID = nil
    }

    func speechWatchdogTimeout(for utterance: String) -> TimeInterval {
        if let speechWatchdogTimeoutOverride {
            return max(0.05, speechWatchdogTimeoutOverride)
        }

        // This is a last-resort stuck-state recovery guard, not a normal TTS
        // duration limiter. Keep it deliberately generous so slow voices,
        // remote TTS latency, or long Korean replies are not cut off. macOS
        // Speech can occasionally miss NSSpeechSynthesizer's finish callback
        // and keep reporting `isSpeaking` after audible playback ended,
        // especially with path-like strings; use a tighter local fallback so
        // the cursor bubble does not sit in `.responding` for ~30s+.
        let characterCount = max(1, utterance.trimmingCharacters(in: .whitespacesAndNewlines).count)
        if speechPlaybackProvider is PickySystemSpeechPlaybackProvider {
            let localEstimatedDuration = Double(characterCount) / 8.0 + 8.0
            return min(localEstimatedDuration, 90.0)
        }
        let estimatedDuration = Double(characterCount) / 4.0 + 10.0
        return min(estimatedDuration, 300.0)
    }

    func logSpeech(_ message: String) {
        PickyLog.notice(.speech, prefix: "🔊 Picky speech —", message: message)
    }

    func interactionOwner(for contextID: String) -> PickyContextOwner? {
        interactionCoordinator.projection.state.contextOwnership[contextID]
    }

    private func quickReplyWouldUseTTS(owner: PickyContextOwner?, replyKind: PickyQuickReplyKind) -> Bool {
        (owner?.isVoiceOwned == true) || (owner?.usesCursorResponsePresentation == true) || replyKind.announcesCompletion(for: owner)
    }

    private func completeDirectMessage(inputID: UUID, success: Bool) {
        directMessageContinuations.removeValue(forKey: inputID)?.resume(returning: success)
    }

    func failDirectMessage(inputID: UUID, message: String) {
        failDirectMessage(inputID: inputID, userFacingMessage: L10n.t("error.directMessage.deliverFailed", message))
    }

    /// For a failure Picky explains in its own words; the sentence is shown as is.
    func failDirectMessage(inputID: UUID, userFacingMessage: String) {
        onboarding?.requestFailed(inputID: inputID, message: userFacingMessage)
        directMessageError = userFacingMessage
        latestAgentSessionSummary = directMessageError
        completeDirectMessage(inputID: inputID, success: false)
    }

    private func runSubmitTextEffect(inputID: UUID, context: PickyContextPacket, text: String) {
        onboarding?.capturedRequest(inputID: inputID, contextID: context.id)
        Task { @MainActor [weak self] in
            guard let self else { return }
            do {
                _ = try await submitToMainAgent(PickyAgentSubmission(transcript: text, context: context))
                PickyAnalytics.trackUserMessageSent(transcript: text)
                interactionCoordinator.effectCompleted(
                    .textSubmissionAccepted(contextID: context.id, inputID: inputID),
                    correlation: PickyInteractionCorrelation(inputID: inputID, contextID: context.id, source: .agent)
                )
                onboarding?.requestAccepted(inputID: inputID)
                completeDirectMessage(inputID: inputID, success: true)
            } catch {
                let message = error.localizedDescription
                interactionCoordinator.effectCompleted(
                    .textSubmissionFailed(message: message, inputID: inputID),
                    correlation: PickyInteractionCorrelation(inputID: inputID, contextID: context.id, source: .agent)
                )
                failDirectMessage(inputID: inputID, message: message)
            }
        }
    }

    private func runSubmitMainEffect(inputID: UUID, transcript: String, context: PickyContextPacket) {
        currentResponseTask = Task { @MainActor [weak self] in
            guard let self else { return }
            do {
                let receipt = try await submitToMainAgent(PickyAgentSubmission(transcript: transcript, context: context))
                guard !Task.isCancelled else {
                    finishCancelledVoiceEffect(inputID: inputID)
                    return
                }
                PickyAnalytics.trackUserMessageSent(transcript: transcript)
                interactionCoordinator.effectCompleted(
                    .agentSubmissionAccepted(contextID: context.id, sessionID: receipt.sessionID, inputID: inputID),
                    correlation: PickyInteractionCorrelation(inputID: inputID, contextID: context.id, sessionID: receipt.sessionID, source: .agent)
                )
                handleAgentSubmissionAccepted(receipt: receipt, source: "voice", contextID: context.id)
                finishVoiceSubmissionIfIdle(inputID: inputID)
            } catch is CancellationError {
                voiceInputTargetSnapshotsByInputID.removeValue(forKey: inputID)
                // User spoke again — response was interrupted.
            } catch {
                handleVoiceSubmissionFailure(error, inputID: inputID, contextID: context.id)
            }
        }
    }

    private func runFollowUpPickleEffect(inputID: UUID, sessionID: String, transcript: String, context: PickyContextPacket) {
        currentResponseTask = Task { @MainActor [weak self] in
            guard let self else { return }
            guard !invalidatedVoiceInputIDs.contains(inputID) else { finishCancelledVoiceEffect(inputID: inputID); return }
            let targetSnapshot = voiceInputTargetSnapshotsByInputID[inputID]
            if case .pickle(let snapshotSessionID, .armed(let dispatchMode, _, _)) = targetSnapshot?.target,
               snapshotSessionID == sessionID {
                let command: PickyCommandEnvelope
                let source: String
                switch dispatchMode {
                case .steer:
                    let visualDslEnabled = prepareArmedPickleVisualDslContext(
                        context,
                        sessionID: sessionID,
                        isArmedTargetSnapshot: true
                    )
                    command = PickyCommandEnvelope(
                        type: .steer,
                        context: context,
                        sessionId: sessionID,
                        text: transcript,
                        visualDslEnabled: visualDslEnabled
                    )
                    source = "voice-steer"
                case .followUp:
                    let followUpContext = pickleFollowUpContext(
                        context,
                        sessionID: sessionID,
                        preservesScreenContext: true,
                        usesCurrentScreenContextTarget: false
                    )
                    let visualDslEnabled = prepareArmedPickleVisualDslContext(
                        followUpContext,
                        sessionID: sessionID,
                        isArmedTargetSnapshot: true
                    )
                    command = PickyCommandEnvelope(
                        type: .followUp,
                        context: followUpContext,
                        sessionId: sessionID,
                        text: transcript,
                        visualDslEnabled: visualDslEnabled
                    )
                    source = "voice-follow-up"
                }
                do {
                    try await agentClient.send(command)
                    guard !Task.isCancelled else {
                        finishCancelledVoiceEffect(inputID: inputID)
                        return
                    }
                    let receipt = PickyAgentSubmissionReceipt(sessionID: sessionID, message: "")
                    interactionCoordinator.effectCompleted(
                        .agentSubmissionAccepted(contextID: context.id, sessionID: sessionID, inputID: inputID),
                        correlation: PickyInteractionCorrelation(inputID: inputID, contextID: context.id, sessionID: sessionID, source: .agent)
                    )
                    handleAgentSubmissionAccepted(receipt: receipt, source: source, contextID: context.id)
                    finishVoiceSubmissionIfIdle(inputID: inputID)
                } catch is CancellationError {
                    finishCancelledVoiceEffect(inputID: inputID)
                    // User spoke again — response was interrupted.
                } catch {
                    handleVoiceSubmissionFailure(error, inputID: inputID, contextID: context.id)
                }
                return
            }

            do {
                let followUpContext = self.pickleFollowUpContext(
                    context,
                    sessionID: sessionID,
                    usesCurrentScreenContextTarget: false
                )
                try await agentClient.send(PickyCommandEnvelope(type: .followUp, context: followUpContext, sessionId: sessionID, text: transcript))
                guard !Task.isCancelled else {
                    finishCancelledVoiceEffect(inputID: inputID)
                    return
                }
                let receipt = PickyAgentSubmissionReceipt(sessionID: sessionID, message: "")
                interactionCoordinator.effectCompleted(
                    .agentSubmissionAccepted(contextID: context.id, sessionID: sessionID, inputID: inputID),
                    correlation: PickyInteractionCorrelation(inputID: inputID, contextID: context.id, sessionID: sessionID, source: .agent)
                )
                handleAgentSubmissionAccepted(receipt: receipt, source: "voice-follow-up", contextID: context.id)
                finishVoiceSubmissionIfIdle(inputID: inputID)
            } catch is CancellationError {
                finishCancelledVoiceEffect(inputID: inputID)
                // User spoke again — response was interrupted.
            } catch {
                handleVoiceSubmissionFailure(error, inputID: inputID, contextID: context.id)
            }
        }
    }

    private func handleVoiceSubmissionFailure(_ error: Error, inputID: UUID, contextID: String?) {
        let message = error.localizedDescription
        PickyAnalytics.trackResponseError(error: message)
        print("⚠️ Picky agent submission error: \(error)")
        interactionCoordinator.effectCompleted(
            .transcriptFailed(message: message, inputID: inputID),
            correlation: PickyInteractionCorrelation(inputID: inputID, contextID: contextID, source: .agent)
        )
        let targetSnapshot = voiceInputTargetSnapshotsByInputID[inputID]
        if completeVoiceInteractionIfCurrent(inputID: inputID) {
            finishAwaitingAgentResponse(visibleText: "I captured that, but the local agent client is not ready yet.", spokenText: "I captured that, but the local agent client is not ready yet.")
            screenContextTarget.clearIfCurrent(targetSnapshot)
            setVoiceFollowUpSessionIDForCurrentUtterance(nil, caller: "voice-submission-failure")
        }
    }

    private func finishVoiceSubmissionIfIdle(inputID: UUID) {
        let targetSnapshot = voiceInputTargetSnapshotsByInputID[inputID]
        let completedCurrentInput = completeVoiceInteractionIfCurrent(inputID: inputID)
        print("🎙️ Picky voice route — responseTask end; cancelled=\(Task.isCancelled) selfBeforeReset=\(voiceFollowUpSessionIDForCurrentUtterance ?? "<nil>")")
        if completedCurrentInput {
            screenContextTarget.clearIfCurrent(targetSnapshot)
            setVoiceFollowUpSessionIDForCurrentUtterance(nil, caller: "responseTask-end")
        }
        if !Task.isCancelled, pendingAgentResponseStartedAt == nil {
            if voiceInteractionState.phase == .loading {
                reduceVoiceInteraction(.reset)
            } else {
                applyCursorVoicePresentation()
            }
            if voiceState == .idle {
                scheduleTransientHideIfNeeded()
            }
        }
    }

    @discardableResult
    func completeVoiceInteractionIfCurrent(inputID: UUID) -> Bool {
        voiceInputTargetSnapshotsByInputID.removeValue(forKey: inputID)
        invalidatedVoiceInputIDs.remove(inputID)
        guard interactionVoiceInputID == inputID else { return false }
        interactionVoiceInputID = nil
        return true
    }

    private func runAnnotationRevealEffect(id: UUID, delay: TimeInterval) {
        interactionTimerScheduler.schedule(after: delay) { [weak self] in
            self?.interactionCoordinator.accept(
                .agentAnnotationRevealDue(id: id),
                correlation: PickyInteractionCorrelation(source: .system)
            )
        }
    }

    private func runAnnotationRecoveryExpiryEffect(identity: PickyAnnotationSceneIdentity, delay: TimeInterval) {
        interactionTimerScheduler.schedule(after: delay) { [weak self] in
            self?.interactionCoordinator.accept(
                .agentAnnotationRecoveryExpired(identity: identity),
                correlation: PickyInteractionCorrelation(source: .system)
            )
        }
    }

    private func runMinimumDisplayTimerEffect(timerID: UUID, speechID: UUID?, inputID: UUID?, delay: TimeInterval) {
        interactionTimerScheduler.schedule(after: delay) { [weak self] in
            self?.interactionCoordinator.effectCompleted(
                .minimumDisplayTimerFired(timerID: timerID, speechID: speechID, inputID: inputID),
                correlation: PickyInteractionCorrelation(inputID: inputID, speechID: speechID, source: .system)
            )
        }
    }

    /// Clear resident overlay, progressive, and visual-narration state when the daemon
    /// connection drops or reports a terminal protocol error mid-response. Reuses the
    /// local session-reset cleanup (annotations, progressive narration, active visual
    /// turn, queued speech, speaking output) but does NOT clear persisted messages or
    /// send a daemon command, so a later reconnect keeps the transcript intact.
    private func clearInteractionStateForConnectionLoss() {
        onboarding?.cancelRequest(message: L10n.t("onboarding.request.interrupted"))
        mainActivity.clearImmediately()
        mainActivity.setPendingQuestion(nil)
        annotationSceneMonitor?.stop()
        activeAnnotationSceneIdentity = nil
        interactionCoordinator.accept(
            .mainAgentSessionReset,
            correlation: PickyInteractionCorrelation(source: .system)
        )
    }

    func resetMainAgentSession() async -> Bool {
        guard !isResettingMainAgentSession else { return false }
        isResettingMainAgentSession = true
        directMessageError = nil
        defer { isResettingMainAgentSession = false }

        do {
            try await agentClient.send(PickyCommandEnvelope(type: .resetMainAgent))
            replaceTextSamples.reset()
            annotationBasePaletteByTurnScreen.removeAll()
            annotationSceneMonitor?.stop()
            activeAnnotationSceneIdentity = nil
            mainConversation.clearMessages()
            mainActivity.clearImmediately()
            mainActivity.setPendingQuestion(nil)
            // Written in the reset's turn: a reply still waiting ahead of the reset would put its text back.
            await interactionCoordinator.acceptAndWait(
                .mainAgentSessionReset, correlation: PickyInteractionCorrelation(source: .system)
            ) { [weak self] in
                self?.latestAgentSessionSummary = L10n.t("agent.summary.newConversation")
            }
            return true
        } catch {
            let message = error.localizedDescription
            directMessageError = L10n.t("error.directMessage.startFailed", message)
            latestAgentSessionSummary = directMessageError
            return false
        }
    }

    /// Notify the interaction reducer that a picky CLI submission is in flight. The
    /// router-side context provider calls this right after capturing the desktop context
    /// and before handing it back to the daemon, so the reducer can register the cursor
    /// owner for the captured contextID and transition to `.waitingForAgent` — which is
    /// what turns the cursor into the loading state while the daemon resolves the
    /// matching quickReply. Without this notification the CLI path would skip the
    /// processing cursor entirely and jump straight from idle to the response bubble.
    ///
    /// Only `submitMain` entries may flip the cursor: a `createPickle` entry delegates
    /// the work to a Pickle whose progress is already visible on its dock icon, and no
    /// main quickReply for the captured contextID arrives until the Pickle completes
    /// (if ever) — so `.waitingForAgent` would park the cursor on the yellow loading
    /// state for the whole Pickle run.
    func noteExternalSubmission(kind: PickyExternalEntryKind, text: String, context: PickyContextPacket) {
        guard kind == .submitMain else { return }
        beginMainTurnGeneration()
        noteMainOverlayContext(context)
        let inputID = UUID()
        interactionCoordinator.accept(
            .externalContextCaptured(inputID: inputID, text: text, context: context),
            correlation: PickyInteractionCorrelation(inputID: inputID, contextID: context.id, source: .system)
        )
    }

    func handleAgentSubmissionAccepted(receipt: PickyAgentSubmissionReceipt, source: String, contextID: String? = nil) {
        PickyAnalytics.trackAgentSubmissionAccepted(sessionID: receipt.sessionID)
        print("🧠 Picky local agent submission accepted: \(receipt.sessionID)")
        PickyLog.notice(
            .latency,
            prefix: "⏱️ Picky latency —",
            message: "event=packetSubmitted contextID=\(contextID ?? "none") sessionID=\(receipt.sessionID) source=\(source)"
        )

        let receiptMessage = receipt.message.trimmingCharacters(in: .whitespacesAndNewlines)
        if !receiptMessage.isEmpty {
            finishAwaitingAgentResponse(visibleText: receiptMessage, spokenText: receiptMessage)
        } else if source == "voice-follow-up" || source == "voice-steer" {
            let shouldEnforceMinimumDisplay = currentVoicePromptPreview != nil
            finishAwaitingAgentResponse(
                visibleText: L10n.t("directMessage.steerDelivered"),
                spokenText: nil,
                enforceMinimumProcessingDuration: shouldEnforceMinimumDisplay,
                deferredSessionID: shouldEnforceMinimumDisplay ? receipt.sessionID : nil
            )
        }
    }

    /// Preserves the retryable cancellation projection while a cancellation
    /// command is awaiting its transport result. Once it resolves, its defer
    /// re-runs the current pill presentation and ordinary disconnect cleanup
    /// resumes for subsequent lifecycle events.
    func handleAgentClientDisconnected() {
        mainConversation.awaitReconnect()
        mainAgentIdentity.connectionChanged(isConnected: false)
        guard pendingMainTurnCancellationCommandIDs.isEmpty else { return }
        finishAwaitingAgentResponse(visibleText: "picky-agentd disconnected", spokenText: nil)
        clearInteractionStateForConnectionLoss()
    }

    func applyAgentEvent(_ event: PickyEvent) {
        mainConversation.apply(event)
        guideMode.apply(event)
        switch event {
        case .sessionProjectionSnapshot, .sessionProjectionTransaction, .sessionProjectionBootstrapComplete, .pickleSessionUpdated:
            // Projection frames are folded into session state by the session view
            // model, which then publishes the transitions this manager subscribes to
            // in `bindSessionProjectionTransitions(to:)`. Reacting to the raw frames
            // here as well would be a second, independently-timed consumer.
            break
        case .sessionResourcesReloaded, .pluginsReloaded,
             .hubStatisticsResult, .usageLimitsResult, .subagentsResult, .packageUpdatesAvailable, .packageConflicts, .packageOperationProgress, .packageOperationCompleted, .mcpServerList, .mcpServersChanged, .mcpServerProposalsChanged, .mcpServerOperationCompleted, .connectorList, .connectorAuthUrlRequested, .connectorOperationCompleted, .connectorsChanged, .memoryList, .memoryOperationCompleted, .memoryDreamingState,
             .pluginResourceList, .pluginResourceOperationCompleted:
            // Progress events are already represented in the HUD. They should not
            // replace a cursor bubble that is currently speaking/showing a real
            // response, otherwise generic text like "작업 진행 중…" hides the answer.
            // pluginsReloaded is handled by the plugin manager controller in the
            // panel; CompanionManager doesn't need to react.
            break
        case .sessionProjectionRemoved(let sessionId):
            // Another client deleted the session: a voice input aimed at it must not go there.
            invalidateVoiceTargets(removedSessionIDs: [sessionId])
        case .extensionUiRequest(let request):
            latestAgentSessionSummary = request.prompt ?? request.title ?? "Agent is waiting for input"
        case .quickReply(let reply):
            PickyLog.notice(
                .latency,
                prefix: "⏱️ Picky latency —",
                message: "event=quickReplyReceived contextID=\(reply.contextId) sessionID=\(reply.sessionId ?? "none") chars=\(reply.text.count)"
            )
            applyQuickReplyEvent(reply)
        case .mainTurnSettled(let contextID, let isFinal):
            mainActivity.scheduleClear()
            applyMainTurnSettled(contextID: contextID)
            onboarding?.mainTurnSettled(contextID: contextID, isFinal: isFinal)
        case .mainNarrationChunk(let chunk):
            applyMainNarrationChunk(chunk)
        case .mainVisualNarrationSegmentPrepared(let segment):
            applyVisualNarrationSegmentPrepared(segment)
        case .mainVisualNarrationSegmentSentence(let sentence):
            applyVisualNarrationSegmentSentence(sentence)
        case .mainVisualNarrationSegmentCommitted(let segment):
            applyVisualNarrationSegmentCommitted(segment)
        case .externalEntryAccepted(let accepted):
            guard let sessionId = accepted.sessionId else { break }
            interactionCoordinator.accept(
                .agentSubmissionAccepted(contextID: accepted.contextId, sessionID: sessionId, inputID: nil),
                correlation: PickyInteractionCorrelation(contextID: accepted.contextId, sessionID: sessionId, source: .agent)
            )
        case .mainMessagesSnapshot(let messages): onboarding?.restoreReply(from: messages)
        case .mainMessageAppended(let message): PickyDeepLinkDispatcher.shared.handleFirstLink(inAssistantMessage: message)
        case .mainAgentSessionInfoUpdated, .mainAgentModelsSnapshot, .mainTaskModelPresets:
            break // The conversation owner applies these; snapshots never dispatch links.
        case .mainActivityUpdated(let activity):
            guard let activity else {
                mainActivity.scheduleClear()
                break
            }
            mainActivity.apply(activity)
        case .mainExtensionUiRequested(let request):
            mainActivity.setPendingQuestion(request)
        case .mainExtensionUiCancelled(let requestId):
            mainActivity.clearPendingQuestion(id: requestId)
        case .mainTasksUpdated(let snapshot): mainTasks.apply(snapshot)
        case .alarmsUpdated(let list): alarms.apply(list)
        case .alarmCommandResult, .cronJobCommandResult: break
        case .pointerOverlayRequested(let request):
            applyPointerOverlayRequest(request)
        case .annotationOverlayRequested(let request):
            applyAnnotationOverlayRequest(request)
        case .error(let error):
            // A Pickle composer's autocomplete refusal after a rebind: the composer asks again, the main agent is untouched.
            if error.code == PickySessionListViewModel.staleAutocompleteGenerationCode { break }
            if let commandID = error.commandId,
               pendingMainQuestionAnswerCommandIDs.contains(commandID)
                || pendingMainTurnCancellationCommandIDs.contains(commandID)
                || completedMainTurnCancellationCommandIDs.contains(commandID)
                || PickyInboxCommandID.owns(commandID)
                || PickyMeetingCommandID.owns(commandID) || PickyLocalCalendarCommandID.owns(commandID)
                || PickyVaultCommandID.owns(commandID) || PickyArchiveHandoverCommandID.owns(commandID)
                || PickyGithubCommandID.owns(commandID) {
                break
            }
            finishAwaitingAgentResponse(visibleText: error.message, spokenText: nil)
            clearInteractionStateForConnectionLoss()
        case .asyncControlContext, .asyncTaskCommandResult, .hello, .slashCommandsSnapshot, .mainQuestionAnswered,
             .piOAuthStatus, .piOAuthUrlRequested, .piOAuthPromptRequested, .piAuthenticationReloaded,
             .autocompleteCapabilitiesSnapshot, .autocompleteSuggestionsSnapshot, .autocompleteCompletionApplied,
             .rewindTargetsSnapshot, .sessionRuntimeOptionsSnapshot, .toolHistoryDetailResult, .sessionRewound, .sessionRewindUndone, .ack, .commandFanout, .unknown,
             .sessionReplyWritingUpdated, .sessionToolCallPreparingUpdated, .sessionAutoRetryUpdated, .terminalSessionSyncOutcome,
             .pickleCompletionNotice, .externalEntryRequested, .pushToTalkControlRequested, .feedbackSubmissionRequested, .appControlRequested, .pickySettingsRequested, .deviceControlRequested, .deviceControlSignal, .debugAppRequested, .coreSettingsSnapshot, .dockLayoutSnapshot, .pickleFoldersSnapshot, .inbox, .meeting, .localCalendar, .vault, .githubConnectorUpdated, .githubPullRequestsUpdated, .githubPullRequestDetail, .githubActionResult, .githubResponseStylesUpdated, .githubResponsePreview, .repositoryResult, .repositoryRemoteResult:
            break
        }
    }

    private func applyQuickReplyEvent(_ reply: PickyQuickReplyEvent) {
        onboarding?.receivedReply(reply, messages: mainConversation.messages)
        let owner = interactionOwner(for: reply.contextId)
        let originSource = reply.originSource ?? owner.map { $0.isVoiceOwned ? .voice : .text }
        let replyKind = reply.replyKind ?? .main
        let acceptQuickReply = {
            self.interactionCoordinator.accept(
                .quickReply(
                    contextID: reply.contextId,
                    text: reply.displayText,
                    originSource: originSource,
                    replyKind: replyKind,
                    sessionID: reply.sessionId,
                    inputID: reply.inputId
                ),
                correlation: PickyInteractionCorrelation(contextID: reply.contextId, sessionID: reply.sessionId, source: .agent)
            )
        }
        if isReplyDismissed(contextID: reply.contextId) {
            // The reply was closed from the cancel pill. Its arrival still ends the wait (the
            // reducer releases the cursor, this releases voice timing) but nothing is shown or said.
            acceptQuickReply()
            releaseAwaitingAgentResponseWithoutReply()
            return
        }
        if reply.didStreamNarration == true {
            interactionCoordinator.accept(
                .streamedQuickReplyFinal(
                    contextID: reply.contextId,
                    text: reply.displayText,
                    originSource: originSource,
                    replyKind: replyKind,
                    sessionID: reply.sessionId,
                    inputID: reply.inputId
                ),
                correlation: PickyInteractionCorrelation(contextID: reply.contextId, sessionID: reply.sessionId, source: .agent)
            )
            return
        }
        if quickReplyWouldUseTTS(owner: owner, replyKind: replyKind),
           quickReplyTTSDeduplicator.isDuplicate(contextID: reply.contextId, replyKind: replyKind, sessionID: reply.sessionId, text: reply.text) {
            return
        }
        if owner != nil || originSource != nil || reply.replyKind != nil {
            acceptQuickReply()
        } else {
            let spoken = sanitizedTextForSpeech(reply.displayText)
            finishAwaitingAgentResponse(visibleText: reply.displayText, spokenText: spoken, enforceMinimumProcessingDuration: true)
        }
    }

    private func applyMainTurnSettled(contextID: String) {
        let doesSettleOwnArmedPickleDispatch = activeArmedPickleDispatch?.contextID == contextID
        if activeArmedPickleDispatch == nil || doesSettleOwnArmedPickleDispatch {
            activeMainTurnFollowUpSessionID = nil
            if doesSettleOwnArmedPickleDispatch {
                activeArmedPickleDispatch = nil
            }
        }
        let isMatchingWaitingTurn: Bool
        if case .waitingForAgent(_, let waitingContextID, _) = interactionCoordinator.projection.state.output {
            isMatchingWaitingTurn = waitingContextID == contextID
        } else {
            isMatchingWaitingTurn = false
        }
        interactionCoordinator.accept(
            .mainTurnSettled(contextID: contextID),
            correlation: PickyInteractionCorrelation(contextID: contextID, source: .agent)
        )
        guard isMatchingWaitingTurn else { return }
        deferredFinishAwaitingAgentResponseTask?.cancel()
        deferredFinishAwaitingAgentResponseTask = nil
        deferredFinishAwaitingAgentResponseSessionID = nil
        responseStateTask?.cancel()
        responseStateTask = nil
        pendingAgentResponseStartedAt = nil
        currentVoicePromptPreview = nil
        if voiceInteractionState.phase == .loading {
            reduceVoiceInteraction(.reset)
        } else {
            applyCursorVoicePresentation()
        }
    }

    private func applyMainNarrationChunk(_ chunk: PickyMainNarrationChunkEvent) {
        PickyLog.notice(
            .latency,
            prefix: "⏱️ Picky latency —",
            message: "event=mainNarrationChunkReceived contextID=\(chunk.contextId) sessionID=\(chunk.sessionId ?? "none") chars=\(chunk.text.count)"
        )
        let owner = interactionOwner(for: chunk.contextId)
        let originSource = chunk.originSource ?? owner.map { $0.isVoiceOwned ? .voice : .text }
        let supportsIncrementalPlayback = ttsPlaybackEnabled && speechPlaybackProvider.supportsIncrementalPlayback
        interactionCoordinator.accept(
            .narrationChunk(
                contextID: chunk.contextId,
                text: chunk.text,
                originSource: originSource,
                replyKind: chunk.replyKind ?? .main,
                sessionID: chunk.sessionId,
                shouldSpeak: supportsIncrementalPlayback,
                shouldSpeakFinalReply: ttsPlaybackEnabled && !supportsIncrementalPlayback,
                leadingBreak: chunk.leadingBreak
            ),
            correlation: PickyInteractionCorrelation(contextID: chunk.contextId, sessionID: chunk.sessionId, source: .agent)
        )
    }

    func beginMainTurnGeneration() {
        mainTurnGeneration &+= 1
        activeArmedPickleDispatch = nil
    }

    private func isCurrentArmedPickleDispatch(_ dispatch: ArmedPickleDispatch) -> Bool {
        activeArmedPickleDispatch?.token == dispatch.token
            && mainTurnGeneration == dispatch.generation
    }

    private func finishArmedPickleDispatch(_ dispatch: ArmedPickleDispatch) {
        guard isCurrentArmedPickleDispatch(dispatch) else { return }
        activeArmedPickleDispatch = nil
        activeMainTurnFollowUpSessionID = nil
    }

    func updatePassiveAgentSummary(_ summary: String) {
        guard voiceState != .responding else { return }
        latestAgentSessionSummary = summary
    }
}
