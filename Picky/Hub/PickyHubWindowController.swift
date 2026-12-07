//
//  PickyHubWindowController.swift
//  Picky
//
//  Owns the single hub window. Opening from the status item either creates
//  the window or brings the existing one forward (never toggles); closing is
//  the title bar button or ⌘W. The window is resizable with a 760×560 floor,
//  remembers its frame, and appears in Picky's own screen captures so the
//  model sees the Hub the user is looking at.
//

import AppKit
import SwiftUI

@MainActor
final class PickyHubWindowController: NSObject, NSWindowDelegate {
    private let dependencies: PickyHubDependencies
    private var window: PickyHubWindow?
    private var frameAutosaver: PickyDetachedPanelFrameAutosaver?
    /// Display of the status item that opened the window; used by the sidebar
    /// Dock toggle so it targets the screen the user is looking at.
    private var presentingDisplayID: CGDirectDisplayID?
    private var themeObserver: NSObjectProtocol?

    init(dependencies: PickyHubDependencies) {
        self.dependencies = dependencies
        super.init()
        // A window keeps the color it resolved for its background, so it gets the canvas again after a theme change.
        themeObserver = NotificationCenter.default.addObserver(
            forName: .pickyThemeDidChange, object: nil, queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.window?.backgroundColor = PickyHubWindowChrome.backgroundColor()
            }
        }
    }

    isolated deinit {
        if let themeObserver { NotificationCenter.default.removeObserver(themeObserver) }
    }

    var isVisible: Bool { window?.isVisible ?? false }
    var displayID: CGDirectDisplayID? { window?.screen?.pickyDisplayID }

    /// Create-or-focus. Page/scroll state lives in the navigator and the
    /// mounted SwiftUI tree, so reopening lands where the user left off.
    func show(fromDisplayID requestedDisplayID: CGDirectDisplayID? = nil) {
        // The Hub cannot join another app's full-screen Space, so a request
        // from such a display lands on a display with a normal Space instead.
        let displayID = PickyHubPresentationDisplayPolicy.destination(
            requested: requestedDisplayID,
            currentWindowDisplay: window?.screen?.pickyDisplayID,
            displays: PickyHubDisplaySnapshot.displays(),
            externalWindowFrames: requestedDisplayID == nil ? [] : PickyHubDisplaySnapshot.externalWindowFrames()
        )
        // An open Hub left on a Space now covered by a full-screen app would
        // otherwise be moved by AppKit and clamped into another screen's corner.
        let isStrandedBehindFullScreen = displayID != requestedDisplayID && window?.isOnActiveSpace == false
        let shouldRelocate = !(isVisible || window?.isMiniaturized == true) || isStrandedBehindFullScreen
        presentingDisplayID = displayID ?? presentingDisplayID
        if window == nil { createWindow() }
        guard let window else { return }
        // An open (or minimized) Hub keeps its location when summoned from
        // another display. Only a closed Hub follows the explicit destination.
        if shouldRelocate, let displayID,
           let screen = NSScreen.screens.first(where: { $0.pickyDisplayID == displayID }),
           window.screen?.pickyDisplayID != displayID {
            let visible = screen.visibleFrame
            let size = NSSize(
                width: min(window.frame.width, visible.width),
                height: min(window.frame.height, visible.height)
            )
            let frame = NSRect(
                x: visible.midX - size.width / 2,
                y: visible.midY - size.height / 2,
                width: size.width,
                height: size.height
            )
            window.setFrame(frame, display: true)
        }
        // Hub is a normal workspace window, not an accessory overlay. Keep
        // Picky in the Dock/app switcher while it is open so macOS can restore
        // app activation when returning to its Space, without forcing Z-order.
        // Move only when explicitly summoned. Leaving this flag set causes
        // Space round trips to restore other windows over Hub. AppKit processes
        // activation asynchronously, so restore normal Space behavior on the
        // next main-queue turn, not in a synchronous defer.
        window.collectionBehavior.insert(.moveToActiveSpace)
        setHubActivationPolicy(.regular)
        if window.isMiniaturized { window.deminiaturize(nil) }
        NSApp.activate(ignoringOtherApps: true)
        window.makeKeyAndOrderFront(nil)
        DispatchQueue.main.async { [weak window] in
            window?.collectionBehavior.remove(.moveToActiveSpace)
        }
        dependencies.navigator.isWindowVisible = true
    }

    func show(deepLink: PickyDeepLink) {
        dependencies.navigator.apply(deepLink: deepLink)
        show()
    }

    func show(page: PickyHubPage) {
        dependencies.navigator.select(page)
        show()
    }

    func close() {
        window?.performClose(nil)
    }

    private func setHubActivationPolicy(_ policy: NSApplication.ActivationPolicy) {
        guard NSApp.activationPolicy() != policy else { return }
        if !NSApp.setActivationPolicy(policy) {
            NSLog("Picky Hub: could not set activation policy to %ld", policy.rawValue)
        }
    }

    // MARK: - Window

    private func createWindow() {
        let hubWindow = PickyHubWindow(
            contentRect: initialFrame(),
            styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
            backing: .buffered,
            defer: false
        )
        hubWindow.title = L10n.t("hub.window.title")
        hubWindow.titleVisibility = .hidden
        hubWindow.titlebarAppearsTransparent = true
        hubWindow.isMovableByWindowBackground = false
        hubWindow.isReleasedWhenClosed = false
        hubWindow.minSize = NSSize(
            width: PickyHubTheme.Layout.minimumWindowSize.width,
            height: PickyHubTheme.Layout.minimumWindowSize.height
        )
        hubWindow.collectionBehavior = [.fullScreenNone]
        hubWindow.backgroundColor = PickyHubWindowChrome.backgroundColor()
        hubWindow.delegate = self
        hubWindow.identifier = NSUserInterfaceItemIdentifier("PickyHubWindow")

        let rootView = PickyAppFontScaleRoot(store: dependencies.fontScaleStore) { [self] in
            PickyHubRootView(dependencies: self.dependencies, dockDisplayIDProvider: { [weak self] in self?.presentingDisplayID })
                .environmentObject(self.dependencies.appearanceStore)
                .environmentObject(self.dependencies.hudVisibilityStore)
                .environmentObject(self.dependencies.updaterController)
                .environmentObject(self.dependencies.pluginReloadController)
                .environment(\.pickyHubMeetingHandOffFolders, .live(self.dependencies.sessionListViewModel))
                .modifier(PickyPreferredColorSchemeModifier(store: self.dependencies.appearanceStore))
        }
        let hostingView = NSHostingView(rootView: LocalizedHostingRoot { rootView })
        hostingView.frame = NSRect(origin: .zero, size: hubWindow.frame.size)
        hostingView.autoresizingMask = [.width, .height]
        hubWindow.contentView = hostingView

        frameAutosaver = PickyDetachedPanelFrameAutosaver(
            panel: hubWindow,
            persister: PickyDetachedPanelFramePersister.backed(by: dependencies.settingsStore, kind: .hubWindow)
        )
        dependencies.modalHost.window = hubWindow
        window = hubWindow
    }

    private func initialFrame() -> NSRect {
        let size = PickyHubTheme.Layout.defaultWindowSize
        let screen = NSScreen.screens.first { $0.pickyDisplayID == presentingDisplayID } ?? NSScreen.main ?? NSScreen.screens.first
        guard let visible = screen?.visibleFrame else {
            return NSRect(origin: .zero, size: size)
        }
        let width = min(size.width, visible.width)
        let height = min(size.height, visible.height)
        return NSRect(
            x: visible.midX - width / 2,
            y: visible.midY - height / 2,
            width: width,
            height: height
        )
    }

    // MARK: - NSWindowDelegate

    func windowDidBecomeKey(_ notification: Notification) {
        presentingDisplayID = window?.screen?.pickyDisplayID ?? presentingDisplayID
    }

    func windowDidMiniaturize(_ notification: Notification) {
        // A minimized Hub still belongs in the Dock and app switcher.
        dependencies.navigator.isWindowVisible = false
    }

    func windowDidDeminiaturize(_ notification: Notification) {
        dependencies.navigator.isWindowVisible = true
    }

    func windowWillClose(_ notification: Notification) {
        dependencies.navigator.isWindowVisible = false
        dependencies.modalHost.dismiss()
        setHubActivationPolicy(.accessory)
    }
}

/// Plain titled window that honours ⌘W and can host text input.
final class PickyHubWindow: NSWindow {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { true }

    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        if handlePickyCloseWindowShortcut(event) { return true }
        return super.performKeyEquivalent(with: event)
    }
}

enum PickyHubWindowChrome {
    /// `PickyHubTheme.Colors.canvas`, so the transparent title bar and resize
    /// slivers never flash a different tone, whatever the theme.
    static func backgroundColor() -> NSColor {
        NSColor(PickyHubTheme.Colors.canvas)
    }
}
