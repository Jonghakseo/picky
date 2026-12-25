//
//  PickyStatusItemController.swift
//  Picky
//
//  Owns the NSStatusItem. A left click opens (or focuses) the hub window; a
//  right click shows a context menu with the same app-level controls the hub
//  sidebar exposes (open Picky, Dock visibility, appearance, feedback, and
//  quit/restart), plus pausing the global shortcuts, which the sidebar lacks.
//

import AppKit
import Combine
import SwiftUI

@MainActor
final class PickyStatusItemController: NSObject, NSMenuDelegate {
    private var statusItem: NSStatusItem?
    private let hubWindowController: PickyHubWindowController
    private let hudVisibilityStore: PickyHUDVisibilityStore
    private let appearanceStore: PickyAppearanceStore
    private let settingsViewModel: PickySettingsViewModel
    private let navigator: PickyHubNavigator
    private let modalHost: PickyHubModalHost
    private let quitCommands: PickyQuitCommands
    private let shortcutPause: PickyShortcutPauseController
    private let contextMenu = NSMenu()
    /// New inbox items and unread meeting notes, drawn together as one badge on the icon.
    private var newInboxCount = 0
    private var unreadNotesCount = 0
    private var badgeCount: Int { newInboxCount + unreadNotesCount }
    private var countCancellable: AnyCancellable?
    private var themeCancellable: AnyCancellable?
    private var shortcutPauseCancellable: AnyCancellable?
    /// Drawn on the icon. Kept here because `@Published` reports a change before the controller holds it.
    private var isShortcutPaused = false

    init(
        hubWindowController: PickyHubWindowController,
        hudVisibilityStore: PickyHUDVisibilityStore,
        appearanceStore: PickyAppearanceStore,
        settingsViewModel: PickySettingsViewModel,
        navigator: PickyHubNavigator,
        modalHost: PickyHubModalHost,
        quitCommands: PickyQuitCommands,
        shortcutPause: PickyShortcutPauseController = .shared,
        inbox: PickyInboxStore,
        meetings: PickyMeetingStore
    ) {
        self.hubWindowController = hubWindowController
        self.hudVisibilityStore = hudVisibilityStore
        self.appearanceStore = appearanceStore
        self.settingsViewModel = settingsViewModel
        self.navigator = navigator
        self.modalHost = modalHost
        self.quitCommands = quitCommands
        self.shortcutPause = shortcutPause
        super.init()
        contextMenu.delegate = self
        // Items keep the enabled state they are built with (the quit choices wait while the background Host stops).
        contextMenu.autoenablesItems = false
        createStatusItem()
        themeCancellable = NotificationCenter.default.publisher(for: .pickyThemeDidChange)
            .sink { [weak self] _ in
                MainActor.assumeIsolated {
                    guard let self else { return }
                    self.showCounts(newInbox: self.newInboxCount, unreadNotes: self.unreadNotesCount)
                }
            }
        countCancellable = Publishers.CombineLatest(inbox.newCountPublisher, meetings.unreadNotesCountPublisher)
            .sink { [weak self] in self?.showCounts(newInbox: $0, unreadNotes: $1) }
        shortcutPauseCancellable = shortcutPause.$isPaused
            .removeDuplicates()
            .sink { [weak self] isPaused in
                guard let self else { return }
                self.isShortcutPaused = isPaused
                self.showCounts(newInbox: self.newInboxCount, unreadNotes: self.unreadNotesCount)
            }
    }

