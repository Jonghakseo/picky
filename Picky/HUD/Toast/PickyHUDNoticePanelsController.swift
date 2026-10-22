//
//  PickyHUDNoticePanelsController.swift
//  Picky
//
//  Owns the HUD's notice panels that are not tied to a single session card:
//  the transient session-action error toast, the persistent daemon health
//  panel, and the card of a ringing or missed alarm. The overlay manager
//  forwards visibility, screen, and teardown events; this type decides which
//  display shows what.
//

import AppKit
import Combine
import SwiftUI

/// Which displays carry notices. A failed daemon or action must reach the user
/// even when every dock is hidden, so notices fall back to one display instead
/// of disappearing with the dock.
enum PickyHUDNoticeDisplayPolicy {
    /// Displays with a visible dock. With none, the display under the pointer,
    /// else the first HUD display, so the notice never has nowhere to go.
    static func noticeDisplays(
        hudDisplayIDs: [CGDirectDisplayID],
        isDockVisible: (CGDirectDisplayID) -> Bool,
        pointerDisplayID: CGDirectDisplayID?
    ) -> [CGDirectDisplayID] {
        let visible = hudDisplayIDs.filter(isDockVisible)
        if !visible.isEmpty { return visible }
        if let pointerDisplayID, hudDisplayIDs.contains(pointerDisplayID) { return [pointerDisplayID] }
        return hudDisplayIDs.first.map { [$0] } ?? []
    }

    /// The preferred display when it carries notices, otherwise the first one that does.
    static func errorToastDisplay(
        preferredDisplayID: CGDirectDisplayID?,
        noticeDisplays: [CGDirectDisplayID]
    ) -> CGDirectDisplayID? {
        preferredDisplayID.flatMap { noticeDisplays.contains($0) ? $0 : nil } ?? noticeDisplays.first
    }
}

@MainActor
final class PickyHUDNoticePanelsController {
    struct Environment {
        /// Wraps notice content with the HUD's appearance, font scale, and localization.
        let makeHostingView: (AnyView) -> NSView
        let isDockVisible: (CGDirectDisplayID) -> Bool
        let screen: (CGDirectDisplayID) -> NSScreen?
        /// Displays that currently have a HUD panel, in a stable order.
        let hudDisplayIDs: () -> [CGDirectDisplayID]
        /// Display under the pointer (main display when none contains it).
        let pointerDisplayID: () -> CGDirectDisplayID?
        let onHealthAction: (PickyDaemonHealthAction) -> Void
        let onShowHealthDetails: () -> Void
    }

    /// What the alarm card needs from the HUD, set by `attachAlarms`.
    struct AlarmHooks {
        let store: PickyAlarmStore
        /// The display's HUD panel frame while it shows the dock, nil while hidden or minimized.
        let hudPanelFrame: (CGDirectDisplayID) -> CGRect?
        let dockSide: (CGDirectDisplayID) -> PickyHUDDockSide
    }

    static let errorToastDurationNanoseconds = PickyHUDArchiveUndoToastPolicy.durationNanoseconds
    static let errorToastContentWidth: CGFloat = 308
    static let errorToastInset: CGFloat = 16

    private struct ErrorToastEntry {
        let panel: PickyHUDPanel
        var dismissTask: Task<Void, Never>?
        var failure: PickySessionActionFailure
    }

    private let environment: Environment
    private var errorToastsByDisplayID: [CGDirectDisplayID: ErrorToastEntry] = [:]
    private var healthPanelsByDisplayID: [CGDirectDisplayID: PickyHUDPanel] = [:]
    private var healthPresentation: PickyDaemonHealthPresentation?
    /// The presentation the user closed. A different presentation (new cause,
    /// restarting after failure) shows again; the Hub card keeps showing it.
    private var dismissedHealthPresentation: PickyDaemonHealthPresentation?
    private var alarmPanelsByDisplayID: [CGDirectDisplayID: PickyHUDPanel] = [:]
    /// Ringing and missed alarms, oldest first. The card shows the first.
    private var activeAlarms: [PickyAlarm] = []
    /// Dock rail frames in each HUD root's SwiftUI space, as the HUD reports them.
    private var dockRailFramesByDisplayID: [CGDirectDisplayID: CGRect] = [:]
    private var alarmHooks: AlarmHooks?
    private var alarmsCancellable: AnyCancellable?
    private var hudFrameObservers: [NSObjectProtocol] = []

    init(environment: Environment) {
        self.environment = environment
    }

    // MARK: - Session action error toast

