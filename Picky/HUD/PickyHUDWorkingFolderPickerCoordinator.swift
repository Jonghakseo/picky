//
//  PickyHUDWorkingFolderPickerCoordinator.swift
//  Picky
//
//  Owns the app-wide working-folder panel lifecycle so repeated HUD actions
//  cannot present overlapping panels or leak temporary HUD window levels.
//

import AppKit
import Foundation

/// Open-panel wording for what the chosen folder is used for.
struct PickyHUDWorkingFolderPanelCopy: Equatable {
    let title: String
    let prompt: String
    let message: String

    static var newPickle: Self {
        .init(title: L10n.t("hud.folderPicker.title"), prompt: L10n.t("hud.folderPicker.start"), message: L10n.t("hud.folderPicker.message"))
    }

    static var continuePickle: Self {
        .init(title: L10n.t("hud.folderPicker.title"), prompt: L10n.t("hud.workingFolder.panel.prompt"), message: L10n.t("hud.workingFolder.panel.message"))
    }
}

@MainActor
protocol PickyHUDWorkingFolderPanelPresenting: AnyObject {
    func begin(copy: PickyHUDWorkingFolderPanelCopy, completion: @escaping (NSApplication.ModalResponse, URL?) -> Void)
    /// Closes an open panel as if the user cancelled it.
    func cancel()
    /// Brings the open panel in front of other apps' windows.
    func bringToFront()
}

@MainActor
protocol PickyHUDWorkingFolderLevelControlling: AnyObject {
    func lowerHUDPanels() -> @MainActor () -> Void
}

@MainActor
final class PickyHUDWorkingFolderPickerCoordinator {
    static let shared = PickyHUDWorkingFolderPickerCoordinator()

    private let presenter: any PickyHUDWorkingFolderPanelPresenting
    private let levelController: any PickyHUDWorkingFolderLevelControlling
    private var activePresentationID: UUID?

    var isPresenting: Bool { activePresentationID != nil }

    convenience init() {
        self.init(
            presenter: PickyHUDWorkingFolderOpenPanelPresenter(),
            levelController: PickyHUDWorkingFolderLevelController()
        )
    }

    init(
        presenter: any PickyHUDWorkingFolderPanelPresenting,
        levelController: any PickyHUDWorkingFolderLevelControlling
    ) {
        self.presenter = presenter
        self.levelController = levelController
    }

    /// Opens the folder panel. When one is already open (possibly hidden behind
    /// other apps' windows) it is brought to the front instead, keeping the
    /// folder the user was browsing; the new callbacks are not used.
    @discardableResult
    func beginSelection(copy: PickyHUDWorkingFolderPanelCopy = .newPickle, onSelection: @escaping (URL) -> Void, onCancel: @escaping () -> Void = {}) -> Bool {
        guard activePresentationID == nil else {
            presenter.bringToFront()
            return false
        }

        let presentationID = UUID()
        activePresentationID = presentationID
        let restoreHUDLevels = levelController.lowerHUDPanels()

        presenter.begin(copy: copy) { [self] response, url in
            guard activePresentationID == presentationID else { return }
            activePresentationID = nil
            restoreHUDLevels()

            guard response == .OK, let url else { return onCancel() }
            onSelection(url)
        }
        return true
    }

    /// Closes the open panel when the control that opened it goes away; its `onCancel` runs.
    func cancelSelection() {
        guard activePresentationID != nil else { return }
        presenter.cancel()
    }
}

@MainActor
private final class PickyHUDWorkingFolderOpenPanelPresenter: PickyHUDWorkingFolderPanelPresenting {
    private var activePanel: NSOpenPanel?

    func begin(copy: PickyHUDWorkingFolderPanelCopy, completion: @escaping (NSApplication.ModalResponse, URL?) -> Void) {
        let panel = NSOpenPanel()
        panel.title = copy.title
        panel.prompt = copy.prompt
        panel.message = copy.message
        panel.canChooseFiles = false
        panel.canChooseDirectories = true
        panel.allowsMultipleSelection = false
        panel.canCreateDirectories = true
        activePanel = panel

        panel.begin { [self] response in
            let selectedURL = panel.url
            activePanel = nil
            completion(response, selectedURL)
        }
    }

    func cancel() {
        activePanel?.cancel(nil)
    }

    func bringToFront() {
        guard let activePanel else { return }
        NSApp.activate(ignoringOtherApps: true)
        activePanel.makeKeyAndOrderFront(nil)
    }
}

@MainActor
private final class PickyHUDWorkingFolderLevelController: PickyHUDWorkingFolderLevelControlling {
    func lowerHUDPanels() -> @MainActor () -> Void {
        let originalLevels = NSApp.windows.compactMap { window -> (PickyHUDPanel, NSWindow.Level)? in
            guard let panel = window as? PickyHUDPanel else { return nil }
            return (panel, panel.level)
        }
        originalLevels.forEach { panel, _ in
            panel.level = .floating
        }
        return {
            originalLevels.forEach { panel, level in
                panel.level = level
            }
        }
    }
}

enum PickyHUDWorkingFolderTargetPolicy {
    static func resolvedGroupID(_ requestedGroupID: String?, in layout: PickyDockLayout) -> String? {
        guard let requestedGroupID,
              layout.group(withID: requestedGroupID) != nil
        else { return nil }
        return requestedGroupID
    }
}
