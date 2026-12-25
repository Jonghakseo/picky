//
//  PickyHUDNoticePanelsController.swift
//  Picky
//
//  Owns the HUD's notice panels that are not tied to a single session card:
//  the transient session-action error toast, the persistent daemon health
//  panel, the card of a ringing or missed alarm, and the cards of waiting Vault uses. The overlay manager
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

    /// The one display a single notice card goes to, the same for every card: the display it is on (`current`) while that
    /// display still carries notices, so a card on screen does not follow the pointer; otherwise the display where the user
    /// is (`preferredDisplayID`: the pointer's, or where the failed action happened) when it carries notices; otherwise the
    /// first display that does.
    static func cardDisplay(
        current: CGDirectDisplayID? = nil,
        preferredDisplayID: CGDirectDisplayID?,
        noticeDisplays: [CGDirectDisplayID]
    ) -> CGDirectDisplayID? {
        if let current, noticeDisplays.contains(current) { return current }
        return preferredDisplayID.flatMap { noticeDisplays.contains($0) ? $0 : nil } ?? noticeDisplays.first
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

    /// What the alarm needs from the HUD, set by `attachAlarms`.
    struct AlarmHooks {
        let store: PickyAlarmStore
        /// True while the display shows its dock: visible and not minimized.
        let isDockShown: (CGDirectDisplayID) -> Bool
    }

    static let errorToastDurationNanoseconds = PickyHUDArchiveUndoToastPolicy.durationNanoseconds
    /// A toast with a button stays twice as long: the user reads it away from where they were looking (the cursor bubble), then
    /// moves the pointer to the corner. The composer's Dictation row keeps its button up for the same reason.
    static let actionErrorToastDurationNanoseconds = PickyHUDArchiveUndoToastPolicy.durationNanoseconds * 2
    static let errorToastContentWidth: CGFloat = 308
    static let errorToastInset: CGFloat = 16

    private struct ErrorToastEntry {
        let panel: PickyHUDPanel
        var dismissTask: Task<Void, Never>?
        var id: UUID
    }

    private let environment: Environment
    private var errorToastsByDisplayID: [CGDirectDisplayID: ErrorToastEntry] = [:]
    private var healthPanelsByDisplayID: [CGDirectDisplayID: PickyHUDPanel] = [:]
    private var healthPresentation: PickyDaemonHealthPresentation?
    /// The presentation the user closed. A different presentation (new cause,
    /// restarting after failure) shows again; the Hub card keeps showing it.
    private var dismissedHealthPresentation: PickyDaemonHealthPresentation?
    private var alarmPanelsByDisplayID: [CGDirectDisplayID: PickyHUDPanel] = [:]
    /// Ringing and missed alarms, oldest first. The dock and the panel show the first.
    private var activeAlarms: [PickyAlarm] = []
    private var alarmHooks: AlarmHooks?
    private var alarmsCancellable: AnyCancellable?
    /// What every display's dock shows, injected into each HUD root.
    let dockAlarmState = PickyHUDDockAlarmState()
    /// The meeting row and New menu entry every dock shows; `PickyMeetingHUDController` writes it.
    let dockMeetingState = PickyHUDDockMeetingState()
    /// Whether the meeting card panel (owned by the meeting integration) is under a screen point, for ink capture.
    var meetingCardContains: (CGPoint) -> Bool = { _ in false }
    /// The card for Chrome's allow dialog, on one display at a time.
    private var chromeAutoAllowPanel: (displayID: CGDirectDisplayID, panel: PickyHUDPanel)?
    private var chromeAutoAllowDialogFrame: CGRect?
    /// The cards of Vault uses that wait out their seconds, stacked in one panel on one display.
    private var vaultNoticePanel: (displayID: CGDirectDisplayID, panel: PickyHUDPanel)?
    private var vaultNotices: [PickyVaultNotice] = []
    private var vaultNoticeResolutions: [String: PickyVaultNoticeResolution] = [:]
    /// What the panel on screen was built from, so an unchanged update only repositions it.
    private var vaultNoticesShown: [PickyVaultNotice] = []
    private var vaultNoticeResolutionsShown: [String: PickyVaultNoticeResolution] = [:]
    private var vaultNoticeAction: ((String, PickyVaultNoticeAction) -> Void)?
    private var dictationRecoveryCancellable: AnyCancellable?
    /// The toast about paused shortcuts, if it was the last one shown in the error slot.
    private var shortcutPauseToastID: UUID?

    init(environment: Environment) {
        self.environment = environment
    }

    // MARK: - Session action error toast

    /// Shows on the display under the pointer when it carries notices, otherwise
    /// on the first display that does (see `PickyHUDNoticeDisplayPolicy`). A newer
    /// toast replaces an older one; toasts never stack.
    func showError(_ failure: PickySessionActionFailure, preferredDisplayID: CGDirectDisplayID?) {
        showErrorToast(
            id: failure.id,
            title: L10n.t(failure.action.titleKey),
            detail: failure.reason,
            action: nil,
            preferredDisplayID: preferredDisplayID
        )
    }

    /// Shows each fixable dictation failure on the display under the pointer.
    func attachDictationRecovery(_ notices: AnyPublisher<BuddyDictationRecoveryNotice, Never>) {
        dictationRecoveryCancellable = notices
            .receive(on: DispatchQueue.main)
            .sink { [weak self] notice in
                guard let self else { return }
                self.showDictationRecovery(notice, preferredDisplayID: self.environment.pointerDisplayID())
            }
    }

    /// A dictation failure the user can fix, with the button that opens the fix.
    /// It takes the same slot as the session-action error toast.
    func showDictationRecovery(_ notice: BuddyDictationRecoveryNotice, preferredDisplayID: CGDirectDisplayID?) {
        showErrorToast(
            id: notice.id,
            title: L10n.t(notice.recovery.titleKey),
            detail: L10n.t(notice.recovery.detailKey),
            action: PickyHUDToastView.Action(title: "hud.dictation.openSettings") { [weak self] in
                notice.recovery.perform()
                self?.hideAllErrors(expectedID: notice.id)
            },
            preferredDisplayID: preferredDisplayID
        )
    }

    // MARK: - Paused shortcuts

    /// A shortcut was pressed during a pause the user made and may have forgotten. Takes the error toast's slot.
    func showShortcutPauseReminder(onResume: @escaping () -> Void) {
        let id = UUID()
        shortcutPauseToastID = id
        showErrorToast(
            id: id,
            title: L10n.t("shortcutPause.reminder.title"),
            detail: L10n.t("shortcutPause.reminder.detail"),
            action: PickyHUDToastView.Action(title: "shortcutPause.reminder.resume") { [weak self] in
                onResume()
                self?.hideAllErrors(expectedID: id)
            },
            preferredDisplayID: environment.pointerDisplayID(),
            tone: .neutral,
            systemImage: "pause.fill"
        )
    }

    /// The first time the app in front pauses the shortcuts by itself, so the user knows why they stopped.
    func showAutomaticShortcutPause(appName: String) {
        let id = UUID()
        shortcutPauseToastID = id
        showErrorToast(
            id: id,
            title: L10n.t("shortcutPause.status.automatic", appName),
            detail: L10n.t("shortcutPause.explanation.detail"),
            action: nil,
            preferredDisplayID: environment.pointerDisplayID(),
            tone: .info,
            systemImage: "pause.fill"
        )
    }

    /// The pause a toast was about is over.
    func hideShortcutPauseToast() {
        guard let id = shortcutPauseToastID else { return }
        shortcutPauseToastID = nil
        hideAllErrors(expectedID: id)
    }

    private func hideAllErrors(expectedID: UUID) {
        for displayID in errorToastsByDisplayID.keys { hideError(on: displayID, expectedID: expectedID) }
    }

    private func showErrorToast(
        id: UUID,
        title: String,
        detail: String,
        action: PickyHUDToastView.Action?,
        preferredDisplayID: CGDirectDisplayID?,
        tone: PickyHUDNoticeTone = .error,
        systemImage: String = "exclamationmark.circle.fill"
    ) {
        // No `current`: a newer toast is a new card and goes where its action happened.
        guard let displayID = PickyHUDNoticeDisplayPolicy.cardDisplay(
            preferredDisplayID: preferredDisplayID, noticeDisplays: noticeDisplayIDs()
        ), let screen = environment.screen(displayID) else { return }
        for other in errorToastsByDisplayID.keys where other != displayID { hideError(on: other) }

        let panel = errorToastsByDisplayID[displayID]?.panel ?? PickyHUDArchiveUndoToastPanelFactory.makePanel()
        errorToastsByDisplayID[displayID]?.dismissTask?.cancel()
        let content = PickyHUDToastView(
            tone: tone,
            systemImage: systemImage,
            title: Text(verbatim: title),
            detail: Text(verbatim: detail),
            // The action pill narrows the text column, so a toast with one gets more lines.
            detailLineLimit: action == nil ? 2 : 6,
            action: action,
            onDismiss: { [weak self] in self?.hideError(on: displayID, expectedID: id) }
        )
        .help(detail)
        // A toast with a button keeps it reachable as its own element.
        .accessibilityElement(children: action == nil ? .combine : .contain)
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
        let duration = action == nil ? Self.errorToastDurationNanoseconds : Self.actionErrorToastDurationNanoseconds
        let task = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: duration)
            guard !Task.isCancelled else { return }
            self?.hideError(on: displayID, expectedID: id)
        }
        errorToastsByDisplayID[displayID] = ErrorToastEntry(panel: panel, dismissTask: task, id: id)
    }

    /// Hides the error toast on `displayID`. Used when the archive undo toast takes the same slot.
    func hideError(on displayID: CGDirectDisplayID, expectedID: UUID? = nil) {
        guard let entry = errorToastsByDisplayID[displayID] else { return }
        if let expectedID, entry.id != expectedID { return }
        entry.dismissTask?.cancel()
        errorToastsByDisplayID.removeValue(forKey: displayID)
        NSAnimationContext.runAnimationGroup { context in
            context.duration = PickyHUDExpansion.duration
            entry.panel.animator().alphaValue = 0
        } completionHandler: { [weak self, weak panel = entry.panel] in
            Task { @MainActor [weak self, weak panel] in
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
        guard let healthPresentation else { return nil }
        if let dismissedHealthPresentation, healthPresentation.isSameNotice(as: dismissedHealthPresentation) { return nil }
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
            Self.install(hostingView, sized: size, in: panel)
            healthPanelsByDisplayID[displayID] = panel
        }
        sync()
    }

    // MARK: - Alarm

    /// Shows the store's oldest ringing or missed alarm inside every visible
    /// dock, or in this panel while no dock is on screen, until the user acts.
    func attachAlarms(_ hooks: AlarmHooks) {
        alarmHooks = hooks
        alarmsCancellable = hooks.store.$alarms
            .receive(on: DispatchQueue.main)
            .sink { [weak self] alarms in self?.setAlarms(alarms.filter { $0.state == .ringing || $0.state == .missed }) }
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
        dockAlarmState.presentation = alarms.first.map { alarm in
            PickyHUDDockAlarmPresentation(alarm: alarm, othersCount: alarms.count - 1) { [weak self] in
                self?.performAlarmAction(alarmID: alarm.id, action: $0)
            }
        }
        rebuildAlarmPanels()
        // The cards stacked below the alarm follow its height.
        positionChromeAutoAllowPanel()
        positionVaultNoticePanel()
    }

    /// The panel stands in for the dock: it shows only while no display shows one.
    private func alarmPanelDisplayIDs() -> [CGDirectDisplayID] {
        guard !activeAlarms.isEmpty else { return [] }
        let displays = environment.hudDisplayIDs()
        if let hooks = alarmHooks, displays.contains(where: hooks.isDockShown) { return [] }
        return noticeDisplayIDs()
    }

    private func rebuildAlarmPanels() {
        for panel in alarmPanelsByDisplayID.values {
            panel.orderOut(nil)
            panel.contentView = nil
        }
        alarmPanelsByDisplayID.removeAll()
        guard let presentation = dockAlarmState.presentation else { return }
        for displayID in alarmPanelDisplayIDs() {
            let panel = PickyHUDArchiveUndoToastPanelFactory.makePanel()
            let content = PickyHUDAlarmPanelRoot(
                alarm: presentation.alarm,
                othersCount: presentation.othersCount,
                onAction: presentation.onAction
            )
            let hostingView = environment.makeHostingView(AnyView(content))
            let size = CGSize(width: PickyHUDAlarmPanelPolicy.panelWidth, height: ceil(hostingView.fittingSize.height))
            Self.install(hostingView, sized: size, in: panel)
            alarmPanelsByDisplayID[displayID] = panel
        }
        positionAlarmPanels()
    }

    private func positionAlarmPanels() {
        if Set(alarmPanelsByDisplayID.keys) != Set(alarmPanelDisplayIDs()) {
            rebuildAlarmPanels()
            return
        }
        for (displayID, panel) in alarmPanelsByDisplayID {
            guard let screen = environment.screen(displayID) else { continue }
            // Below the daemon notice in the same corner instead of covering it.
            let healthHeight = healthPanelsByDisplayID[displayID].flatMap { $0.isVisible ? $0.frame.height : nil } ?? 0
            let frame = PickyHUDAlarmPanelLayout.panelFrame(
                visibleFrame: screen.visibleFrame,
                panelSize: panel.contentView?.frame.size ?? panel.frame.size,
                cornerTopOffset: healthHeight
            )
            if panel.frame.integral != frame.integral { panel.setFrame(frame, display: true) }
            Self.claimOnlyVisibleChrome(of: panel, inset: PickyHUDAlarmPanelPolicy.inset)
            panel.orderFrontRegardless()
        }
    }

    // MARK: - Chrome auto-allow card

    /// Shows the card on the display of Chrome's dialog (else the notice card display, `cardDisplay`), below the daemon notice and the
    /// alarm card in that corner. Each countdown tick replaces the content; nil takes the card away.
    func setChromeAutoAllow(_ presentation: PickyChromeAutoAllowPresentation?, onAction: @escaping (PickyChromeAutoAllowAction) -> Void) {
        guard let presentation else {
            chromeAutoAllowPanel?.panel.orderOut(nil)
            chromeAutoAllowPanel?.panel.contentView = nil
            chromeAutoAllowPanel = nil
            chromeAutoAllowDialogFrame = nil
            return
        }
        chromeAutoAllowDialogFrame = presentation.dialogFrame
        guard let displayID = chromeAutoAllowDisplayID() else { return }
        if let current = chromeAutoAllowPanel, current.displayID != displayID {
            current.panel.orderOut(nil)
            chromeAutoAllowPanel = nil
        }
        let panel = chromeAutoAllowPanel?.panel ?? PickyHUDArchiveUndoToastPanelFactory.makePanel()
        let hostingView = environment.makeHostingView(AnyView(PickyHUDChromeAutoAllowPanelRoot(presentation: presentation, onAction: onAction)))
        let size = CGSize(width: PickyHUDChromeAutoAllowPanelPolicy.panelWidth, height: ceil(hostingView.fittingSize.height))
        Self.install(hostingView, sized: size, in: panel)
        chromeAutoAllowPanel = (displayID, panel)
        positionChromeAutoAllowPanel()
        positionVaultNoticePanel()
    }

    /// The display showing Chrome's dialog when a HUD display does; the dialog's frame is in global top-left coordinates.
    /// Otherwise the card display every notice card uses: where the card already is, else the pointer's display.
    private func chromeAutoAllowDisplayID() -> CGDirectDisplayID? {
        if let frame = chromeAutoAllowDialogFrame, let primaryHeight = NSScreen.screens.first?.frame.height {
            let point = CGPoint(x: frame.midX, y: primaryHeight - frame.midY)
            if let match = environment.hudDisplayIDs().first(where: { environment.screen($0)?.frame.contains(point) == true }) {
                return match
            }
        }
        return cardDisplay(current: chromeAutoAllowPanel?.displayID)
    }

    private func positionChromeAutoAllowPanel() {
        guard let (displayID, panel) = chromeAutoAllowPanel, let screen = environment.screen(displayID) else { return }
        let above = [healthPanelsByDisplayID[displayID], alarmPanelsByDisplayID[displayID]]
            .compactMap { $0 }
            .filter(\.isVisible)
            .reduce(CGFloat(0)) { $0 + $1.frame.height - PickyHUDAlarmPanelPolicy.inset }
        let frame = PickyHUDAlarmPanelLayout.panelFrame(
            visibleFrame: screen.visibleFrame,
            panelSize: panel.contentView?.frame.size ?? panel.frame.size,
            cornerTopOffset: max(0, above)
        )
        if panel.frame.integral != frame.integral { panel.setFrame(frame, display: true) }
        Self.claimOnlyVisibleChrome(of: panel, inset: PickyHUDChromeAutoAllowPanelPolicy.inset)
        panel.orderFrontRegardless()
    }

    // MARK: - Vault notice cards

    /// Shows a card for each Vault use that waits out its seconds, below the daemon notice, the alarm card, and the Chrome card in
    /// that corner. Every waiting use has a card, so the user can stop any of them; an empty list takes the panel away.
    /// The panel opens on the display under the pointer (`cardDisplay`) and stays there while that display carries notices.
    func setVaultNotices(
        _ notices: [PickyVaultNotice],
        resolutions: [String: PickyVaultNoticeResolution] = [:],
        onAction: @escaping (String, PickyVaultNoticeAction) -> Void
    ) {
        // Kept before anything can return: with no display to show them on, the next layout change (`sync`) shows the cards.
        vaultNotices = notices
        vaultNoticeResolutions = resolutions
        vaultNoticeAction = onAction
        guard !notices.isEmpty else {
            vaultNoticePanel?.panel.orderOut(nil)
            vaultNoticePanel?.panel.contentView = nil
            vaultNoticePanel = nil
            return
        }
        guard let displayID = cardDisplay(current: vaultNoticePanel?.displayID) else { return }
        if let current = vaultNoticePanel, current.displayID != displayID {
            current.panel.orderOut(nil)
            current.panel.contentView = nil
            vaultNoticePanel = nil
        }
        if vaultNoticePanel != nil, notices == vaultNoticesShown, resolutions == vaultNoticeResolutionsShown {
            positionVaultNoticePanel()
            return
        }
        vaultNoticesShown = notices
        vaultNoticeResolutionsShown = resolutions
        let panel = vaultNoticePanel?.panel ?? PickyHUDArchiveUndoToastPanelFactory.makePanel()
        let hostingView = environment.makeHostingView(AnyView(PickyHUDVaultNoticePanelRoot(notices: notices, resolutions: resolutions, onAction: onAction)))
        let size = CGSize(width: PickyHUDVaultNoticePanelPolicy.panelWidth, height: ceil(hostingView.fittingSize.height))
        Self.install(hostingView, sized: size, in: panel)
        vaultNoticePanel = (displayID, panel)
        positionVaultNoticePanel()
    }

    private func positionVaultNoticePanel() {
        guard let (displayID, panel) = vaultNoticePanel, let screen = environment.screen(displayID) else { return }
        let above = [healthPanelsByDisplayID[displayID], alarmPanelsByDisplayID[displayID], chromeAutoAllowPanel.flatMap { $0.displayID == displayID ? $0.panel : nil }]
            .compactMap { $0 }
            .filter(\.isVisible)
            .reduce(CGFloat(0)) { $0 + $1.frame.height - PickyHUDAlarmPanelPolicy.inset }
        let frame = PickyHUDAlarmPanelLayout.panelFrame(
            visibleFrame: screen.visibleFrame,
            panelSize: panel.contentView?.frame.size ?? panel.frame.size,
            cornerTopOffset: max(0, above)
        )
        if panel.frame.integral != frame.integral { panel.setFrame(frame, display: true) }
        Self.claimOnlyVisibleChrome(of: panel, inset: PickyHUDVaultNoticePanelPolicy.inset)
        panel.orderFrontRegardless()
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
        positionChromeAutoAllowPanel()
        if !vaultNotices.isEmpty, let onAction = vaultNoticeAction {
            // Shows cards that had no display when they arrived, and moves the panel only when its display stopped carrying
            // notices; otherwise this repositions it in place.
            setVaultNotices(vaultNotices, resolutions: vaultNoticeResolutions, onAction: onAction)
        }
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
        chromeAutoAllowPanel?.panel.orderOut(nil)
        chromeAutoAllowPanel?.panel.contentView = nil
        chromeAutoAllowPanel = nil
        vaultNoticePanel?.panel.orderOut(nil)
        vaultNoticePanel?.panel.contentView = nil
        vaultNoticePanel = nil
        vaultNotices = []
        vaultNoticesShown = []
        vaultNoticeResolutions = [:]
        vaultNoticeResolutionsShown = [:]
        vaultNoticeAction = nil
    }

    /// Notice panels are sized to their visible chrome, so the window frame is the content bound.
    func contains(_ screenPoint: CGPoint) -> Bool {
        errorToastsByDisplayID.values.contains { $0.panel.isVisible && $0.panel.frame.contains(screenPoint) }
            || healthPanelsByDisplayID.values.contains { $0.isVisible && $0.frame.contains(screenPoint) }
            || alarmPanelsByDisplayID.values.contains { $0.isVisible && $0.frame.contains(screenPoint) }
            || (chromeAutoAllowPanel.map { $0.panel.isVisible && $0.panel.frame.contains(screenPoint) } ?? false)
            || (vaultNoticePanel.map { $0.panel.isVisible && $0.panel.frame.contains(screenPoint) } ?? false)
            || meetingCardContains(screenPoint)
    }

    /// The display of the Vault card panel, nil while it has none.
    var vaultNoticeDisplayID: CGDirectDisplayID? { vaultNoticePanel?.displayID }

    private func cardDisplay(current: CGDirectDisplayID?) -> CGDirectDisplayID? {
        PickyHUDNoticeDisplayPolicy.cardDisplay(
            current: current, preferredDisplayID: environment.pointerDisplayID(), noticeDisplays: noticeDisplayIDs()
        )
    }

    private func noticeDisplayIDs() -> [CGDirectDisplayID] {
        PickyHUDNoticeDisplayPolicy.noticeDisplays(
            hudDisplayIDs: environment.hudDisplayIDs(),
            isDockVisible: environment.isDockVisible,
            pointerDisplayID: environment.pointerDisplayID()
        )
    }

    /// Puts a measured card into a panel and gives the panel that size. Assigning `contentView` resets the view to the window's
    /// current size (the factory's 78 points), and AppKit grows the window to the card only after its next layout pass; the
    /// panel is placed in between, so without this it was placed, and its chrome claimed, at the wrong height.
    static func install(_ hostingView: NSView, sized size: CGSize, in panel: PickyHUDPanel) {
        hostingView.frame = NSRect(origin: .zero, size: size)
        hostingView.autoresizingMask = [.width, .height]
        panel.contentView = hostingView
        panel.setContentSize(size)
    }

    /// Notice panels pad their chrome with transparent space for the shadow. Only
    /// the chrome takes clicks; the padding passes them through to the app below.
    /// The chrome is the panel's frame less the inset *at the time of each pointer
    /// decision*: the window grows after it is shown, and a rectangle measured at
    /// claim time left the buttons of a taller card outside it.
    static func claimOnlyVisibleChrome(of panel: PickyHUDPanel, inset: CGFloat) {
        panel.ownsEntireFrameForPointer = false
        panel.visibleChromeFrames = []
        panel.visibleChromeInset = inset
    }
}
