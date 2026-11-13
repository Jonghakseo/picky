//
//  PickyHUDOverlayManager.swift
//  Picky
//
//  Screen-edge HUD panel lifecycle and placement. One panel per attached
//  display so the dock is always visible on every monitor; per-screen UI
//  state (hover, pin, preview) lives inside each PickyHUDView's @State while
//  the shared session model drives every panel in lockstep.
//

import AppKit
import Combine
import SwiftUI

@MainActor
final class PickyHUDOverlayManager {
    let viewModel: any PickyHUDSessionLifecycle
    let appearanceStore: PickyAppearanceStore
    let fontScaleStore: PickyAppFontScaleStore
    let visibilityStore: PickyHUDVisibilityStore
    var usageLimitsStore: PickyUsageLimitsStore? // Plan limits for the context popover; set before start(), nil in tests.
    var cronScheduleStore: PickyCronSessionScheduleStore? // Session Cron runs for the dock and composer; set before start(), nil in tests.
    var githubPullRequestStore: PickyGithubPullRequestStore? { didSet { githubUnlinkCancellable = subscribeToGithubUnlinks(githubPullRequestStore) } } // PR chip and dock dots; set before start(), nil in tests.
    let actualPanelVisibilityStore: PickyHUDActualPanelVisibilityStore
    private let screenReconfigurationEffectExecutor = PickyHUDScreenReconfigExecutor()
    private let settingsStore: PickySettingsStore
    private let settingsPersistence: PickySettingsPersistenceCoordinator
    private let composerDictation: PickyComposerDictationController?
    private let presentSessionPanels: ((CGDirectDisplayID?) -> Void)?
    private var visibilityCancellable: AnyCancellable?
    private var dockSnapshotCancellable: AnyCancellable?
    private var lastHandledAuthoritativeRemovalRevision: UInt64 = 0
    private let collapsedHeight: CGFloat = 180
    private let minimumHeight: CGFloat = 48

    /// Stable, per-display state. Keyed by `CGDirectDisplayID` because AppKit
    /// hands us new `NSScreen` instances whenever the screen configuration
    /// changes; the display ID survives those rebuilds as long as the physical
    /// monitor stays connected.
    struct PanelEntry {
        let panel: PickyHUDPanel
        let placement: PickyHUDPlacement
        var pendingShrinkTask: Task<Void, Never>?
        var lastContentSize: CGSize
        var lastCardMeasuredSize: CGSize?
        /// Visible chrome frames (dock rail, conversation card) reported by
        /// SwiftUI in the HUD root's top-left coordinate space. Consulted by
        /// ink capture so only rendered pixels pass clicks through.
        var visibleChromeFrames: [CGRect] = []
        /// Open conversation card frame in the same HUD-root space, or nil.
        var conversationCardFrame: CGRect?
    }

    private struct ArchiveUndoToastEntry {
        let panel: PickyHUDPanel
        var dismissTask: Task<Void, Never>?
        var toast: PickyHUDArchiveUndoToast?
    }

    var panelsByDisplayID: [CGDirectDisplayID: PanelEntry] = [:]
    private var archiveUndoToastsByDisplayID: [CGDirectDisplayID: ArchiveUndoToastEntry] = [:]
    private var actionFailureCancellable: AnyCancellable?
    private var githubUnlinkCancellable: AnyCancellable?
    private var daemonHealthCancellable: AnyCancellable?
    private var daemonHealthStore: PickyDaemonHealthStore?
    private var onShowDaemonHealthDetails: (() -> Void)?
    /// The mailbox's arrival notice every display's dock shows; the presenter set by `attachInbox` writes it.
    let dockMailState = PickyHUDDockMailState()
    var inboxArrivalNotices: PickyInboxArrivalNoticePresenter?
    lazy var noticePanels = PickyHUDNoticePanelsController(environment: .init(
        makeHostingView: { [weak self] content in
            guard let self else { return NSView() }
            let root = PickyAppFontScaleRoot(store: self.fontScaleStore) {
                content
                    .environmentObject(self.appearanceStore)
                    .modifier(PickyPreferredColorSchemeModifier(store: self.appearanceStore))
            }
            return NSHostingView(rootView: LocalizedHostingRoot { root })
        },
        isDockVisible: { [weak self] in self?.visibilityStore.isVisible(for: $0) ?? false },
        screen: { [weak self] in self?.screen(for: $0) },
        hudDisplayIDs: { [weak self] in (self?.panelsByDisplayID.keys).map { $0.sorted() } ?? [] },
        pointerDisplayID: { [weak self] in self?.displayID(at: NSEvent.mouseLocation) },
        onHealthAction: { [weak self] in self?.daemonHealthStore?.perform($0) },
        onShowHealthDetails: { [weak self] in self?.onShowDaemonHealthDetails?() }
    ))
    /// Report panel attached beside the open card. Owned here because only the
    /// HUD knows where each display's card is.
    private(set) lazy var reportSidePanel = PickyReportSidePanelController(environment: .init(
        anchor: { [weak self] sessionID in
            self?.reportSidePanelAnchor(for: sessionID) ?? .unavailable
        },
        makeHostingView: { [weak self] content in
            guard let self else { return NSView() }
            let root = PickyAppFontScaleRoot(store: self.fontScaleStore) {
                content
                    .environmentObject(self.appearanceStore)
                    .modifier(PickyPreferredColorSchemeModifier(store: self.appearanceStore))
            }
            return NSHostingView(rootView: LocalizedHostingRoot { root })
        },
        makeViewerModel: { PickyReportViewerPresenter.shared.makeViewerModel(for: $0) }
    ))
    private var hudPanelFrameObservers: [NSObjectProtocol] = []
    private var screenParametersObserver: NSObjectProtocol?
    private var settingsObserver: NSObjectProtocol?
    private var defaultDockSizePreset: PickyHUDDockSizePreset
    private var currentDockSizesByDisplayID: [String: PickyHUDDockSizePreset]
    private var currentGroupCollapseByDisplayID: [String: [String: Bool]]
    private var currentDockExpansionPinnedByDisplayID: [String: Bool]
    private var currentCardSizesByDisplayID: [String: PickyHUDCardSize]

    /// Per-display dock position state. Each display remembers its own side,
    /// anchor percent, and horizontal offset so users can place the dock
    /// independently on each monitor. Keyed by display ID string.
    private var currentPositionsByDisplayID: [String: PickyHUDDockPosition]
    /// Snapshot of all positions at drag start so deltas accumulate from the
    /// original anchor rather than the previous frame's clamped value.
    private var dragStartPositionsByDisplayID: [String: PickyHUDDockPosition]?
    private var resizeStartCardSizesByDisplayID: [String: PickyHUDCardSize]?
    private var pendingCardResize: (displayID: CGDirectDisplayID, delta: CGPoint)?
    private var pendingCardResizeTask: Task<Void, Never>?
    private var lastCardResizeAppliedAt: Date?

    init(
        viewModel: any PickyHUDSessionLifecycle,
        appearanceStore: PickyAppearanceStore,
        fontScaleStore: PickyAppFontScaleStore,
        visibilityStore: PickyHUDVisibilityStore,
        actualPanelVisibilityStore: PickyHUDActualPanelVisibilityStore? = nil,
        settingsStore: PickySettingsStore,
        composerDictation: PickyComposerDictationController? = nil,
        presentSessionPanels: ((CGDirectDisplayID?) -> Void)? = nil
    ) {
        self.viewModel = viewModel
        self.appearanceStore = appearanceStore
        self.fontScaleStore = fontScaleStore
        self.visibilityStore = visibilityStore
        self.actualPanelVisibilityStore = actualPanelVisibilityStore ?? PickyHUDActualPanelVisibilityStore()
        self.settingsStore = settingsStore
        self.settingsPersistence = .shared(for: settingsStore)
        self.composerDictation = composerDictation
        self.presentSessionPanels = presentSessionPanels
        let settings = settingsStore.load()
        self.currentPositionsByDisplayID = settings.hudDockPositions
        self.defaultDockSizePreset = settings.hudDockSizePreset
        self.currentDockSizesByDisplayID = settings.hudDockSizePresetsByDisplayID
        self.currentGroupCollapseByDisplayID = settings.hudDockGroupCollapseByDisplayID
        self.currentDockExpansionPinnedByDisplayID = settings.hudDockExpansionPinnedByDisplayID
        self.currentCardSizesByDisplayID = settings.hudCardSizes
        self.dockSnapshotCancellable = viewModel.dockState.$snapshot.sink { [weak self] snapshot in
            self?.consumeAuthoritativeRemovalEvent(snapshot.authoritativeRemovalEvent)
        }
    }

