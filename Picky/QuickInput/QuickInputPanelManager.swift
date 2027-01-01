//
//  QuickInputPanelManager.swift
//  Picky
//
//  Owns the floating Quick Input composer — a non-activating NSPanel that appears
//  near the cursor when the user double-taps Control. Mirrors the panel
//  patterns used by MenuBarPanelManager (KeyablePanel) and
//  CompanionResponseOverlay (cursor-relative positioning + screen clamping).
//

import AppKit
import Combine
import SwiftUI

/// NSPanel subclass that can take key window status while still using the
/// `.nonactivatingPanel` style so the host app does not lose foreground focus.
private final class QuickInputKeyablePanel: PickySecureSurfacePanel, PickyScreenCaptureExcludedWindow {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }
}

@MainActor
final class QuickInputPanelManager {
    /// Horizontal offset from the cursor to the leading edge of the visible pill.
    private let cursorOffsetX: CGFloat = 18
    /// Vertical gap below the cursor before the visible pill is placed.
    private let cursorOffsetY: CGFloat = 12
    /// Transparent breathing room so the capsule shadow is not clipped into a rectangle.
    private let shadowOutset: CGFloat = QuickInputPanelLayout.shadowOutset
    /// Estimated rendered height; used for first-frame placement before
    /// SwiftUI reports its actual fitting size.
    private let estimatedPanelHeight: CGFloat = QuickInputPanelLayout.estimatedPanelHeight
    private let panelWidth: CGFloat = QuickInputPanelLayout.panelWidth

    private let viewModel = QuickInputPanelViewModel()
    /// The main agent's Tasks and delegation questions, shown in the history
    /// card. CompanionManager attaches its store before the panel first opens.
    private var mainTasks = PickyMainTaskStore()
    private var scrollWheelMonitor: Any?
    private let appearanceStore: PickyAppearanceStore
    private let fontScaleStore: PickyAppFontScaleStore
    private let mainAgentIdentity: PickyMainAgentIdentityStore
    private let windowing: PickyPanelWindowing
    /// False in a unit test that did not replace `windowing`: the panel then never reaches the desktop.
    private let presentsPanel: Bool
    private var panel: QuickInputKeyablePanel?
    /// When the send in flight began, for the log line of a presentation it blocked.
    private var sendingSince: Date?
    /// The original cursor anchor remains fixed while the transcript changes
    /// height, so newly appended messages grow above the pill instead of
    /// moving the composer away from where it was invoked.
    private var lastCursorLocation: CGPoint?
    private var isRepositionScheduled = false
    private var isDraftResizeScheduled = false
    private var draftObservation: AnyCancellable?
    private var errorObservation: AnyCancellable?
    private var replyObservation: AnyCancellable?

    /// Called when the user submits a non-empty message. The host (typically
    /// CompanionManager) is responsible for performing the actual delivery and
    /// for calling `panelDidFinishSending(success:errorMessage:)` afterwards.
    var onSubmit: (String, QuickInputRecipientProjection) -> Void = { _, _ in }
    var onRecoverMainTurn: PickyMainFailureSend? { didSet { viewModel.onRecoverMainTurn = onRecoverMainTurn } }
    var onStartNewSession: @MainActor () async -> String? = { nil }
    var onVisibilityChange: (Bool) -> Void = { _ in }
    /// Quick Input's screen-context button. The host owns the display choices.
    var onToggleScreenContext: () -> Void = {}
    /// Opens the Pickle an answered delegation question created ("Open Pickle").
    var pickleOpener: PickyPickleOpener? {
        get { viewModel.pickleOpener }
        set { viewModel.pickleOpener = newValue }
    }

    /// Logical visibility remains true while an optimistically hidden draft is
    /// in flight so CompanionManager keeps its ink-capture lifecycle intact.
    var isPanelVisible: Bool { viewModel.isSending || panel?.isVisible == true }

    /// True while this panel visibly owns keyboard input (and therefore ESC as
    /// its close key). A hidden panel that lingers as key window does not count.
    var visiblyOwnsKeyWindow: Bool { panel?.isKeyWindow == true && panel?.isVisible == true }
    var isSending: Bool { viewModel.isSending }

    func containsInteractiveGlobalPoint(_ point: CGPoint) -> Bool {
        guard let panel, panel.isVisible else { return false }
        return panel.frame
            .insetBy(dx: shadowOutset, dy: shadowOutset)
            .insetBy(dx: -8, dy: -8)
            .contains(point)
    }

