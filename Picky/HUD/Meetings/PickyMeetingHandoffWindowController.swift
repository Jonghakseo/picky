//
//  PickyMeetingHandoffWindowController.swift
//  Picky
//
//  Hosts `PickyMeetingHandoffSheet` in a small window of its own, so the card (a panel that never takes focus) and the
//  Hub page open the same confirmation (docs/meeting-mode-implementation.md, unit S4). The window is the one place meeting
//  mode asks for keyboard focus: the user just pressed "선택한 N개 처리하기" and is about to decide.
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
                return panel.runModal() == .OK ? panel.url?.path : nil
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
        let window = NSWindow(
            contentRect: NSRect(origin: .zero, size: hostingView.fittingSize),
            styleMask: [.titled, .closable, .fullSizeContentView],
            backing: .buffered,
            defer: false
        )
        window.titleVisibility = .hidden
        window.titlebarAppearsTransparent = true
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