    /// Collapse only this display's dock. Keep its panel and placement alive so
    /// session/card state can be restored without changing persistent visibility.
    func minimizeDock(displayID: CGDirectDisplayID) {
        guard var entry = panelsByDisplayID[displayID], !entry.placement.isMinimized else { return }
        actualPanelVisibilityStore.setOpenedSession(nil, for: displayID)
        entry.visibleChromeFrames = []
        entry.panel.minimizeDockInput()
        panelsByDisplayID[displayID] = entry
        entry.placement.isMinimized = true
        noticePanels.sync()
    }

    /// Get the live position for a display. Returns defaults for unknown displays.
    func position(for displayID: CGDirectDisplayID) -> PickyHUDDockPosition {
        var position = PickyHUDDockPosition.resolved(
            in: currentPositionsByDisplayID,
            displayKey: String(displayID)
        )
        guard position.side.orientation == .vertical,
              let visibleHeight = screen(for: displayID)?.visibleFrame.height else {
            return position
        }
        let keepVisible = dockRailCrossSize(for: position.side, displayID: displayID)
        let maxAnchorPercent = PickyHUDDockLayout.maxDockTopAnchorPercent(
            visibleHeight: visibleHeight,
            keepVisible: keepVisible
        )
        position.anchorPercent = min(max(position.anchorPercent, PickySettings.dockTopAnchorPercentRange.lowerBound), maxAnchorPercent)
        return position
    }

    /// Update position for a display after drag/double-click.
    private func setPosition(_ position: PickyHUDDockPosition, for displayID: CGDirectDisplayID) {
        currentPositionsByDisplayID[String(displayID)] = position
    }

    private func cardSize(for displayID: CGDirectDisplayID) -> PickyHUDCardSize? {
        currentCardSizesByDisplayID[String(displayID)]
    }

    private func cardWidth(for displayID: CGDirectDisplayID) -> CGFloat {
        cardSize(for: displayID)?.width ?? PickyHUDCardSize.defaultWidth
    }

    private func panelWidth(for displayID: CGDirectDisplayID, dockSide: PickyHUDDockSide? = nil) -> CGFloat {
        let side = dockSide ?? position(for: displayID).side
        var horizontalRailLength: CGFloat = 0
        if side.orientation == .horizontal, let screen = screen(for: displayID) {
            horizontalRailLength = horizontalDockRailLength(for: screen, displayID: displayID, dockSide: side)
        }
        let intrinsicWidth = PickyHUDDockLayout.panelWidth(
            cardWidth: cardWidth(for: displayID),
            dockSide: side,
            horizontalRailLength: horizontalRailLength,
            metrics: PickyHUDDockMetrics(preset: dockSizePreset(for: displayID)),
            dockRailCrossSize: dockRailCrossSize(for: side, displayID: displayID)
        )
        guard side.orientation == .horizontal,
              let screen = screen(for: displayID) else {
            return intrinsicWidth
        }
        // A horizontal rail scrolls its rows rather than widening the
        // transparent panel offscreen. Keep the entire panel inside the same
        // visible-frame margins used by the other horizontal placement math.
        let screenWidth = max(0, screen.visibleFrame.width - (PickyHUDDockLayout.screenMargin * 2))
        return min(intrinsicWidth, screenWidth)
    }

    /// Reserved cross-axis footprint. Horizontal rails reserve the name row
    /// even while it is hidden; pointer input uses the reported visible shell.
    private func dockRailCrossSize(for dockSide: PickyHUDDockSide, displayID: CGDirectDisplayID?) -> CGFloat {
        PickyHUDDockRailLayoutPolicy.crossSize(
            dockSide: dockSide,
            metrics: PickyHUDDockMetrics(preset: dockSizePreset(for: displayID)),
            fontScale: fontScaleStore.cgValue
        )
    }

    func projectedDockProjection(for displayID: CGDirectDisplayID) -> PickyDockProjection {
        PickyDockProjector.project(
            layout: viewModel.dockState.snapshot.dockLayout.applyingGroupCollapseOverrides(
                currentGroupCollapseByDisplayID[String(displayID)] ?? [:]
            ),
            visibleSessionIDs: Array(viewModel.dockState.snapshot.activeSessions.reversed().map(\.id))
        )
    }

    private func horizontalDockRailLength(
        for screen: NSScreen,
        displayID: CGDirectDisplayID,
        dockSide: PickyHUDDockSide
    ) -> CGFloat {
        let metrics = PickyHUDDockMetrics(preset: dockSizePreset(for: displayID))
        let projection = projectedDockProjection(for: displayID)
        let contentLength = PickyHUDDockRailLayoutPolicy.contentLength(
            projection: projection,
            activeSessionIDs: Set(viewModel.dockState.snapshot.activeSessions.map(\.id)),
            dockSide: dockSide,
            metrics: metrics,
            fontScale: fontScaleStore.cgValue,
            hasAlarm: noticePanels.dockAlarmState.isActive,
            hasMail: dockMailState.isActive, hasMeeting: noticePanels.dockMeetingState.isActive
        )
        return PickyHUDDockOverflowPolicy.layout(
            contentLength: contentLength,
            availableLength: computeAvailableDockRailLength(
                for: screen,
                dockSide: dockSide,
                anchorPercent: position(for: displayID).anchorPercent
            ),
            fixedChromeLength: PickyHUDDockRailLayoutPolicy.fixedChromeLength(
                dockSide: dockSide,
                metrics: metrics,
                hasDockAddUtility: !projection.items.isEmpty,
                hasAlarm: noticePanels.dockAlarmState.isActive,
                hasMail: dockMailState.isActive, hasMeeting: noticePanels.dockMeetingState.isActive
            )
        ).railLength
    }

    func start() {
        viewModel.start()
        visibilityCancellable = visibilityStore.$snapshot
            .sink { [weak self] visibility in
                // Apply the EMITTED snapshot. `@Published` emits during `willSet`,
                // so re-reading the store here would observe the pre-change state
                // and permanently lag every dock toggle by one mutation.
                self?.applyDockVisibility(visibility)
            }
        startScreenParametersObserver()
        startSettingsObserver()
        startHUDPanelFrameObservers()
        actionFailureCancellable = viewModel.actionFailures
            .receive(on: DispatchQueue.main)
            .sink { [weak self] failure in
                guard let self else { return }
                let displayID = self.displayID(at: NSEvent.mouseLocation)
                if let displayID { self.hideArchiveUndoToast(displayID: displayID) }
                self.noticePanels.showError(failure, preferredDisplayID: displayID)
            }
    }

    /// Mirrors the primary daemon's health in a persistent HUD panel. `onShowDetails`
    /// opens the Hub dashboard, which keeps the full recovery actions.
    func attachDaemonHealth(_ store: PickyDaemonHealthStore, onShowDetails: @escaping () -> Void) {
        daemonHealthStore = store
        onShowDaemonHealthDetails = onShowDetails
        daemonHealthCancellable = store.$presentation
            .receive(on: DispatchQueue.main)
            .sink { [weak self] presentation in self?.noticePanels.setHealth(presentation) }
    }

    /// Opens the given session in the HUD dock. Used when the user taps a macOS
    /// notification banner; selection alone is not enough because each HUD view keeps
    /// its open card in local `heldSession` state.
    /// Starts the focus recording window (`PickyHUDFocusDiagnostics`) for an open that came from outside the HUD.
    func armFocusDiagnostics(reason: String) {
        PickyHUDFocusDiagnostics.arm(reason: reason) { [weak self] in
            self?.panelsByDisplayID.values.map(\.panel) ?? []
        }
    }

    func focusSession(id: String) {
        // macOS notifications don't expose their display. Snapshot the cursor
        // display before routing so visibility restoration and card open agree.
        focusSession(id: id, targetDisplayID: displayID(at: NSEvent.mouseLocation))
        PickyHUDFocusDiagnostics.record("presented", panels: panelsByDisplayID.values.map(\.panel))
    }

    func focusUnreadOrRecentSession(mouseLocation: CGPoint) {
        let targetDisplayID = displayID(at: mouseLocation)
        focusUnreadOrRecentSession(targetDisplayID: targetDisplayID)
    }

    @discardableResult
    func focusUnreadOrRecentSession(
        targetDisplayID: CGDirectDisplayID?,
        persistVisibility: Bool = true
    ) -> String? {
        guard let sessionID = viewModel.unreadFocusShortcutTargetSessionID() else { return nil }
        focusSession(
            id: sessionID,
            targetDisplayID: targetDisplayID,
            persistVisibility: persistVisibility
        )
        return sessionID
    }

