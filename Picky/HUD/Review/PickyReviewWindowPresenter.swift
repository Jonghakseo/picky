//
//  PickyReviewWindowPresenter.swift
//  Picky
//
//  Opens one review window per Pickle. Closing the window drops loaded diffs
//  and file text but keeps the review itself (comments, viewed files, the
//  overall note) until the app quits, so reopening resumes the review. Unsent
//  comments and the overall note are also saved, so they survive a restart.
//

import AppKit
import SwiftUI

@MainActor
protocol PickyReviewPresenting: AnyObject {
    func openReview(context: PickyReviewSessionContext, request: PickyReviewOpenRequest)
}

@MainActor
final class PickyReviewWindowPresenter: PickyReviewPresenting {
    static let shared = PickyReviewWindowPresenter()

    private struct Record {
        let window: PickyReportPanel
        let delegate: PickyReviewWindowDelegate
        let frameAutosaver: PickyDetachedPanelFrameAutosaver
    }

    private var appearanceStore = PickyAppearanceStore()
    private var fontScaleStore = PickyAppFontScaleStore()
    private var settingsStore = PickySettingsStore()
    /// The Host's repository answers. Without them (tests, previews) a window reads through git processes of the app.
    private var repositoryQueries: (any PickyRepositoryQuerying)?
    private var stores: [String: PickyReviewStore] = [:]
    private var windows: [String: Record] = [:]

    private init() {
        NotificationCenter.default.addObserver(
            forName: LocaleManager.didChangeNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated { self?.retitleWindows() }
        }
    }

    /// Window titles are AppKit state, so a runtime language switch sets them again.
    private func retitleWindows() {
        for (sessionID, record) in windows {
            guard let store = stores[sessionID] else { continue }
            record.window.title = L10n.t("hud.review.window.title", store.title)
        }
    }

    /// Wires the live appearance and font scale. Called once at startup.
    func configure(
        appearanceStore: PickyAppearanceStore,
        fontScaleStore: PickyAppFontScaleStore,
        settingsStore: PickySettingsStore,
        repositoryQueries: (any PickyRepositoryQuerying)? = nil
    ) {
        self.appearanceStore = appearanceStore
        self.fontScaleStore = fontScaleStore
        self.settingsStore = settingsStore
        self.repositoryQueries = repositoryQueries
    }

    /// One loader per store: it remembers the fingerprints of what that window shows.
    private func makeLoader() -> PickyReviewLoading {
        guard let repositoryQueries else { return PickyReviewUnavailableLoader() }
        return PickyReviewHostLoader(queries: repositoryQueries, log: { message in Task { @MainActor in pickySessionLog(message) } })
    }

    func openReview(context: PickyReviewSessionContext, request: PickyReviewOpenRequest) {
        let store = stores[context.sessionID] ?? PickyReviewStore(
            context: context,
            loader: makeLoader(),
            layoutPreference: .backed(by: settingsStore),
            draftPersistence: .userDefaults(),
            branchPins: .userDefaults()
        )
        store.update(context: context)
        stores[context.sessionID] = store

        if let record = windows[context.sessionID] {
            record.window.title = L10n.t("hud.review.window.title", context.title)
            store.open(request)
            present(record.window)
            return
        }

        // Same panel setup as the report and tool history viewers: it stays
        // over the HUD, follows the user across Spaces, and survives deactivation.
        let window = PickyReportPanel(
            contentRect: initialFrame(),
            styleMask: [.titled, .closable, .resizable],
            backing: .buffered,
            defer: false
        )
        window.title = L10n.t("hud.review.window.title", context.title)
        window.isReleasedWhenClosed = false
        window.hidesOnDeactivate = false
        window.isExcludedFromWindowsMenu = true
        window.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        window.minSize = NSSize(width: 760, height: 480)
        window.backgroundColor = PickyAppearancePanelChrome.windowBackground()
        window.identifier = NSUserInterfaceItemIdentifier("PickyReviewWindow")
        let frameAutosaver = PickyDetachedPanelFrameAutosaver(
            panel: window,
            persister: PickyDetachedPanelFramePersister.backed(by: settingsStore, kind: .reviewWindow)
        )

        let rootView = PickyAppFontScaleRoot(store: fontScaleStore) {
            PickyReviewWindowView(store: store)
                .environmentObject(self.appearanceStore)
                .modifier(PickyPreferredColorSchemeModifier(store: self.appearanceStore))
        }
        let hostingView = NSHostingView(rootView: LocalizedHostingRoot { rootView })
        hostingView.frame = NSRect(origin: .zero, size: window.frame.size)
        hostingView.autoresizingMask = [.width, .height]
        window.contentView = hostingView

        let sessionID = context.sessionID
        let delegate = PickyReviewWindowDelegate(
            onClose: { [weak self] in self?.closed(sessionID: sessionID) },
            onBecomeKey: { [weak store] in store?.startCheckingForChanges() },
            onResignKey: { [weak store] in store?.stopCheckingForChanges() }
        )
        window.delegate = delegate
        windows[sessionID] = Record(window: window, delegate: delegate, frameAutosaver: frameAutosaver)
        store.open(request)
        present(window)
    }

    private func present(_ window: NSWindow) {
        NSApp.activate(ignoringOtherApps: true)
        window.orderFrontRegardless()
        window.makeKey()
    }

    private func closed(sessionID: String) {
        windows[sessionID] = nil
        stores[sessionID]?.flushDraft()
        stores[sessionID]?.releaseLoadedContent()
    }

    /// Forgets the review of a deleted Pickle: its store, its saved draft, and its window. The store goes first
    /// because closing the window flushes the draft.
    func forgetSession(sessionID: String) {
        if let store = stores.removeValue(forKey: sessionID) {
            store.discardDraft()
        } else {
            PickyReviewDraftPersistence.userDefaults().save(sessionID, nil)
        }
        if let record = windows.removeValue(forKey: sessionID) {
            record.window.close()
        }
    }

    /// Saves any overall note still waiting on its debounce. Called on quit.
    func flushUnsentReviews() {
        for store in stores.values { store.flushDraft() }
    }

    private func initialFrame() -> NSRect {
        let screen = NSScreen.main ?? NSScreen.screens.first
        let visible = screen?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1280, height: 800)
        let width = min(CGFloat(1_180), visible.width - DS.Spacing.space8)
        let height = min(CGFloat(760), visible.height - DS.Spacing.space8)
        return NSRect(x: visible.midX - width / 2, y: visible.midY - height / 2, width: width, height: height)
    }
}

final class PickyReviewWindowDelegate: NSObject, NSWindowDelegate {
    private let onClose: () -> Void
    private let onBecomeKey: () -> Void
    private let onResignKey: () -> Void

    init(onClose: @escaping () -> Void, onBecomeKey: @escaping () -> Void, onResignKey: @escaping () -> Void) {
        self.onClose = onClose
        self.onBecomeKey = onBecomeKey
        self.onResignKey = onResignKey
    }

    func windowWillClose(_ notification: Notification) { onClose() }
    func windowDidBecomeKey(_ notification: Notification) { onBecomeKey() }
    func windowDidResignKey(_ notification: Notification) { onResignKey() }
}