    init(
        appearanceStore: PickyAppearanceStore? = nil,
        fontScaleStore: PickyAppFontScaleStore? = nil,
        mainAgentIdentity: PickyMainAgentIdentityStore? = nil,
        windowing: PickyPanelWindowing? = nil
    ) {
        self.windowing = windowing ?? .takingKeyboard
        presentsPanel = windowing != nil || PickyRuntimeEnvironment.allowsUserEnvironmentEffects
        self.appearanceStore = appearanceStore ?? PickyAppearanceStore()
        self.fontScaleStore = fontScaleStore ?? PickyAppFontScaleStore()
        // The fallback is read-only and in-memory; it never opens the user's settings.
        self.mainAgentIdentity = mainAgentIdentity ?? .readOnlyFallbackForLeafViews()
        viewModel.onSubmit = { [weak self] text, recipient in
            self?.handleSubmit(text, recipient: recipient)
        }
        viewModel.onStartNewSession = { [weak self] in
            guard let self else { return L10n.t("error.directMessage.fallback") }
            return await self.onStartNewSession()
        }
        viewModel.onToggleScreenContext = { [weak self] in
            self?.onToggleScreenContext()
        }
        viewModel.onClose = { [weak self] in
            self?.dismiss()
        }
        draftObservation = viewModel.$draftText.dropFirst().removeDuplicates().sink { [weak self] _ in
            self?.scheduleResizeForContentChange()
        }
        // The error line is inside the card, above the controls, so it changes the card's height like a draft line does.
        errorObservation = viewModel.$errorMessage.dropFirst().removeDuplicates().sink { [weak self] _ in
            self?.scheduleResizeForContentChange()
        }
        replyObservation = viewModel.$replyTo.dropFirst().removeDuplicates().sink { [weak self] _ in
            self?.scheduleResizeForContentChange()
        }
    }

    /// Opens the pill anchored near `cursorLocation` (global AppKit screen
    /// coordinates). If the panel is already visible, it is repositioned and
    /// the field is re-focused.
    func presentPanel(
        near cursorLocation: CGPoint,
        recipient: QuickInputRecipientProjection = .main
    ) {
        guard !viewModel.isSending else {
            let seconds = sendingSince.map { String(Int(Date().timeIntervalSince($0))) } ?? "unknown"
            windowing.log("quick input blocked | reason=sending seconds=\(seconds) \(windowing.describe(panel))")
            return
        }
        viewModel.errorMessage = nil
        lastCursorLocation = cursorLocation

        guard presentsPanel else {
            viewModel.beginPresentation(recipient: recipient)
            onVisibilityChange(true)
            return
        }

        if panel == nil {
            createPanel()
        }
        updateHistoryCardHeightLimit(near: cursorLocation)
        positionPanelNearCursor(cursorLocation)
        let rebuilt = panel.map { windowing.show($0, rebuild: { self.makePanel() }) } ?? false
        windowing.log("quick input shown | \(windowing.describe(panel)) rebuilt=\(rebuilt)")
        // After a rebuild too: it asks for the cursor in the window that is on screen now.
        viewModel.beginPresentation(recipient: recipient)
        installScrollWheelMonitorIfNeeded()
        onVisibilityChange(true)
    }

    /// Hides the pill and clears any draft text.
    func dismiss() {
        if isPanelVisible { windowing.log("quick input closed | \(windowing.describe(panel))") }
        viewModel.draftText = ""
        viewModel.replyTo = nil
        viewModel.errorMessage = nil
        viewModel.isSending = false
        sendingSince = nil
        removeScrollWheelMonitor()
        panel?.orderOut(nil)
        onVisibilityChange(false)
    }

