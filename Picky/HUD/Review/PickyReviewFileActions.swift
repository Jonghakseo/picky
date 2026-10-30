import AppKit
import SwiftUI

/// The actions that hand a reviewed path to macOS: the default app, Finder, or the clipboard.
/// They always act on the file as it is on disk now, whatever revision the window shows.
nonisolated enum PickyReviewFileAction: Equatable, Sendable {
    case openInDefaultApp
    case revealInFinder
    /// The path is gone from disk, so Finder opens the closest folder that still exists.
    case revealFolderInFinder
    case copyPath
}

nonisolated struct PickyReviewFileMenuEntry: Equatable, Sendable {
    let action: PickyReviewFileAction
    let isEnabled: Bool

    var titleKey: String {
        switch action {
        case .openInDefaultApp: "hud.review.file.openInDefaultApp"
        case .revealInFinder: "hud.review.file.revealInFinder"
        case .revealFolderInFinder: "hud.review.file.revealFolderInFinder"
        case .copyPath: "hud.review.file.copyPath"
        }
    }

    var symbol: String {
        switch action {
        case .openInDefaultApp: "arrow.up.forward.app"
        case .revealInFinder, .revealFolderInFinder: "folder"
        case .copyPath: "doc.on.doc"
        }
    }
}

/// Which file actions a tree row or file header offers. Pure, so the menus need no disk access to render.
nonisolated enum PickyReviewFileMenuPolicy {
    /// `isKnownMissing` comes from the diff (a deleted file); a file that disappeared some other way
    /// is caught when the action runs.
    static func entries(isFolder: Bool, isKnownMissing: Bool) -> [PickyReviewFileMenuEntry] {
        var entries: [PickyReviewFileMenuEntry] = []
        if !isFolder {
            entries.append(.init(action: .openInDefaultApp, isEnabled: !isKnownMissing))
        }
        entries.append(.init(action: isKnownMissing ? .revealFolderInFinder : .revealInFinder, isEnabled: true))
        entries.append(.init(action: .copyPath, isEnabled: true))
        return entries
    }
}

extension PickyReviewLocalFile {
    /// The closest path at or above `url` that exists, never above `root`. Nil when even the root is gone.
    static func closestExisting(_ url: URL, root: String, exists: (String) -> Bool = { FileManager.default.fileExists(atPath: $0) }) -> URL? {
        let rootPath = URL(fileURLWithPath: root).standardizedFileURL.path
        var candidate = url.standardizedFileURL
        while candidate.path == rootPath || candidate.path.hasPrefix(rootPath + "/") {
            if exists(candidate.path) { return candidate }
            if candidate.path == rootPath { return nil }
            candidate = candidate.deletingLastPathComponent()
        }
        return nil
    }

    @MainActor
    static func perform(_ action: PickyReviewFileAction, root: String, relativePath: String) {
        guard let url = resolvedURL(root: root, relativePath: relativePath) else { return }
        let fileManager = FileManager.default
        switch action {
        case .openInDefaultApp:
            guard fileManager.fileExists(atPath: url.path) else { NSSound.beep(); return }
            NSWorkspace.shared.open(url)
        case .revealInFinder, .revealFolderInFinder:
            if fileManager.fileExists(atPath: url.path) {
                NSWorkspace.shared.activateFileViewerSelecting([url])
            } else if let folder = closestExisting(url.deletingLastPathComponent(), root: root) {
                NSWorkspace.shared.open(folder)
            } else {
                NSSound.beep()
            }
        case .copyPath:
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(url.path, forType: .string)
        }
    }
}

/// Context menu items for a reviewed file or folder, shared by the sidebar rows and the file header.
struct PickyReviewFileContextMenu: View {
    let root: String?
    /// Relative to `root`.
    let path: String
    var isFolder = false
    var isKnownMissing = false

    var body: some View {
        if let root {
            let entries = PickyReviewFileMenuPolicy.entries(isFolder: isFolder, isKnownMissing: isKnownMissing)
            ForEach(Array(entries.enumerated()), id: \.offset) { index, entry in
                if entry.action == .copyPath, index > 0 { Divider() }
                Button {
                    PickyReviewLocalFile.perform(entry.action, root: root, relativePath: path)
                } label: {
                    Label(L10n.t(entry.titleKey), systemImage: entry.symbol)
                }
                .disabled(!entry.isEnabled)
            }
        }
    }
}

/// The same menu for AppKit-drawn cells.
@MainActor
enum PickyReviewFileNSMenu {
    static func make(root: String, path: String, isFolder: Bool = false, isKnownMissing: Bool) -> NSMenu {
        let menu = NSMenu()
        menu.autoenablesItems = false
        for entry in PickyReviewFileMenuPolicy.entries(isFolder: isFolder, isKnownMissing: isKnownMissing) {
            if entry.action == .copyPath, menu.numberOfItems > 0 { menu.addItem(.separator()) }
            let item = PickyReviewClosureMenuItem(title: L10n.t(entry.titleKey)) {
                PickyReviewLocalFile.perform(entry.action, root: root, relativePath: path)
            }
            item.image = NSImage(systemSymbolName: entry.symbol, accessibilityDescription: nil)
            item.isEnabled = entry.isEnabled
            menu.addItem(item)
        }
        return menu
    }
}

private final class PickyReviewClosureMenuItem: NSMenuItem {
    private let handler: () -> Void

    init(title: String, handler: @escaping () -> Void) {
        self.handler = handler
        super.init(title: title, action: #selector(fire), keyEquivalent: "")
        target = self
    }

    @available(*, unavailable)
    required init(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    @objc private func fire() { handler() }
}