    /// Shows on the display under the pointer when it carries notices, otherwise
    /// on the first display that does (see `PickyHUDNoticeDisplayPolicy`). A newer
    /// toast replaces an older one; toasts never stack.
    func showError(_ failure: PickySessionActionFailure, preferredDisplayID: CGDirectDisplayID?) {
        guard let displayID = PickyHUDNoticeDisplayPolicy.errorToastDisplay(
            preferredDisplayID: preferredDisplayID, noticeDisplays: noticeDisplayIDs()
        ), let screen = environment.screen(displayID) else { return }
        for other in errorToastsByDisplayID.keys where other != displayID { hideError(on: other) }

        let panel = errorToastsByDisplayID[displayID]?.panel ?? PickyHUDArchiveUndoToastPanelFactory.makePanel()
        errorToastsByDisplayID[displayID]?.dismissTask?.cancel()
        let content = PickyHUDToastView(
            tone: .error,
            systemImage: "exclamationmark.circle.fill",
            title: Text(L10n.t(failure.action.titleKey)),
            detail: Text(verbatim: failure.reason),
            detailLineLimit: 2,
            onDismiss: { [weak self] in self?.hideError(on: displayID, expectedID: failure.id) }
        )
        .help(failure.reason)
        .accessibilityElement(children: .combine)
        .frame(width: Self.errorToastContentWidth)
        .padding(Self.errorToastInset)
        let hostingView = environment.makeHostingView(AnyView(content))
        let size = CGSize(width: Self.errorToastContentWidth + Self.errorToastInset * 2, height: ceil(hostingView.fittingSize.height))
        hostingView.frame = NSRect(origin: .zero, size: size)
        hostingView.autoresizingMask = [.width, .height]
        panel.contentView = hostingView
        panel.setFrame(PickyHUDArchiveUndoToastLayout.panelFrame(visibleFrame: screen.visibleFrame, panelSize: size), display: true)
        Self.claimOnlyVisibleChrome(of: panel, inset: Self.errorToastInset)
        panel.alphaValue = 0
        panel.orderFrontRegardless()
        NSAnimationContext.runAnimationGroup { context in
            context.duration = PickyHUDExpansion.duration
            panel.animator().alphaValue = 1
        }
        let task = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: Self.errorToastDurationNanoseconds)
            guard !Task.isCancelled else { return }
            self?.hideError(on: displayID, expectedID: failure.id)
        }
        errorToastsByDisplayID[displayID] = ErrorToastEntry(panel: panel, dismissTask: task, failure: failure)
    }

    /// Hides the error toast on `displayID`. Used when the archive undo toast takes the same slot.
    func hideError(on displayID: CGDirectDisplayID, expectedID: UUID? = nil) {
        guard let entry = errorToastsByDisplayID[displayID] else { return }
        if let expectedID, entry.failure.id != expectedID { return }
        entry.dismissTask?.cancel()
        errorToastsByDisplayID.removeValue(forKey: displayID)
        NSAnimationContext.runAnimationGroup { context in
            context.duration = PickyHUDExpansion.duration
            entry.panel.animator().alphaValue = 0
        } completionHandler: { [weak self, weak panel = entry.panel] in
            Task { @MainActor in
                // A replacement toast on the same display reuses nothing from this panel.
                guard let panel, self?.errorToastsByDisplayID[displayID]?.panel !== panel else { return }
                panel.orderOut(nil)
                panel.contentView = nil
            }
        }
    }

    // MARK: - Daemon health panel

    func setHealth(_ presentation: PickyDaemonHealthPresentation?) {
        healthPresentation = presentation
        if presentation == nil { dismissedHealthPresentation = nil }
        rebuildHealthPanels()
    }

    private func dismissHealth() {
        dismissedHealthPresentation = healthPresentation
        rebuildHealthPanels()
    }

    private var visibleHealthPresentation: PickyDaemonHealthPresentation? {
        guard let healthPresentation, healthPresentation != dismissedHealthPresentation else { return nil }
        return healthPresentation
    }

    private func rebuildHealthPanels() {
        for panel in healthPanelsByDisplayID.values {
            panel.orderOut(nil)
            panel.contentView = nil
        }
        healthPanelsByDisplayID.removeAll()
        guard let presentation = visibleHealthPresentation else { return }
        for displayID in environment.hudDisplayIDs() {
            let panel = PickyHUDArchiveUndoToastPanelFactory.makePanel()
            let content = PickyHUDDaemonHealthPanelRoot(
                presentation: presentation,
                onAction: { [weak self] in self?.environment.onHealthAction($0) },
                onShowDetails: { [weak self] in self?.environment.onShowHealthDetails() },
                onDismiss: { [weak self] in self?.dismissHealth() }
            )
            let hostingView = environment.makeHostingView(AnyView(content))
            let size = CGSize(width: PickyHUDDaemonHealthPanelPolicy.panelWidth, height: ceil(hostingView.fittingSize.height))
            hostingView.frame = NSRect(origin: .zero, size: size)
            hostingView.autoresizingMask = [.width, .height]
            panel.contentView = hostingView
            healthPanelsByDisplayID[displayID] = panel
        }
        sync()
    }

    // MARK: - Alarm panel

    /// Shows the store's ringing or missed alarm next to the dock until the user acts on it.
    func attachAlarms(_ hooks: AlarmHooks) {
        alarmHooks = hooks
        // The store refuses a second click while one is in flight, so the card never rebuilds for it.
        alarmsCancellable = hooks.store.$alarms
            .receive(on: DispatchQueue.main)
            .sink { [weak self] alarms in self?.setAlarms(alarms.filter { $0.state == .ringing || $0.state == .missed }) }
        // The card follows the dock when its panel moves (a dock drag) or resizes.
        guard hudFrameObservers.isEmpty else { return }
        for name in [NSWindow.didMoveNotification, NSWindow.didResizeNotification] {
            hudFrameObservers.append(NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] notification in
                MainActor.assumeIsolated {
                    guard let self, !self.activeAlarms.isEmpty,
                          let window = notification.object as? NSWindow,
                          !self.alarmPanelsByDisplayID.values.contains(where: { $0 === window })
                    else { return }
                    self.positionAlarmPanels()
                }
            })
        }
    }

    func setDockRailFrame(_ frame: CGRect, displayID: CGDirectDisplayID) {
        let next = frame.isEmpty ? nil : frame
        guard dockRailFramesByDisplayID[displayID] != next else { return }
        dockRailFramesByDisplayID[displayID] = next
        if !activeAlarms.isEmpty { positionAlarmPanels() }
    }

    private func dockRailScreenFrame(displayID: CGDirectDisplayID) -> CGRect? {
        guard environment.isDockVisible(displayID),
              let railFrame = dockRailFramesByDisplayID[displayID],
              let panelFrame = alarmHooks?.hudPanelFrame(displayID)
        else { return nil }
        return PickyHUDInkPassThroughPolicy.screenRects(swiftUIFrames: [railFrame], panelFrame: panelFrame).first
    }

    private func performAlarmAction(alarmID: String, action: PickyHUDAlarmPanelAction) {
        guard let store = alarmHooks?.store else { return }
        Task { @MainActor in
            switch action {
            case .snooze: await store.snooze(id: alarmID)
            case .dismiss: await store.dismiss(id: alarmID)
            }
        }
    }

    func setAlarms(_ alarms: [PickyAlarm]) {
        guard alarms != activeAlarms else { return }
        activeAlarms = alarms
        rebuildAlarmPanels()
    }

    private func rebuildAlarmPanels() {
        for panel in alarmPanelsByDisplayID.values {
            panel.orderOut(nil)
            panel.contentView = nil
        }
        alarmPanelsByDisplayID.removeAll()
        guard let alarm = activeAlarms.first else { return }
        for displayID in noticeDisplayIDs() {
            let panel = PickyHUDArchiveUndoToastPanelFactory.makePanel()
            let content = PickyHUDAlarmPanelRoot(
                alarm: alarm,
                othersCount: activeAlarms.count - 1,
                onAction: { [weak self] in self?.performAlarmAction(alarmID: alarm.id, action: $0) }
            )
            let hostingView = environment.makeHostingView(AnyView(content))
            let size = CGSize(width: PickyHUDAlarmPanelPolicy.panelWidth, height: ceil(hostingView.fittingSize.height))
            hostingView.frame = NSRect(origin: .zero, size: size)
            hostingView.autoresizingMask = [.width, .height]
            panel.contentView = hostingView
            alarmPanelsByDisplayID[displayID] = panel
        }
        positionAlarmPanels()
    }

    private func positionAlarmPanels() {
        if !activeAlarms.isEmpty, Set(alarmPanelsByDisplayID.keys) != Set(noticeDisplayIDs()) {
            rebuildAlarmPanels()
            return
        }
        for (displayID, panel) in alarmPanelsByDisplayID {
            guard let screen = environment.screen(displayID) else { continue }
            let railFrame = dockRailScreenFrame(displayID: displayID)
            // In the corner it goes below the daemon notice instead of covering it.
            let healthHeight = healthPanelsByDisplayID[displayID].flatMap { $0.isVisible ? $0.frame.height : nil } ?? 0
            let frame = PickyHUDAlarmPanelLayout.panelFrame(
                railFrame: railFrame,
                dockSide: alarmHooks?.dockSide(displayID) ?? .right,
                visibleFrame: screen.visibleFrame,
                panelSize: panel.contentView?.frame.size ?? panel.frame.size,
                cornerTopOffset: healthHeight
            )
            if panel.frame.integral != frame.integral { panel.setFrame(frame, display: true) }
            Self.claimOnlyVisibleChrome(of: panel, inset: PickyHUDAlarmPanelPolicy.inset)
            panel.orderFrontRegardless()
        }
    }

    // MARK: - Overlay manager hooks

    /// Repositions panels and follows dock visibility. Drops panels for displays that went away.
    func sync() {
        let live = Set(environment.hudDisplayIDs())
        let notice = Set(noticeDisplayIDs())
        let anyDockVisible = live.contains(where: environment.isDockVisible)
        for displayID in errorToastsByDisplayID.keys where !live.contains(displayID) {
            errorToastsByDisplayID.removeValue(forKey: displayID).map {
                $0.dismissTask?.cancel()
                $0.panel.orderOut(nil)
            }
        }
        for (displayID, entry) in errorToastsByDisplayID {
            guard let screen = environment.screen(displayID) else { continue }
            entry.panel.setFrame(PickyHUDArchiveUndoToastLayout.panelFrame(visibleFrame: screen.visibleFrame, panelSize: entry.panel.frame.size), display: true)
            Self.claimOnlyVisibleChrome(of: entry.panel, inset: Self.errorToastInset)
            // A toast already on screen stays put while no dock is visible anywhere.
            if anyDockVisible || notice.contains(displayID) { entry.panel.orderFrontRegardless() } else { entry.panel.orderOut(nil) }
        }
        if Set(healthPanelsByDisplayID.keys) != live, visibleHealthPresentation != nil {
            rebuildHealthPanels()
            return
        }
        for (displayID, panel) in healthPanelsByDisplayID {
            guard let screen = environment.screen(displayID) else { continue }
            let frame = PickyHUDDaemonHealthPanelLayout.panelFrame(
                visibleFrame: screen.visibleFrame,
                panelSize: panel.contentView?.frame.size ?? panel.frame.size
            )
            if panel.frame.integral != frame.integral { panel.setFrame(frame, display: true) }
            Self.claimOnlyVisibleChrome(of: panel, inset: PickyHUDDaemonHealthPanelPolicy.inset)
            if notice.contains(displayID) { panel.orderFrontRegardless() } else { panel.orderOut(nil) }
        }
        positionAlarmPanels()
    }

    func tearDown() {
        for entry in errorToastsByDisplayID.values {
            entry.dismissTask?.cancel()
            entry.panel.orderOut(nil)
            entry.panel.contentView = nil
        }
        errorToastsByDisplayID.removeAll()
        for panel in healthPanelsByDisplayID.values {
            panel.orderOut(nil)
            panel.contentView = nil
        }
        healthPanelsByDisplayID.removeAll()
        for panel in alarmPanelsByDisplayID.values {
            panel.orderOut(nil)
            panel.contentView = nil
        }
        alarmPanelsByDisplayID.removeAll()
    }

    /// Notice panels are sized to their visible chrome, so the window frame is the content bound.
    func contains(_ screenPoint: CGPoint) -> Bool {
        errorToastsByDisplayID.values.contains { $0.panel.isVisible && $0.panel.frame.contains(screenPoint) }
            || healthPanelsByDisplayID.values.contains { $0.isVisible && $0.frame.contains(screenPoint) }
            || alarmPanelsByDisplayID.values.contains { $0.isVisible && $0.frame.contains(screenPoint) }
    }

    private func noticeDisplayIDs() -> [CGDirectDisplayID] {
        PickyHUDNoticeDisplayPolicy.noticeDisplays(
            hudDisplayIDs: environment.hudDisplayIDs(),
            isDockVisible: environment.isDockVisible,
            pointerDisplayID: environment.pointerDisplayID()
        )
    }

    /// Notice panels pad their chrome with transparent space for the shadow. Only
    /// the chrome takes clicks; the padding passes them through to the app below.
    static func claimOnlyVisibleChrome(of panel: PickyHUDPanel, inset: CGFloat) {
        panel.ownsEntireFrameForPointer = false
        let size = panel.frame.size
        panel.visibleChromeFrames = [CGRect(
            x: inset, y: inset,
            width: max(0, size.width - inset * 2), height: max(0, size.height - inset * 2)
        )]
    }

    // MARK: - Test inspection

    var visibleErrorToastDisplayIDs: Set<CGDirectDisplayID> { Set(errorToastsByDisplayID.keys) }
    var healthPanelDisplayIDs: Set<CGDirectDisplayID> { Set(healthPanelsByDisplayID.keys) }
}