    /// Opens the hub on launch when setup still needs attention.
    func showHubOnLaunch() {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) {
            self.showHub()
        }
    }

    func present(deepLink: PickyDeepLink) {
        hubWindowController.show(deepLink: deepLink)
    }

    func showHub() {
        // Status items can be mirrored across menu bars; their backing window
        // is not necessarily on the display where the user clicked.
        let clickedDisplayID = NSScreen.screens.first {
            $0.frame.contains(NSEvent.mouseLocation)
        }?.pickyDisplayID
        hubWindowController.show(fromDisplayID: clickedDisplayID ?? statusItemDisplayID)
    }

    /// Recreates the Picky item so it sits left of status items added later
    /// (macOS inserts each new item to the left of the existing ones).
    func moveToLeadingEdge() {
        if let statusItem {
            NSStatusBar.system.removeStatusItem(statusItem)
        }
        statusItem = nil
        createStatusItem()
    }

    /// Re-resolves strings set once at creation. The context menu is rebuilt
    /// on every open, so only the button's accessibility label needs this.
    func refreshLocalizedLabels() {
        statusItem?.button?.setAccessibilityLabel(accessibilityLabel)
    }

    private var accessibilityLabel: String {
        var parts = [L10n.t("hub.window.title")]
        if newInboxCount > 0 { parts.append(L10n.t("hub.inbox.newCount", newInboxCount)) }
        if unreadNotesCount > 0 { parts.append(L10n.t("hub.meetings.unreadNotesCount", unreadNotesCount)) }
        if isShortcutPaused { parts.append(L10n.t("shortcutPause.menuBar.accessibility")) }
        return parts.joined(separator: ", ")
    }

    /// The icon grows to fit the badge while there is a count or the shortcuts are paused, and is the square it always was otherwise.
    private func showCounts(newInbox: Int, unreadNotes: Int) {
        newInboxCount = newInbox
        unreadNotesCount = unreadNotes
        guard let statusItem, let button = statusItem.button else { return }
        statusItem.length = badgeCount > 0 || isShortcutPaused ? NSStatusItem.variableLength : NSStatusItem.squareLength
        button.image = makePickyMenuBarIcon()
        button.setAccessibilityLabel(accessibilityLabel)
    }

    // MARK: - Status item

    private var statusItemDisplayID: CGDirectDisplayID? {
        statusItem?.button?.window?.screen?.pickyDisplayID
    }

    private func createStatusItem() {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        guard let button = statusItem?.button else { return }
        button.image = makePickyMenuBarIcon()
        button.image?.isTemplate = true
        button.action = #selector(statusItemClicked)
        button.target = self
        button.sendAction(on: [.leftMouseUp, .rightMouseUp])
        showCounts(newInbox: newInboxCount, unreadNotes: unreadNotesCount)
    }

    @objc private func statusItemClicked() {
        guard let event = NSApp.currentEvent else {
            showHub()
            return
        }
        let isSecondary = event.type == .rightMouseUp || event.modifierFlags.contains(.control)
        if isSecondary {
            showContextMenu()
        } else {
            showHub()
        }
    }

    private func showContextMenu() {
        guard let statusItem, let button = statusItem.button else { return }
        rebuildContextMenu()
        statusItem.menu = contextMenu
        button.performClick(nil)
    }

    /// Detaching the menu after it closes keeps left clicks routed to the
    /// action (a permanently attached menu would swallow every click).
    func menuDidClose(_ menu: NSMenu) {
        statusItem?.menu = nil
    }

    private func rebuildContextMenu() {
        contextMenu.removeAllItems()

        let open = NSMenuItem(title: L10n.t("hub.menu.open"), action: #selector(openHub), keyEquivalent: "")
        open.target = self
        contextMenu.addItem(open)

        contextMenu.addItem(.separator())

        // While paused, a line that cannot be chosen says so, and the item below it resumes.
        if shortcutPause.isPaused {
            let note = NSMenuItem(title: L10n.t("shortcutPause.status"), action: nil, keyEquivalent: "")
            note.isEnabled = false
            contextMenu.addItem(note)
        }
        let togglePause = NSMenuItem(
            title: L10n.t(shortcutPause.isPaused ? "shortcutPause.menu.resume" : "shortcutPause.menu.pause"),
            action: #selector(toggleShortcutPause), keyEquivalent: "")
        togglePause.target = self
        contextMenu.addItem(togglePause)

        contextMenu.addItem(.separator())

        let dockPresentation = CompanionPanelDockActionPresentation.resolve(
            isDockVisible: hudVisibilityStore.isVisible(for: dockDisplayID)
        )
        let dock = NSMenuItem(title: L10n.t(dockPresentation.titleKey), action: #selector(toggleDock), keyEquivalent: "")
        dock.target = self
        contextMenu.addItem(dock)

        let appearance = NSMenuItem(title: L10n.t("hub.menu.appearance"), action: nil, keyEquivalent: "")
        let appearanceMenu = NSMenu()
        for (title, mode) in [(L10n.t("hub.appearance.light"), PickyAppearanceMode.light), (L10n.t("hub.appearance.dark"), .dark)] {
            let item = NSMenuItem(title: title, action: #selector(selectAppearance(_:)), keyEquivalent: "")
            item.target = self
            item.representedObject = mode.rawValue
            item.state = appearanceStore.mode == mode ? .on : .off
            appearanceMenu.addItem(item)
        }
        appearance.submenu = appearanceMenu
        contextMenu.addItem(appearance)

        let feedback = NSMenuItem(title: L10n.t("footer.feedback.accessibilityLabel"), action: #selector(openFeedback), keyEquivalent: "")
        feedback.target = self
        contextMenu.addItem(feedback)

        contextMenu.addItem(.separator())

        let requiresRestart = PickyRestartSettingsSnapshotStore.requirement(for: settingsViewModel.settings).isRequired
        // While the Host runs in the background, quitting offers to leave it running or stop it too.
        for (index, item) in quitCommands.items(requiresRestart: requiresRestart).enumerated() {
            let menuItem = NSMenuItem(title: L10n.t(item.titleKey), action: #selector(performQuitItem(_:)), keyEquivalent: index == 0 ? "q" : "")
            menuItem.target = self
            menuItem.representedObject = item.rawValue
            // Stopping or restarting the background Host takes a few seconds; the quit choices wait for it.
            menuItem.isEnabled = !quitCommands.isBusy
            contextMenu.addItem(menuItem)
        }
    }

    private var dockDisplayID: CGDirectDisplayID? {
        let cursorDisplayID = (NSScreen.screens.first { $0.frame.contains(NSEvent.mouseLocation) } ?? NSScreen.main)?.pickyDisplayID
        return PickyHUDDockVisibilityTarget.resolve(companionDisplayID: statusItemDisplayID, cursorDisplayID: cursorDisplayID)
    }

    @objc private func openHub() { showHub() }

    @objc private func toggleShortcutPause() {
        shortcutPause.toggle()
    }

    @objc private func toggleDock() {
        guard let dockDisplayID else { return }
        hudVisibilityStore.toggle(for: dockDisplayID)
    }

    @objc private func selectAppearance(_ sender: NSMenuItem) {
        guard let raw = sender.representedObject as? String, let mode = PickyAppearanceMode(rawValue: raw) else { return }
        appearanceStore.setMode(mode)
    }

    @objc private func openFeedback() {
        showFeedback()
    }

    /// Opens the Hub with the feedback dialog. Also used by daemon failure recovery.
    func showFeedback() {
        showHub()
        modalHost.present(width: 480, accessibilityLabel: L10n.t("settings.section.feedback.title")) {
            PickyHubFeedbackDialog()
        }
    }

    @objc private func performQuitItem(_ sender: NSMenuItem) {
        guard let raw = sender.representedObject as? String, let item = PickyQuitMenuItem(rawValue: raw) else { return }
        quitCommands.perform(item)
    }

    // MARK: - Icon

    private func makePickyMenuBarIcon() -> NSImage {
        let iconSize = PickyMenuBarBadgeIcon.glyphSize
        let plain: NSImage
        if let themed = PickyThemeStore.shared.image(.menuBar) {
            plain = Self.fitted(themed.image, side: iconSize)
        } else if let image = NSImage(named: NSImage.Name("PickyStatusBarIcon")) {
            image.size = NSSize(width: iconSize, height: iconSize)
            image.isTemplate = true
            plain = image
        } else {
            plain = makeFallbackPickyMenuBarIcon(iconSize: iconSize)
        }
        return badgeCount > 0 || isShortcutPaused
            ? PickyMenuBarBadgeIcon.image(base: plain, count: badgeCount, isPaused: isShortcutPaused) : plain
    }

    /// A theme's icon keeps its proportions inside the square the bundled icon fills, and is a template
    /// like it: macOS tints menu bar icons, and the unread badge is composed as one.
    private static func fitted(_ source: NSImage, side: CGFloat) -> NSImage {
        let image = NSImage(size: NSSize(width: side, height: side), flipped: false) { rect in
            let size = source.size
            guard size.width > 0, size.height > 0 else { return false }
            let scale = min(rect.width / size.width, rect.height / size.height)
            let width = size.width * scale, height = size.height * scale
            source.draw(in: NSRect(x: rect.midX - width / 2, y: rect.midY - height / 2, width: width, height: height))
            return true
        }
        image.isTemplate = true
        return image
    }

    private func makeFallbackPickyMenuBarIcon(iconSize: CGFloat) -> NSImage {
        let image = NSImage(size: NSSize(width: iconSize, height: iconSize), flipped: false) { _ in
            let baseFont = NSFont.systemFont(ofSize: iconSize * 0.78, weight: .bold)
            let roundedFont: NSFont = {
                guard let descriptor = baseFont.fontDescriptor.withDesign(.rounded) else { return baseFont }
                return NSFont(descriptor: descriptor, size: baseFont.pointSize) ?? baseFont
            }()
            let attributes: [NSAttributedString.Key: Any] = [.font: roundedFont, .foregroundColor: NSColor.black]
            let glyph = "π" as NSString
            let textSize = glyph.size(withAttributes: attributes)
            glyph.draw(
                at: CGPoint(x: (iconSize - textSize.width) / 2, y: (iconSize - textSize.height) / 2 - roundedFont.descender / 2),
                withAttributes: attributes
            )
            return true
        }
        image.isTemplate = true
        return image
    }
}