    /// Solidifies the history card on genuine user scrolls. Scroll-wheel and
    /// trackpad events over the panel are observed here because programmatic
    /// `scrollTo` never produces `NSEvent`s, which cleanly separates the
    /// initial anchor scroll from user intent.
    private func installScrollWheelMonitorIfNeeded() {
        guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return }
        guard scrollWheelMonitor == nil else { return }
        scrollWheelMonitor = NSEvent.addLocalMonitorForEvents(matching: .scrollWheel) { [weak self] event in
            MainActor.assumeIsolated {
                guard let self, let panel = self.panel, event.window === panel else { return }
                self.viewModel.markHistoryUserScroll()
            }
            return event
        }
    }

    private func removeScrollWheelMonitor() {
        guard let scrollWheelMonitor else { return }
        NSEvent.removeMonitor(scrollWheelMonitor)
        self.scrollWheelMonitor = nil
    }

    /// Shares CompanionManager's Task store with the history card. The panel
    /// view is built on first presentation, which reads this store.
    func attachMainTasks(_ store: PickyMainTaskStore) {
        mainTasks = store
    }

    /// The main-agent message the draft replies to, read when it is sent.
    var replyTo: PickyReplyReference? { viewModel.replyTo }

    /// Pushes the main-agent transcript into the panel. It is intentionally a
    /// snapshot: `CompanionManager` remains the sole owner of message state.
    func updateRecentMessages(_ messages: [PickyMainAgentMessage]) {
        viewModel.recentMessages = Array(messages.suffix(100))
        scheduleRepositionForHistoryChangeIfNeeded()
    }

    /// Number of displays the next request attaches; nil hides the button.
    func updateScreenContextIncludedCount(_ count: Int?) {
        guard viewModel.screenContextIncludedCount != count else { return }
        viewModel.screenContextIncludedCount = count
    }

    #if DEBUG
    /// Test-only accessor so unit tests can assert that public manager calls
    /// land on the underlying view model. Not exposed in release builds.
    var viewModelForTesting: QuickInputPanelViewModel { viewModel }
    var panelForTesting: NSPanel? { panel }
    #endif

    /// Called by the host after the submission task finishes. The pill was
    /// hidden optimistically at submit time. On success it is formally
    /// dismissed; on failure it is restored with its draft intact for retry.
    func panelDidFinishSending(success: Bool, errorMessage: String?) {
        let recipient = viewModel.recipient
        viewModel.isSending = false
        sendingSince = nil
        if success {
            PickyHubActivityLedger.shared.record(.quickInput)
            dismiss()
        } else {
            let cursorLocation = NSEvent.mouseLocation
            presentPanel(near: cursorLocation, recipient: recipient)
            viewModel.errorMessage = errorMessage ?? L10n.t("error.directMessage.fallback")
            // The error line makes the card taller. Place the panel again now, before the reopened
            // panel is drawn: left to the next turn of the run loop, AppKit can grow the panel first,
            // keeping its top edge, and the card's bottom edge drops by the line and comes back.
            if presentsPanel {
                positionPanelNearCursor(cursorLocation)
            }
        }
    }

    // MARK: - Private

    private func handleSubmit(_ text: String, recipient: QuickInputRecipientProjection) {
        viewModel.isSending = true
        sendingSince = Date()
        viewModel.errorMessage = nil
        // Keep the manager's visibility state (and its ink capture) alive
        // until delivery completes, but remove the pill immediately.
        panel?.orderOut(nil)
        onSubmit(text, recipient)
    }

    private func createPanel() {
        let quickInputView = QuickInputPanelView(viewModel: viewModel, tasks: mainTasks, mainAgentIdentity: mainAgentIdentity)
            .environmentObject(appearanceStore)
            .modifier(PickyPreferredColorSchemeModifier(store: appearanceStore))
        let rootView = PickyAppFontScaleRoot(store: fontScaleStore) { quickInputView }
        let hostingView = NSHostingView(rootView: LocalizedHostingRoot { rootView })
        hostingView.frame = NSRect(x: 0, y: 0, width: panelWidth, height: estimatedPanelHeight)
        makePanel().contentView = hostingView
    }

    /// An empty panel, which becomes the manager's panel.
    private func makePanel() -> QuickInputKeyablePanel {
        let quickInputPanel = QuickInputKeyablePanel(
            contentRect: NSRect(x: 0, y: 0, width: panelWidth, height: estimatedPanelHeight),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        quickInputPanel.isFloatingPanel = true
        quickInputPanel.level = .statusBar
        quickInputPanel.isOpaque = false
        quickInputPanel.backgroundColor = .clear
        quickInputPanel.hasShadow = false
        quickInputPanel.hidesOnDeactivate = false
        quickInputPanel.isExcludedFromWindowsMenu = true
        quickInputPanel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
        quickInputPanel.isMovableByWindowBackground = false
        quickInputPanel.titleVisibility = .hidden
        quickInputPanel.titlebarAppearsTransparent = true
        panel = quickInputPanel
        return quickInputPanel
    }

    private func scheduleRepositionForHistoryChangeIfNeeded() {
        guard panel?.isVisible == true,
              let cursorLocation = lastCursorLocation,
              !isRepositionScheduled else { return }
        isRepositionScheduled = true
        // Coalesce a snapshot plus appended-message update into one fitting-size
        // pass after SwiftUI has laid out the revised transcript.
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            self.isRepositionScheduled = false
            self.updateHistoryCardHeightLimit(near: cursorLocation)
            self.positionPanelNearCursor(cursorLocation)
        }
    }

    /// A draft that wraps makes the card taller and one that lost a line makes
    /// it shorter, and the panel with it; so does the error line of a failed
    /// send. This runs after the event that changed the content and before that
    /// change is drawn: the new content is laid out here, and when its height
    /// differs from the panel's, the panel is resized in the same pass, so the
    /// new line and the taller panel show together. The panel's bottom edge
    /// stays put (see `positionPanelNearCursor`), so the card grows and shrinks
    /// at its top.
    private func scheduleResizeForContentChange() {
        guard panel?.isVisible == true, lastCursorLocation != nil, !isDraftResizeScheduled else { return }
        isDraftResizeScheduled = true
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            self.isDraftResizeScheduled = false
            guard let panel = self.panel, panel.isVisible,
                  let cursorLocation = self.lastCursorLocation,
                  let contentView = panel.contentView else { return }
            contentView.layoutSubtreeIfNeeded()
            let fittingHeight = max(contentView.fittingSize.height, self.estimatedPanelHeight)
            guard abs(fittingHeight - panel.frame.height) > 0.5 else { return }
            self.positionPanelNearCursor(cursorLocation)
        }
    }

    private func updateHistoryCardHeightLimit(near cursorLocation: CGPoint) {
        let screen = NSScreen.screens.first(where: { $0.frame.contains(cursorLocation) }) ?? NSScreen.main
        let visibleFrame = screen?.visibleFrame
        // The pill's top remains cursorOffsetY below the cursor. Everything
        // above that point belongs to the history section, including the
        // always-reserved new-session action row and the card's shadow.
        let pillTop = cursorLocation.y - cursorOffsetY
        let spaceAbovePill = visibleFrame.map {
            max(
                0,
                $0.maxY
                    - pillTop
                    - QuickInputPanelLayout.historyPillSpacing
                    - QuickInputPanelLayout.historyActionReservedHeight
                    - shadowOutset
            )
        }
        viewModel.historyCardHeightLimit = QuickInputHistoryPolicy.cardHeightLimit(
            visibleScreenHeight: visibleFrame?.height,
            spaceAbovePill: spaceAbovePill
        )
    }

    /// Positions the pill so that, with a draft of one line, its top-leading
    /// corner sits just below and to the right of the cursor. The transcript is
    /// stacked above it, and a draft that wraps makes the pill taller; both only
    /// expand the panel upward, so the pill's bottom edge stays where it was
    /// invoked. The full panel remains clamped to the visible frame of the
    /// screen containing the cursor.
    private func positionPanelNearCursor(_ cursorLocation: CGPoint) {
        guard let panel else { return }

        // Resize first so the fitting height is up-to-date for placement.
        panel.contentView?.layoutSubtreeIfNeeded()
        let fittingSize = panel.contentView?.fittingSize
            ?? CGSize(width: panelWidth, height: estimatedPanelHeight)
        let panelSize = CGSize(
            width: panelWidth,
            height: max(fittingSize.height, estimatedPanelHeight)
        )

        // AppKit coordinates grow upward. The pill is the bottom-most child in
        // the SwiftUI stack, so this origin is independent of the transcript's
        // height and of how many lines the draft takes.
        var originX = cursorLocation.x + cursorOffsetX - shadowOutset
        var originY = cursorLocation.y - cursorOffsetY - QuickInputPanelLayout.composerHeight - shadowOutset

        if let screen = NSScreen.screens.first(where: { $0.frame.contains(cursorLocation) })
            ?? NSScreen.main {
            let visibleFrame = screen.visibleFrame

            if originX + panelSize.width > visibleFrame.maxX {
                originX = cursorLocation.x - cursorOffsetX - panelSize.width + shadowOutset
            }
            originX = max(visibleFrame.minX, min(originX, visibleFrame.maxX - panelSize.width))
            originY = max(visibleFrame.minY, min(originY, visibleFrame.maxY - panelSize.height))
        }

        panel.setFrame(NSRect(origin: CGPoint(x: originX, y: originY), size: panelSize), display: true)
    }
}
