//
//  PickyMeetingHandoffWindowController.swift
//  Picky
//
//  Hosts `PickyMeetingHandoffSheet` in a small window of its own, because the card is a panel that never takes focus
//  (docs/meeting-mode-implementation.md, unit S4). The Hub page picks a folder in a popover instead. The window is the one place meeting
//  mode asks for keyboard focus: the user just pressed "선택한 N개 피클에 맡기기" and is about to decide.
//

import AppKit
import SwiftUI

@MainActor
final class PickyMeetingHandoffWindowController: NSObject, NSWindowDelegate {
    struct Environment {
        var makeHostingView: (AnyView) -> NSView
        /// A folder chooser; returns the chosen path, nil when cancelled.
        var chooseFolder: () -> String?
    }

    private let environment: Environment
    private var window: NSWindow?

    init(environment: Environment) {
        self.environment = environment
    }

    /// The app's own wiring: the same appearance and font scale as the HUD, and the system folder chooser.
    static func live(appearanceStore: PickyAppearanceStore, fontScaleStore: PickyAppFontScaleStore) -> PickyMeetingHandoffWindowController {
        PickyMeetingHandoffWindowController(environment: .init(
            makeHostingView: makeHostingView(appearanceStore: appearanceStore, fontScaleStore: fontScaleStore),
            chooseFolder: {
                let panel = NSOpenPanel()
                panel.canChooseFiles = false
                panel.canChooseDirectories = true
                panel.canCreateDirectories = true
                panel.allowsMultipleSelection = false
                return PickyHUDPanelLevels.runModal(panel) == .OK ? panel.url?.path : nil
            }
        ))
    }

    /// Hosts a SwiftUI view with the HUD's appearance, font scale, and language.
    static func makeHostingView(appearanceStore: PickyAppearanceStore, fontScaleStore: PickyAppFontScaleStore) -> (AnyView) -> NSView {
        { content in
            let root = PickyAppFontScaleRoot(store: fontScaleStore) {
                content
                    .environmentObject(appearanceStore)
                    .modifier(PickyPreferredColorSchemeModifier(store: appearanceStore))
            }
            return NSHostingView(rootView: LocalizedHostingRoot { root })
        }
    }

    var isPresented: Bool { window != nil }

    /// Shows the confirmation, replacing one that is already open. `onConfirm` runs once, after the window closed.
    func present(_ presentation: PickyMeetingHandoffPresentation, onConfirm: @escaping (PickyMeetingHandoffChoice) -> Void) {
        close()
        let sheet = PickyMeetingHandoffSheet(
            presentation: presentation,
            onConfirm: { [weak self] choice in
                self?.close()
                onConfirm(choice)
            },
            onCancel: { [weak self] in self?.close() },
            onChooseFolder: { [environment] in environment.chooseFolder() }
        )
        let hostingView = environment.makeHostingView(AnyView(sheet))
        // The sheet draws its own rounded surface, so the window has no frame of its own: a title bar on top of the card
        // drew a second frame around it. The window's shadow follows the card's shape.
        let window = PickyMeetingHandoffPanel(
            contentRect: NSRect(origin: .zero, size: hostingView.fittingSize),
            styleMask: [.borderless],
            backing: .buffered,
            defer: false
        )
        window.onCancel = { [weak self] in self?.close() }
        window.isOpaque = false
        window.backgroundColor = .clear
        window.hasShadow = true
        window.isReleasedWhenClosed = false
        window.isMovableByWindowBackground = true
        window.level = .floating
        window.contentView = hostingView
        window.delegate = self
        window.setContentSize(hostingView.fittingSize)
        window.center()
        self.window = window
        NSApp.activate(ignoringOtherApps: true)
        window.makeKeyAndOrderFront(nil)
    }

    func close() {
        guard let window else { return }
        self.window = nil
        window.delegate = nil
        window.orderOut(nil)
        window.contentView = nil
    }

    func windowWillClose(_ notification: Notification) {
        window = nil
    }
}

/// A frameless window that still takes the keyboard, so the folder list and buttons work and Esc cancels.
private final class PickyMeetingHandoffPanel: NSWindow {
    var onCancel: (() -> Void)?

    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }

    override func cancelOperation(_ sender: Any?) {
        onCancel?()
    }
}