    func focusSession(
        id: String,
        targetDisplayID: CGDirectDisplayID?,
        persistVisibility: Bool = true
    ) {
        // Explicit focus restores only the snapshotted target display. Falling
        // back to all displays is reserved for systems where no display resolves.
        if let targetDisplayID {
            visibilityStore.setVisible(true, for: targetDisplayID, persist: persistVisibility)
        } else {
            visibilityStore.setAllVisible(true, persist: persistVisibility)
        }
        viewModel.requestOpenSession(sessionID: id, targetDisplayID: targetDisplayID)
        if let presentSessionPanels {
            presentSessionPanels(targetDisplayID)
        } else {
            PickyHUDSessionFocusPresenter.present(
                targetDisplayID: targetDisplayID,
                panelsByDisplayID: panelsByDisplayID.mapValues(\.panel)
            )
        }
    }

    func displayID(at location: CGPoint) -> CGDirectDisplayID? {
        let screen = NSScreen.screens.first { $0.frame.contains(location) } ?? NSScreen.main
        return screen?.pickyDisplayID
    }

    func stop() {
        visibilityCancellable = nil
        dockSnapshotCancellable = nil
        actionFailureCancellable = nil
        stopScreenParametersObserver()
        stopSettingsObserver()
        stopHUDPanelFrameObservers()
        viewModel.stop()
        tearDownPanels()
    }

    // MARK: - Report side panel

    private func handleConversationCardFrameChange(displayID: CGDirectDisplayID, frame: CGRect?) {
        guard var entry = panelsByDisplayID[displayID], entry.conversationCardFrame != frame else { return }
        entry.conversationCardFrame = frame
        panelsByDisplayID[displayID] = entry
        updateReportPanelSide(displayID: displayID)
        reportSidePanel.refreshPlacement()
    }

    /// Publishes which side the report panel would open on for this display's
    /// card, so the bubbles' open button can show it before it opens.
    private func updateReportPanelSide(displayID: CGDirectDisplayID) {
        guard let entry = panelsByDisplayID[displayID] else { return }
        var side: PickyReportSidePanelSide?
        if let cardFrame = entry.conversationCardFrame,
           let screen = screen(for: displayID),
           let screenCardFrame = PickyHUDInkPassThroughPolicy.screenRects(
               swiftUIFrames: [cardFrame],
               panelFrame: entry.panel.frame
           ).first {
            side = PickyReportSidePanelLayout.side(
                cardFrame: screenCardFrame,
                visibleFrame: screen.visibleFrame,
                dockSide: position(for: displayID).side
            )
        }
        if entry.placement.reportPanelSide != side {
            entry.placement.reportPanelSide = side
        }
    }

    /// HUD panels move on dock drags and resize on card growth; the side panel
    /// follows both.
    private func startHUDPanelFrameObservers() {
        guard hudPanelFrameObservers.isEmpty else { return }
        let center = NotificationCenter.default
        for name in [NSWindow.didMoveNotification, NSWindow.didResizeNotification] {
            hudPanelFrameObservers.append(center.addObserver(forName: name, object: nil, queue: .main) { [weak self] notification in
                MainActor.assumeIsolated {
                    guard let self, let window = notification.object as? NSWindow,
                          let displayID = self.panelsByDisplayID.first(where: { $0.value.panel === window })?.key
                    else { return }
                    self.updateReportPanelSide(displayID: displayID)
                    self.reportSidePanel.refreshPlacement()
                }
            })
        }
    }

    private func stopHUDPanelFrameObservers() {
        hudPanelFrameObservers.forEach(NotificationCenter.default.removeObserver)
        hudPanelFrameObservers.removeAll()
    }

    private func applyDockVisibility(_ visibility: PickyHUDDockVisibilitySnapshot) {
        syncPanelsForCurrentScreens(visibility: visibility)
        reportSidePanel.refreshPlacement()
        for (displayID, entry) in archiveUndoToastsByDisplayID {
            guard entry.toast != nil else { continue }
            if visibility.isVisible(for: displayID) {
                entry.panel.orderFrontRegardless()
            } else {
                entry.panel.orderOut(nil)
            }
        }
        noticePanels.sync()
    }

    private func tearDownPanels() {
        reportSidePanel.tearDown()
        for (_, entry) in panelsByDisplayID {
            entry.pendingShrinkTask?.cancel()
            entry.panel.orderOut(nil)
            entry.panel.contentView = nil
        }
        for (_, entry) in archiveUndoToastsByDisplayID {
            entry.dismissTask?.cancel()
            entry.panel.orderOut(nil)
            entry.panel.contentView = nil
        }
        panelsByDisplayID.removeAll()
        actualPanelVisibilityStore.removeAllPanels()
        archiveUndoToastsByDisplayID.removeAll()
        noticePanels.tearDown()
    }

    // MARK: - Panel sync

    /// `visibility` carries the just-published snapshot when the sync runs from
    /// the store's change emission; other callers omit it to read the current
    /// settled state.
    private func syncPanelsForCurrentScreens(visibility: PickyHUDDockVisibilitySnapshot? = nil) {
        let visibility = visibility ?? visibilityStore.snapshot
        let screensByDisplayID = Dictionary(
            uniqueKeysWithValues: NSScreen.screens.compactMap { screen in
                screen.pickyDisplayID.map { ($0, screen) }
            }
        )
        let liveDisplayIDs = Set(screensByDisplayID.keys)
        screenReconfigurationEffectExecutor.synchronize(
            liveDisplayIDs: liveDisplayIDs,
            parentDisplayIDs: Set(panelsByDisplayID.keys),
            toastDisplayIDs: Set(archiveUndoToastsByDisplayID.keys),
            effects: .init(
                removeParent: { [weak self] displayID in
                    guard let self,
                          let entry = self.panelsByDisplayID.removeValue(forKey: displayID)
                    else { return }
                    entry.pendingShrinkTask?.cancel()
                    entry.panel.orderOut(nil)
                    // Detach the SwiftUI root, as `tearDownPanels` does: an ordered-out
                    // panel stays alive, so its HUD view would keep observing the dock
                    // and its key monitor would act for the display's new panel.
                    entry.panel.contentView = nil
                    self.actualPanelVisibilityStore.removePanel(for: displayID)
                },
                removeToast: { [weak self] displayID in
                    guard let entry = self?.archiveUndoToastsByDisplayID.removeValue(forKey: displayID) else { return }
                    entry.dismissTask?.cancel()
                    entry.panel.orderOut(nil)
                    entry.panel.contentView = nil
                },
                synchronizeParent: { [weak self] displayID in
                    guard let self, let screen = screensByDisplayID[displayID] else { return }
                    if self.panelsByDisplayID[displayID] == nil {
                        self.panelsByDisplayID[displayID] = self.makePanelEntry(displayID: displayID)
                    }
                    self.positionPanel(on: screen, displayID: displayID)
                    if visibility.isVisible(for: displayID) {
                        self.panelsByDisplayID[displayID]?.panel.orderFrontRegardless()
                    } else {
                        self.panelsByDisplayID[displayID]?.panel.orderOut(nil)
                    }
                },
                synchronizeToast: { [weak self] displayID in
                    self?.positionArchiveUndoToast(displayID: displayID)
                }
            )
        )
        noticePanels.sync()
    }

    func makePanelEntry(displayID: CGDirectDisplayID) -> PanelEntry {
        let initialPanelWidth = panelWidth(for: displayID)
        let hudPanel = PickyHUDPanel(
            contentRect: NSRect(x: 0, y: 0, width: initialPanelWidth, height: collapsedHeight),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        // Sit below the menu bar (24) and the macOS Dock (`kCGDockWindowLevel` = 20)
        // so the system chrome can cover the HUD when they overlap, while remaining
        // above normal app windows / `.floating` panels.
        hudPanel.level = NSWindow.Level(rawValue: 19)
        hudPanel.isOpaque = false
        hudPanel.backgroundColor = .clear
        hudPanel.hasShadow = false
        hudPanel.hidesOnDeactivate = false
        hudPanel.isExcludedFromWindowsMenu = true
        hudPanel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
        // Unique per panel instance: a panel rebuilt for the same display after a
        // screen reconfiguration must not match key-window checks of an old root.
        let panelIdentifier = NSUserInterfaceItemIdentifier("picky-hud-\(displayID)-\(UUID().uuidString)")
        hudPanel.identifier = panelIdentifier
        let closeRequests = PassthroughSubject<Void, Never>()
        hudPanel.onCloseRequested = { closeRequests.send() }
        actualPanelVisibilityStore.track(hudPanel, for: displayID)

        let initialPosition = position(for: displayID)
        let placement = PickyHUDPlacement(
            dockSide: initialPosition.side,
            dockSizePreset: dockSizePreset(for: displayID),
            dockGroupCollapseOverrides: currentGroupCollapseByDisplayID[String(displayID)] ?? [:],
            isDockExpansionPinned: isDockExpansionPinned(for: displayID),
            cardSize: cardSize(for: displayID),
            panelWidth: initialPanelWidth,
            availableDockRailLength: initialAvailableDockRailLength(
                displayID: displayID,
                dockSide: initialPosition.side,
                anchorPercent: initialPosition.anchorPercent
            )
        )
        let openPerformanceTracker = PickyHUDOpenPerformanceTracker()
        let hudRoot = PickyHUDView(
            viewModel: viewModel,
            dockState: viewModel.dockState,
            panelIdentifier: panelIdentifier,
            closeRequests: closeRequests.eraseToAnyPublisher(),
            displayID: displayID,
            placement: placement,
            composerDictation: composerDictation,
            openPerformanceTracker: openPerformanceTracker,
            onSizeChange: { [weak self] size, activeSessionID in
                // SwiftUI animates the card reveal itself. Grow the transparent NSPanel
                // immediately, but defer shrinking it until the collapse animation has
                // finished so shadows/content aren't clipped by the outer container.
                guard let self else { return }
                if let activeSessionID,
                   let attemptToken = openPerformanceTracker.activeToken(sessionID: activeSessionID) {
                    self.resizePanel(
                        displayID: displayID,
                        toContentSize: size,
                        deferShrink: true
                    ) { resizeMilliseconds in
                        PickyPerf.event("hud_open_panel_settled")
                        openPerformanceTracker.markPanelSettled(
                            token: attemptToken,
                            panelResizeMilliseconds: resizeMilliseconds
                        )
                    }
                } else {
                    self.resizePanel(displayID: displayID, toContentSize: size, deferShrink: true)
                }
            },
            onDockHandleDragChanged: { [weak self] delta in
                self?.handleDockDragChanged(displayID: displayID, delta: delta)
            },
            onDockHandleDragEnded: { [weak self] in
                self?.handleDockDragEnded()
            },
            onDockHandleDoubleClick: { [weak self] in
                self?.handleDockHandleDoubleClick(displayID: displayID)
            },
            onDockMinimize: { [weak self] in self?.minimizeDock(displayID: displayID) },
            onDockRestore: { [weak self, weak hudPanel] in hudPanel?.isDockMinimized = false; self?.noticePanels.sync() },
            onCardMeasuredSize: { [weak self] size in
                self?.handleCardMeasuredSize(displayID: displayID, size: size)
            },
            onVisibleChromeFramesChange: { [weak self] report in
                self?.handleVisibleChromeFramesChange(displayID: displayID, report: report)
            },
            onConversationCardFrameChange: { [weak self] frame in
                self?.handleConversationCardFrameChange(displayID: displayID, frame: frame)
            },
            onCardResizeDragChanged: { [weak self] delta in
                self?.handleCardResizeChanged(displayID: displayID, delta: delta)
            },
            onCardResizeDragEnded: { [weak self] in
                self?.handleCardResizeEnded()
            },
            onCardResizeReset: { [weak self] in
                self?.handleCardResizeReset(displayID: displayID)
            },
            onArchiveUndoRequested: { [weak self] sessionID, title in
                self?.showArchiveUndoToast(displayID: displayID, sessionID: sessionID, title: title)
            },
            onChangeDockSizePreset: { [weak self] preset in
                self?.changeDockSizePreset(preset, displayID: displayID)
            },
            onSetDockGroupCollapsed: { [weak self] id, collapsed in
                self?.setDockGroupCollapsed(id: id, collapsed: collapsed, displayID: displayID)
            },
            onSetDockExpansionPinned: { [weak self] pinned in
                self?.setDockExpansionPinned(pinned, displayID: displayID)
            },
            onOpenedSessionChange: { [weak self, weak hudPanel] openedSessionID in
                if openedSessionID == nil, let hudPanel { PickyHUDKeyboardLease.yield(from: hudPanel) }
                self?.actualPanelVisibilityStore.setOpenedSession(openedSessionID, for: displayID)
                self?.reportSidePanel.refreshPlacement()
            }
        )
            .environmentObject(appearanceStore).environment(\.pickyUsageLimitsStore, usageLimitsStore)
            .environment(\.pickyCronScheduleStore, cronScheduleStore)
            .environment(\.pickyGithubPullRequestStore, githubPullRequestStore)
            .modifier(PickyPreferredColorSchemeModifier(store: appearanceStore))
        let dockAlarmState = noticePanels.dockAlarmState
        let dockMailState = dockMailState
        let dockMeetingState = noticePanels.dockMeetingState
        let scaledHudRoot = PickyAppFontScaleRoot(store: fontScaleStore) {
            PickyHUDDockNoticeEnvironment(alarm: dockAlarmState, mail: dockMailState, meeting: dockMeetingState, displayID: displayID) { hudRoot }
        }
        let hostingView = NSHostingView(rootView: LocalizedHostingRoot { scaledHudRoot })
        hostingView.frame = NSRect(x: 0, y: 0, width: initialPanelWidth, height: collapsedHeight)
        hostingView.autoresizingMask = [.width, .height]
        hudPanel.contentView = hostingView

        return PanelEntry(
            panel: hudPanel,
            placement: placement,
            pendingShrinkTask: nil,
            lastContentSize: CGSize(width: initialPanelWidth, height: collapsedHeight),
            lastCardMeasuredSize: nil
        )
    }

    private func positionPanel(on screen: NSScreen, displayID: CGDirectDisplayID) {
        guard let entry = panelsByDisplayID[displayID] else { return }
        // Refresh the per-panel placement before sizing so the SwiftUI card uses the
        // latest available height when it computes its natural size. Otherwise the
        // card might keep the stale 1080 cap on the first frame after a screen
        // configuration change or an anchor drag.
        updatePlacement(for: screen, displayID: displayID)
        let contentSize = entry.panel.contentView?.fittingSize ?? entry.lastContentSize
        resizePanel(displayID: displayID, toContentSize: contentSize, deferShrink: false)
    }

    private func updatePlacement(for screen: NSScreen, displayID: CGDirectDisplayID) {
        guard let entry = panelsByDisplayID[displayID] else { return }
        let pos = position(for: displayID)
        let next = computeAvailableCardMaxHeight(
            for: screen,
            dockSide: pos.side,
            anchorPercent: pos.anchorPercent
        )
        // Avoid spamming SwiftUI re-renders with identical values; @Published
        // publishes on every assignment regardless of equality.
        if abs(entry.placement.availableCardMaxHeight - next) > 0.5 {
            PickyPerf.event("placement_publish_available_height")
            entry.placement.availableCardMaxHeight = next
        }
        if entry.placement.dockSide != pos.side {
            PickyPerf.event("placement_publish_dock_side")
            entry.placement.dockSide = pos.side
        }
        let nextDockRailLength = computeAvailableDockRailLength(
            for: screen,
            dockSide: pos.side,
            anchorPercent: pos.anchorPercent
        )
        if abs(entry.placement.availableDockRailLength - nextDockRailLength) > 0.5 {
            entry.placement.availableDockRailLength = nextDockRailLength
        }
        let nextCardSize = cardSize(for: displayID)
        if entry.placement.cardSize != nextCardSize {
            PickyPerf.event("placement_publish_card_size")
            entry.placement.cardSize = nextCardSize
        }
        let nextPanelWidth = panelWidth(for: displayID, dockSide: pos.side)
        if abs(entry.placement.panelWidth - nextPanelWidth) > 0.5 {
            PickyPerf.event("placement_publish_panel_width")
            entry.placement.panelWidth = nextPanelWidth
        }
    }

    /// Largest primary-axis length the dock rail may occupy without extending
    /// beyond the display's visible frame. The rail itself reserves persistent
    /// chrome and scrolls sessions/groups when its content exceeds this budget.
    private func computeAvailableDockRailLength(
        for screen: NSScreen,
        dockSide: PickyHUDDockSide,
        anchorPercent: Double
    ) -> CGFloat {
        let visibleFrame = screen.visibleFrame
        guard visibleFrame.width > 0, visibleFrame.height > 0 else {
            return PickyHUDPlacement.defaultAvailableCardMaxHeight
        }
        switch dockSide.orientation {
        case .vertical:
            let dockAnchoredCap = PickyHUDDockLayout.dockTopAnchoredPointAlignedMaxPanelHeight(
                visibleFrame: visibleFrame,
                topPaddingFromContentTop: PickyHUDExpansion.dockBodyTopOffsetFromContentTop,
                anchorPercent: anchorPercent
            )
            let panelCap = min((visibleFrame.height - 160).rounded(.down), dockAnchoredCap)
            return max(0, panelCap - PickyHUDExpansion.dockShadowVerticalPadding)
        case .horizontal:
            let horizontalChrome = (PickyHUDDockLayout.screenMargin * 2)
                + (PickyHUDExpansion.dockShadowHorizontalPadding * 2)
            return PickyHUDDockLayout.horizontalDockRailLengthBudget(
                screenAvailableLength: max(0, visibleFrame.width - horizontalChrome)
            )
        }
    }

    private func initialAvailableDockRailLength(
        displayID: CGDirectDisplayID,
        dockSide: PickyHUDDockSide,
        anchorPercent: Double
    ) -> CGFloat {
        guard let screen = screen(for: displayID) else {
            return PickyHUDPlacement.defaultAvailableCardMaxHeight
        }
        return computeAvailableDockRailLength(
            for: screen,
            dockSide: dockSide,
            anchorPercent: anchorPercent
        )
    }

    /// Largest height the conversation card may take on the given screen, derived
    /// from the live anchor percent and the visible frame. Card content beyond this
    /// scrolls inside `PickyConversationListView` rather than overflowing the panel.
    private func computeAvailableCardMaxHeight(
        for screen: NSScreen,
        dockSide: PickyHUDDockSide,
        anchorPercent: Double
    ) -> CGFloat {
        let visibleFrame = screen.visibleFrame
        guard visibleFrame.height > 0 else {
            return PickyHUDPlacement.defaultAvailableCardMaxHeight
        }
        let topPadding = PickyHUDExpansion.dockBodyTopOffsetFromContentTop
        let visibleHeightCap = (visibleFrame.height - 160).rounded(.down)
        let panelCap: CGFloat
        switch dockSide.orientation {
        case .horizontal:
            // Horizontal mode stacks the dock and card vertically inside the
            // panel. The card's max height has to leave room for the dock
            // rail's cross-axis thickness and the gap between the two so the
            // measured panel height never exceeds `visibleHeightCap` (which
            // `targetFrame` uses as the panel cap in horizontal mode).
            panelCap = max(
                0,
                visibleHeightCap - dockRailCrossSize(for: dockSide, displayID: screen.pickyDisplayID) - PickyHUDDockLayout.panelGap
            )
        case .vertical:
            let dockAnchoredCap = PickyHUDDockLayout.dockTopAnchoredPointAlignedMaxPanelHeight(
                visibleFrame: visibleFrame,
                topPaddingFromContentTop: topPadding,
                anchorPercent: anchorPercent
            )
            panelCap = min(dockAnchoredCap, visibleHeightCap)
        }
        // Subtract the outer vertical padding (top + bottom). The card sits at HStack
        // top alongside the dock-stack VStack, so the card's max usable height is the
        // panel content height minus the outer vertical padding only — the handle
        // area only takes vertical space inside the dock-stack column.
        //
        // Then leave an extra `cardBreathingRoom` pixels of slack so the conversation
        // card never sits right at the cap. Without that buffer, sub-pixel layout
        // measurement drift while the agent streams (composer auto-grow, status pill
        // text length changes, thinking preview rewrites) can cross the cap by
        // fractions of a point and trigger a re-clip mid-frame, which the user sees
        // as a faint twitch on the visible HUD.
        return max(0, panelCap - PickyHUDExpansion.dockShadowVerticalPadding - PickyHUDExpansion.cardBreathingRoom)
    }

    // MARK: - Resizing / placement

    private func handleVisibleChromeFramesChange(displayID: CGDirectDisplayID, report: PickyHUDVisibleChromeReport) {
        guard var entry = panelsByDisplayID[displayID],
              report.generation == entry.placement.dockInputGeneration else { return }
        entry.panel.updateDockInput(isMinimized: entry.placement.isMinimized, visibleChromeFrames: report.frames, anchorChromeFrames: report.anchorFrames)
        entry.visibleChromeFrames = report.frames
        panelsByDisplayID[displayID] = entry
    }

    /// True when `screenPoint` sits over visibly rendered HUD chrome (dock
    /// rail, conversation card, or an archive-undo toast) on any display.
    /// Used by ink capture: only these points may pass a gesture through.
    func containsInkPassThroughPoint(_ screenPoint: CGPoint) -> Bool {
        for entry in panelsByDisplayID.values where entry.panel.isVisible {
            if PickyHUDInkPassThroughPolicy.contains(
                screenPoint,
                swiftUIFrames: entry.visibleChromeFrames,
                panelFrame: entry.panel.frame
            ) {
                return true
            }
        }
        // Toast panels are tightly sized around their visible chrome, so the
        // window frame is already an accurate content bound.
        return archiveUndoToastsByDisplayID.values.contains {
            $0.panel.isVisible && $0.panel.frame.contains(screenPoint)
        } || noticePanels.contains(screenPoint)
    }

    private func resizePanel(
        displayID: CGDirectDisplayID,
        toContentSize contentSize: CGSize,
        deferShrink: Bool,
        completion: ((_ frameUpdateMilliseconds: Int) -> Void)? = nil
    ) {
        PickyPerf.event("panel_resize_requested")
        guard var entry = panelsByDisplayID[displayID] else { return }
        guard let screen = screen(for: displayID) else { return }
        let nextPanelWidth = panelWidth(for: displayID)
        if abs(entry.placement.panelWidth - nextPanelWidth) > 0.5 {
            entry.placement.panelWidth = nextPanelWidth
        }
        let resolvedTargetFrame = PickyPerf.interval("panel_resize_target_frame") {
            self.targetFrame(for: screen, displayID: displayID, contentSize: contentSize)
        }
        guard let targetFrame = resolvedTargetFrame else { return }

        let shouldDeferShrink = PickyHUDExpansion.shouldDeferPanelShrink(
            currentHeight: entry.panel.frame.height,
            targetHeight: targetFrame.height,
            deferShrink: deferShrink
        )

        if shouldDeferShrink {
            entry.pendingShrinkTask?.cancel()
            entry.pendingShrinkTask = Task { @MainActor [weak self] in
                try? await Task.sleep(nanoseconds: UInt64(PickyHUDExpansion.panelShrinkDelay * 1_000_000_000))
                guard !Task.isCancelled, let self else { return }
                if var current = self.panelsByDisplayID[displayID] {
                    current.pendingShrinkTask = nil
                    self.panelsByDisplayID[displayID] = current
                }
                self.resizePanel(
                    displayID: displayID,
                    toContentSize: contentSize,
                    deferShrink: false,
                    completion: completion
                )
            }
            entry.lastContentSize = contentSize
            panelsByDisplayID[displayID] = entry
            return
        }

        entry.pendingShrinkTask?.cancel()
        entry.pendingShrinkTask = nil
        entry.lastContentSize = contentSize
        panelsByDisplayID[displayID] = entry

        if entry.panel.frame.integral != targetFrame.integral {
            if let completion {
                let frameUpdateStartedAt = ProcessInfo.processInfo.systemUptime
                PickyPerf.interval("panel_resize_set_frame") {
                    entry.panel.setFrame(targetFrame, display: true)
                }
                let frameUpdateMilliseconds = max(
                    0,
                    Int(((ProcessInfo.processInfo.systemUptime - frameUpdateStartedAt) * 1_000).rounded())
                )
                completion(frameUpdateMilliseconds)
            } else {
                PickyPerf.interval("panel_resize_set_frame") {
                    entry.panel.setFrame(targetFrame, display: true)
                }
            }
        } else {
            completion?(0)
        }
    }

    private func targetFrame(for screen: NSScreen, displayID: CGDirectDisplayID, contentSize: CGSize) -> NSRect? {
        let pos = position(for: displayID)
        let visibleFrame = screen.visibleFrame
        guard visibleFrame.width > 0, visibleFrame.height > 0 else { return nil }
        // Use the dock CAPSULE's top offset so the anchor percent lines up with the
        // visible dock capsule, not just the transparent NSPanel's top edge.
        let topPadding = PickyHUDExpansion.dockBodyTopOffsetFromContentTop
        // Cap and align the panel height to the whole-point frame AppKit will keep.
        // Without this, fractional anchor math can land in `origin.y` for short HUDs
        // but in `height` for capped HUDs; NSPanel then floors one and ceils the other,
        // making the dock jump by 1pt while hovering between sessions.
        let dockMetrics = PickyHUDDockMetrics(preset: dockSizePreset(for: displayID))
        let dockRailCrossSize = dockRailCrossSize(for: pos.side, displayID: displayID)
        let keepVisible = pos.side.orientation == .vertical ? dockRailCrossSize : dockMetrics.railWidth
        let panelWidth = panelWidth(for: displayID, dockSide: pos.side)
        let visibleHeightCap = (visibleFrame.height - 160).rounded(.down)
        let cap: CGFloat
        if pos.side.orientation == .horizontal {
            cap = max(minimumHeight, visibleHeightCap)
        } else {
            let dockAnchoredCap = PickyHUDDockLayout.dockTopAnchoredPointAlignedMaxPanelHeight(
                visibleFrame: visibleFrame,
                topPaddingFromContentTop: topPadding,
                anchorPercent: pos.anchorPercent
            )
            cap = max(minimumHeight, min(visibleHeightCap, dockAnchoredCap).rounded(.down))
        }
        let clampedHeight = min(max(contentSize.height, minimumHeight), cap)
        let targetHeight = clampedHeight.rounded(.up)

        let safeXOffset: CGFloat
        let safeYOffset: CGFloat
        let originX: CGFloat
        let originY: CGFloat
        if pos.side.orientation == .horizontal {
            let horizontalDockLength = horizontalDockRailLength(
                for: screen,
                displayID: displayID,
                dockSide: pos.side
            )
            safeXOffset = PickyHUDDockLayout.clampedHorizontalXOffset(
                pos.xOffset,
                visibleFrame: visibleFrame,
                panelWidth: panelWidth,
                dockRailLength: horizontalDockLength,
                keepVisible: keepVisible
            )
            safeYOffset = PickyHUDDockLayout.clampedHorizontalYOffset(
                pos.yOffset,
                visibleFrame: visibleFrame,
                panelHeight: targetHeight,
                dockSide: pos.side,
                dockRailHeight: dockMetrics.horizontalCompactCellSide(fontScale: fontScaleStore.cgValue)
            )
            originX = PickyHUDDockLayout.horizontalPanelX(
                visibleFrame: visibleFrame,
                panelWidth: panelWidth,
                xOffset: safeXOffset,
                dockRailLength: horizontalDockLength,
                keepVisible: keepVisible
            )
            originY = PickyHUDDockLayout.horizontalPanelY(
                visibleFrame: visibleFrame,
                targetHeight: targetHeight,
                dockSide: pos.side,
                yOffset: safeYOffset
            )
        } else {
            safeXOffset = PickyHUDDockLayout.clampedXOffset(
                pos.xOffset,
                visibleFrame: visibleFrame,
                panelWidth: panelWidth,
                dockSide: pos.side,
                dockRailWidth: dockRailCrossSize
            )
            safeYOffset = 0
            originX = PickyHUDDockLayout.panelX(
                visibleFrame: visibleFrame,
                panelWidth: panelWidth,
                dockSide: pos.side,
                xOffset: safeXOffset
            )
            originY = PickyHUDDockLayout.dockTopAnchoredPointAlignedPanelY(
                visibleFrame: visibleFrame,
                targetHeight: targetHeight,
                topPaddingFromContentTop: topPadding,
                anchorPercent: pos.anchorPercent
            )
        }
        if safeXOffset != pos.xOffset || safeYOffset != pos.yOffset {
            var normalizedPosition = pos
            normalizedPosition.xOffset = safeXOffset
            normalizedPosition.yOffset = safeYOffset
            setPosition(normalizedPosition, for: displayID)
        }

        return NSRect(
            x: originX,
            y: originY,
            width: panelWidth,
            height: targetHeight
        )
    }

    // MARK: - Archive undo toast

    private func consumeAuthoritativeRemovalEvent(_ event: PickyHUDDockRemovalEvent?) {
        guard let event, event.revision > lastHandledAuthoritativeRemovalRevision else { return }
        for displayID in Array(archiveUndoToastsByDisplayID.keys) {
            guard var entry = archiveUndoToastsByDisplayID[displayID],
                  let toast = entry.toast,
                  PickyHUDArchiveUndoToastRemovalPolicy.shouldInvalidate(
                    toastSessionID: toast.sessionID,
                    removedSessionIDs: event.sessionIDs
                  )
            else { continue }
            // Clear the identity synchronously before hiding. A queued button
            // action then fails its toast-ID guard and cannot unarchive a
            // session the router has authoritatively removed.
            entry.dismissTask?.cancel()
            entry.dismissTask = nil
            entry.toast = nil
            archiveUndoToastsByDisplayID[displayID] = entry
            entry.panel.orderOut(nil)
            archiveUndoToastsByDisplayID.removeValue(forKey: displayID)
        }
        lastHandledAuthoritativeRemovalRevision = event.revision
    }

    func showArchiveUndoToast(displayID: CGDirectDisplayID, sessionID: String, title: String, kind: PickyHUDArchiveUndoToast.Kind = .archive) {
        guard visibilityStore.isVisible(for: displayID), screen(for: displayID) != nil else { return }
        let toast = PickyHUDArchiveUndoToast(sessionID: sessionID, title: title, kind: kind)
        // Both toasts share the bottom-right slot; the newer one replaces the older.
        noticePanels.hideError(on: displayID)
        var entry = archiveUndoToastsByDisplayID[displayID] ?? makeArchiveUndoToastEntry()
        entry.dismissTask?.cancel()
        entry.toast = toast
        entry.panel.contentView = makeArchiveUndoToastHostingView(displayID: displayID, toast: toast)
        entry.panel.alphaValue = 0
        archiveUndoToastsByDisplayID[displayID] = entry
        positionArchiveUndoToast(displayID: displayID)
        entry.panel.orderFrontRegardless()
        NSAnimationContext.runAnimationGroup { context in
            context.duration = PickyHUDExpansion.duration
            entry.panel.animator().alphaValue = 1
        }
        entry.dismissTask = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: PickyHUDArchiveUndoToastPolicy.durationNanoseconds)
            guard !Task.isCancelled else { return }
            guard let self, self.archiveUndoToastsByDisplayID[displayID]?.toast?.id == toast.id else { return }
            self.hideArchiveUndoToast(displayID: displayID, expectedToastID: toast.id)
        }
        archiveUndoToastsByDisplayID[displayID] = entry
    }

    private func makeArchiveUndoToastEntry() -> ArchiveUndoToastEntry {
        ArchiveUndoToastEntry(panel: PickyHUDArchiveUndoToastPanelFactory.makePanel(), dismissTask: nil, toast: nil)
    }

    private func makeArchiveUndoToastHostingView(displayID: CGDirectDisplayID, toast: PickyHUDArchiveUndoToast) -> NSView {
        let root = PickyAppFontScaleRoot(store: fontScaleStore) {
            PickyHUDArchiveUndoToastPanelRoot(
                toast: toast,
                onUndo: { [weak self] in
                    self?.undoArchiveFromToast(displayID: displayID, toast: toast)
                }
            )
            .environmentObject(self.appearanceStore)
            .modifier(PickyPreferredColorSchemeModifier(store: self.appearanceStore))
        }
        let hostingView = NSHostingView(rootView: LocalizedHostingRoot { root })
        hostingView.frame = NSRect(origin: .zero, size: PickyHUDArchiveUndoToastPolicy.panelSize)
        hostingView.autoresizingMask = [.width, .height]
        return hostingView
    }

    private func positionArchiveUndoToast(displayID: CGDirectDisplayID) {
        guard let screen = screen(for: displayID), let entry = archiveUndoToastsByDisplayID[displayID] else { return }
        let frame = PickyHUDArchiveUndoToastLayout.panelFrame(visibleFrame: screen.visibleFrame)
        if entry.panel.frame.integral != frame.integral {
            entry.panel.setFrame(frame, display: true)
        }
    }

    private func undoArchiveFromToast(displayID: CGDirectDisplayID, toast: PickyHUDArchiveUndoToast) {
        guard archiveUndoToastsByDisplayID[displayID]?.toast?.id == toast.id else { return }
        if case .githubUnlink(let repo, let number) = toast.kind { githubPullRequestStore?.relink(sessionID: toast.sessionID, repo: repo, number: number, reportsInToast: true) } else if case .archive = toast.kind { viewModel.unarchive(sessionID: toast.sessionID) }
        hideArchiveUndoToast(displayID: displayID, expectedToastID: toast.id)
    }

    private func hideArchiveUndoToast(displayID: CGDirectDisplayID, expectedToastID: UUID? = nil) {
        guard var entry = archiveUndoToastsByDisplayID[displayID] else { return }
        if let expectedToastID, entry.toast?.id != expectedToastID { return }
        entry.dismissTask?.cancel()
        entry.dismissTask = nil
        entry.toast = nil
        archiveUndoToastsByDisplayID[displayID] = entry
        NSAnimationContext.runAnimationGroup { context in
            context.duration = PickyHUDExpansion.duration
            entry.panel.animator().alphaValue = 0
        } completionHandler: { [weak self, weak panel = entry.panel] in
            Task { @MainActor in
                guard let current = self?.archiveUndoToastsByDisplayID[displayID], current.toast == nil else { return }
                panel?.orderOut(nil)
                self?.archiveUndoToastsByDisplayID.removeValue(forKey: displayID)
            }
        }
    }

    // MARK: - Dock handle drag / reset

    private func handleDockHandleDoubleClick(displayID: CGDirectDisplayID) {
        dragStartPositionsByDisplayID = nil
        var pos = position(for: displayID)
        pos.side = pos.side.orientationToggled(anchorPercent: pos.anchorPercent)
        pos.xOffset = 0
        pos.yOffset = 0
        setPosition(pos, for: displayID)
        // Only update the placement for this display so other monitors stay put.
        if let entry = panelsByDisplayID[displayID] {
            entry.placement.dockSide = pos.side
        }
        repositionAllPanels()

        let positionsByDisplayID = currentPositionsByDisplayID
        settingsPersistence.enqueue { $0.hudDockPositions = positionsByDisplayID }
    }

    private func handleDockDragChanged(displayID: CGDirectDisplayID, delta: CGPoint) {
        guard let screen = screen(for: displayID) else { return }
        let visibleFrame = screen.visibleFrame
        guard visibleFrame.width > 0, visibleFrame.height > 0 else { return }

        var pos = position(for: displayID)

        if dragStartPositionsByDisplayID == nil {
            dragStartPositionsByDisplayID = currentPositionsByDisplayID
        }
        let startPositions = dragStartPositionsByDisplayID ?? currentPositionsByDisplayID
        let startPos = PickyHUDDockPosition.resolved(
            in: startPositions,
            displayKey: String(displayID)
        )

        let dockMetrics = PickyHUDDockMetrics(preset: dockSizePreset(for: displayID))
        let dockRailCrossSize = dockRailCrossSize(for: startPos.side, displayID: displayID)
        let keepVisible = startPos.side.orientation == .vertical ? dockRailCrossSize : dockMetrics.railWidth
        let startPanelWidth = panelWidth(for: displayID, dockSide: startPos.side)
        if startPos.side.orientation == .horizontal {
            let horizontalDockLength = horizontalDockRailLength(
                for: screen,
                displayID: displayID,
                dockSide: startPos.side
            )
            // -- X axis: along-axis position from screen center --
            pos.xOffset = PickyHUDDockLayout.clampedHorizontalXOffset(
                startPos.xOffset + delta.x,
                visibleFrame: visibleFrame,
                panelWidth: startPanelWidth,
                dockRailLength: horizontalDockLength,
                keepVisible: keepVisible
            )
            // -- Y axis: cross-axis nudge from anchored edge + top/bottom snap --
            let nextYOffsetRaw = startPos.yOffset + delta.y
            // Panel height is unknown during the drag, but for snap purposes we
            // only care about the dock CENTER's screen Y. Approximate using the
            // rail thickness — that's what `horizontalPanelY` derives from too.
            let railThickness = dockMetrics.horizontalCompactCellSide(fontScale: fontScaleStore.cgValue)
            let startDockCenterY: CGFloat = startPos.side == .top
                ? visibleFrame.maxY - PickyHUDDockLayout.dockEdgeMargin - (railThickness / 2)
                : visibleFrame.minY + PickyHUDDockLayout.dockEdgeMargin + (railThickness / 2)
            let draggedDockCenterY = startDockCenterY + delta.y
            pos.side = PickyHUDDockLayout.horizontalDockSide(
                forDockRailCenterY: draggedDockCenterY,
                visibleFrame: visibleFrame,
                currentSide: pos.side
            )
            // Reset cross-axis offset when the snap flips edges so the dock
            // lands cleanly on the new edge instead of carrying over a stale
            // overshoot from the dragged-from edge.
            if pos.side != startPos.side {
                pos.yOffset = 0
            } else {
                let panelHeight = panelsByDisplayID[displayID]?.panel.frame.height ?? railThickness
                pos.yOffset = PickyHUDDockLayout.clampedHorizontalYOffset(
                    nextYOffsetRaw,
                    visibleFrame: visibleFrame,
                    panelHeight: panelHeight,
                    dockSide: pos.side,
                    dockRailHeight: railThickness
                )
            }
        } else {
            // -- Y axis: anchor percent --
            let dPct = -(Double(delta.y) / Double(visibleFrame.height)) * 100.0
            let maxAnchorPercent = PickyHUDDockLayout.maxDockTopAnchorPercent(
                visibleHeight: visibleFrame.height,
                keepVisible: keepVisible
            )
            pos.anchorPercent = min(
                PickySettings.clampedDockTopAnchorPercent(startPos.anchorPercent + dPct),
                maxAnchorPercent
            )

            // -- X axis: horizontal offset and side --
            let draggedDockCenterX = PickyHUDDockLayout.dockRailCenterX(
                visibleFrame: visibleFrame,
                panelWidth: startPanelWidth,
                dockSide: startPos.side,
                xOffset: startPos.xOffset,
                dockRailWidth: dockMetrics.iconColumnWidth
            ) + delta.x
            pos.side = PickyHUDDockLayout.dockSide(
                forDockRailCenterX: draggedDockCenterX,
                visibleFrame: visibleFrame,
                currentSide: pos.side
            )
            pos.xOffset = PickyHUDDockLayout.xOffset(
                forDockRailCenterX: draggedDockCenterX,
                visibleFrame: visibleFrame,
                panelWidth: panelWidth(for: displayID, dockSide: pos.side),
                dockSide: pos.side,
                dockRailWidth: dockMetrics.iconColumnWidth,
                keepVisible: dockMetrics.iconColumnWidth
            )
        }

        setPosition(pos, for: displayID)
        repositionAllPanels()
    }

    private func handleDockDragEnded() {
        dragStartPositionsByDisplayID = nil
        let positionsByDisplayID = currentPositionsByDisplayID
        settingsPersistence.enqueue { $0.hudDockPositions = positionsByDisplayID }
    }

    private func handleCardMeasuredSize(displayID: CGDirectDisplayID, size: CGSize) {
        PickyPerf.event("overlay_card_measured_size")
        guard size.width > 0, size.height > 0, var entry = panelsByDisplayID[displayID] else { return }
        if let last = entry.lastCardMeasuredSize,
           abs(last.width - size.width) <= 0.5,
           abs(last.height - size.height) <= 0.5 {
            return
        }
        entry.lastCardMeasuredSize = size
        panelsByDisplayID[displayID] = entry
    }

    private func handleCardResizeChanged(displayID: CGDirectDisplayID, delta: CGPoint) {
        pendingCardResize = (displayID, delta)
        switch PickyHUDCardResizeApplyThrottle.decide(lastAppliedAt: lastCardResizeAppliedAt, now: Date()) {
        case .applyNow:
            flushPendingCardResize()
        case .scheduleAfter(let delay):
            guard pendingCardResizeTask == nil else { return }
            pendingCardResizeTask = Task { @MainActor [weak self] in
                try? await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000))
                guard !Task.isCancelled, let self else { return }
                self.pendingCardResizeTask = nil
                self.flushPendingCardResize()
            }
        }
    }

    private func flushPendingCardResize() {
        guard let pending = pendingCardResize else { return }
        pendingCardResize = nil
        lastCardResizeAppliedAt = Date()
        applyCardResize(displayID: pending.displayID, delta: pending.delta)
    }

    private func applyCardResize(displayID: CGDirectDisplayID, delta: CGPoint) {
        guard let screen = screen(for: displayID), let entry = panelsByDisplayID[displayID] else { return }
        let displayKey = String(displayID)
        if resizeStartCardSizesByDisplayID == nil {
            resizeStartCardSizesByDisplayID = PickyHUDDockLayout.resizeStartCardSizes(
                storedSizes: currentCardSizesByDisplayID,
                displayKey: displayKey,
                measuredSize: entry.lastCardMeasuredSize,
                maxHeight: entry.placement.availableCardMaxHeight
            )
        }
        let startSizes = resizeStartCardSizesByDisplayID ?? currentCardSizesByDisplayID
        guard let startSize = startSizes[displayKey] else { return }
        let pos = position(for: displayID)
        let next = PickyHUDDockLayout.resizedCardSize(
            from: startSize,
            delta: delta,
            dockSide: pos.side,
            maxWidth: computeAvailableCardMaxWidth(for: screen, dockSide: pos.side),
            maxHeight: computeAvailableCardMaxHeight(for: screen, dockSide: pos.side, anchorPercent: pos.anchorPercent)
        )
        // Snapped sizes repeat while the pointer moves inside one grid step;
        // re-applying an identical size would re-run the whole card layout for
        // nothing.
        guard currentCardSizesByDisplayID[String(displayID)] != next else { return }
        currentCardSizesByDisplayID[String(displayID)] = next
        entry.placement.cardSize = next
        entry.placement.panelWidth = panelWidth(for: displayID, dockSide: pos.side)
        repositionAllPanels()
    }

    private func handleCardResizeEnded() {
        pendingCardResizeTask?.cancel()
        pendingCardResizeTask = nil
        // The drag's last pointer position may still be waiting behind the rate
        // limit; the released size must be the one that gets applied and saved.
        flushPendingCardResize()
        lastCardResizeAppliedAt = nil
        resizeStartCardSizesByDisplayID = nil
        let cardSizesByDisplayID = currentCardSizesByDisplayID
        settingsPersistence.enqueue { $0.hudCardSizes = cardSizesByDisplayID }
    }

    private func handleCardResizeReset(displayID: CGDirectDisplayID) {
        pendingCardResizeTask?.cancel()
        pendingCardResizeTask = nil
        pendingCardResize = nil
        lastCardResizeAppliedAt = nil
        resizeStartCardSizesByDisplayID = nil
        currentCardSizesByDisplayID.removeValue(forKey: String(displayID))
        if let entry = panelsByDisplayID[displayID] {
            entry.placement.cardSize = nil
            entry.placement.panelWidth = panelWidth(for: displayID)
        }
        repositionAllPanels()
        let cardSizesByDisplayID = currentCardSizesByDisplayID
        settingsPersistence.enqueue { $0.hudCardSizes = cardSizesByDisplayID }
    }

    private func computeAvailableCardMaxWidth(for screen: NSScreen, dockSide: PickyHUDDockSide) -> CGFloat {
        let visibleFrame = screen.visibleFrame
        guard visibleFrame.width > 0 else { return PickyHUDCardSize.widthRange.upperBound }
        let sideReserve: CGFloat
        switch dockSide.orientation {
        case .vertical:
            sideReserve = dockRailCrossSize(for: dockSide, displayID: screen.pickyDisplayID)
                + PickyHUDDockLayout.panelGap
                + (PickyHUDExpansion.dockShadowHorizontalPadding * 2)
                + (PickyHUDDockLayout.screenMargin * 2)
        case .horizontal:
            sideReserve = (PickyHUDExpansion.dockShadowHorizontalPadding * 2) + (PickyHUDDockLayout.screenMargin * 2)
        }
        return max(PickyHUDCardSize.widthRange.lowerBound, visibleFrame.width - sideReserve)
    }

    private func repositionAllPanels() {
        for screen in NSScreen.screens {
            guard let displayID = screen.pickyDisplayID else { continue }
            guard panelsByDisplayID[displayID] != nil else { continue }
            positionPanel(on: screen, displayID: displayID)
        }
        for displayID in archiveUndoToastsByDisplayID.keys {
            positionArchiveUndoToast(displayID: displayID)
        }
    }

    func screen(for displayID: CGDirectDisplayID) -> NSScreen? {
        NSScreen.screens.first { $0.pickyDisplayID == displayID }
    }

    // MARK: - Screen reconfiguration

    private func startScreenParametersObserver() {
        screenParametersObserver = NotificationCenter.default.addObserver(
            forName: NSApplication.didChangeScreenParametersNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.syncPanelsForCurrentScreens()
            }
        }
    }

    private func stopScreenParametersObserver() {
        if let screenParametersObserver {
            NotificationCenter.default.removeObserver(screenParametersObserver)
        }
        screenParametersObserver = nil
    }

    private func startSettingsObserver() {
        settingsObserver = NotificationCenter.default.addObserver(
            forName: .pickySettingsDidSave,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                await self?.reloadDockSettings()
            }
        }
    }

    func reloadDockSettings() async {
        // A settings notification can arrive while a newer dock edit is still
        // queued. Read only after those writes settle so disk cannot roll back
        // the live presentation. New admissions during a flush join the next pass.
        while settingsPersistence.hasPendingWork {
            await settingsPersistence.flush()
        }
        let settings = settingsStore.load()
        currentCardSizesByDisplayID = settings.hudCardSizes
        applyDockDisplaySettings(settings)
    }

    private func stopSettingsObserver() {
        if let settingsObserver {
            NotificationCenter.default.removeObserver(settingsObserver)
        }
        settingsObserver = nil
    }

    func dockSizePreset(for displayID: CGDirectDisplayID?) -> PickyHUDDockSizePreset {
        guard let displayID else { return defaultDockSizePreset }
        return currentDockSizesByDisplayID[String(displayID)] ?? defaultDockSizePreset
    }

    /// Keep the same three resize steps, but commit only the source display.
    func changeDockSizePreset(_ preset: PickyHUDDockSizePreset, displayID: CGDirectDisplayID) {
        guard preset != dockSizePreset(for: displayID) else { return }
        currentDockSizesByDisplayID[String(displayID)] = preset
        refreshDockPresentation(displayID: displayID)
        settingsPersistence.enqueue { $0.hudDockSizePresetsByDisplayID[String(displayID)] = preset }
    }

    func setDockGroupCollapsed(id: String, collapsed: Bool, displayID: CGDirectDisplayID) {
        guard let group = viewModel.dockState.snapshot.dockLayout.group(withID: id),
              (currentGroupCollapseByDisplayID[String(displayID)]?[id] ?? group.isCollapsed) != collapsed
        else { return }
        currentGroupCollapseByDisplayID[String(displayID), default: [:]][id] = collapsed
        refreshDockPresentation(displayID: displayID)
        settingsPersistence.enqueue {
            $0.hudDockGroupCollapseByDisplayID[String(displayID), default: [:]][id] = collapsed
        }
    }

    func isDockExpansionPinned(for displayID: CGDirectDisplayID) -> Bool {
        currentDockExpansionPinnedByDisplayID[String(displayID)] == true
    }

    /// Pins one display's dock open (or releases it); other displays keep their own state.
    func setDockExpansionPinned(_ pinned: Bool, displayID: CGDirectDisplayID) {
        guard pinned != isDockExpansionPinned(for: displayID) else { return }
        let key = String(displayID)
        currentDockExpansionPinnedByDisplayID[key] = pinned ? true : nil
        refreshDockPresentation(displayID: displayID)
        settingsPersistence.enqueue { $0.hudDockExpansionPinnedByDisplayID[key] = pinned ? true : nil }
    }

    private func applyDockDisplaySettings(_ settings: PickySettings) {
        defaultDockSizePreset = settings.hudDockSizePreset
        currentDockSizesByDisplayID = settings.hudDockSizePresetsByDisplayID
        currentGroupCollapseByDisplayID = settings.hudDockGroupCollapseByDisplayID
        currentDockExpansionPinnedByDisplayID = settings.hudDockExpansionPinnedByDisplayID
        for displayID in panelsByDisplayID.keys {
            refreshDockPresentation(displayID: displayID)
        }
    }

    private func refreshDockPresentation(displayID: CGDirectDisplayID) {
        guard let entry = panelsByDisplayID[displayID] else { return }
        let preset = dockSizePreset(for: displayID)
        let collapsed = currentGroupCollapseByDisplayID[String(displayID)] ?? [:]
        let cardSize = cardSize(for: displayID)
        let pinned = isDockExpansionPinned(for: displayID)
        if entry.placement.isDockExpansionPinned != pinned { entry.placement.isDockExpansionPinned = pinned }
        guard entry.placement.dockSizePreset != preset
                || entry.placement.dockGroupCollapseOverrides != collapsed
                || entry.placement.cardSize != cardSize else { return }
        if entry.placement.dockSizePreset != preset { entry.placement.dockSizePreset = preset }
        if entry.placement.dockGroupCollapseOverrides != collapsed {
            entry.placement.dockGroupCollapseOverrides = collapsed
        }
        if entry.placement.cardSize != cardSize { entry.placement.cardSize = cardSize }
        let width = panelWidth(for: displayID)
        if entry.placement.panelWidth != width { entry.placement.panelWidth = width }
        if let screen = screen(for: displayID) {
            positionPanel(on: screen, displayID: displayID)
        }
    }
}

extension NSScreen {
    /// `CGDirectDisplayID` is stable across screen reconfigurations, while
    /// `NSScreen` instance identity is not. Returns `nil` for headless or
    /// unrecognized screens so callers can skip them.
    var pickyDisplayID: CGDirectDisplayID? {
        deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? CGDirectDisplayID
    }
}

