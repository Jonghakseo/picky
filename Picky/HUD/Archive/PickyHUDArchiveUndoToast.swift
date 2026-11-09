//
//  PickyHUDArchiveUndoToast.swift
//  Picky
//
//  Screen-level undo toast shown after archiving a HUD session.
//

import AppKit
import SwiftUI

struct PickyHUDArchiveUndoToast: Identifiable, Equatable {
    /// What the undo brings back. The toast, its panel, and its six seconds are the same for both.
    enum Kind: Equatable {
        case archive
        /// "PR과의 연결 끊기": undoing links the pull request to the Pickle again.
        case githubUnlink(repo: String, number: Int)
        /// The undo of a PR unlink was refused: the Host's reason (empty when it gave none), no button.
        case githubRelinkFailed(number: Int, reason: String)
    }

    let id = UUID()
    let sessionID: String
    let title: String
    var kind: Kind = .archive
}

enum PickyHUDArchiveUndoToastPolicy {
    static let durationNanoseconds: UInt64 = 6_000_000_000
    static let panelSize = CGSize(width: 304, height: 78)
    static let screenMargin: CGFloat = 18
}

@MainActor
enum PickyHUDArchiveUndoToastPanelFactory {
    static func makePanel() -> PickyHUDPanel {
        let panel = PickyHUDPanel(
            contentRect: NSRect(origin: .zero, size: PickyHUDArchiveUndoToastPolicy.panelSize),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        panel.level = .statusBar
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = false
        panel.hidesOnDeactivate = false
        panel.isExcludedFromWindowsMenu = true
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
        // The toast reports no dock chrome frames; without this, the first
        // mouse-up turns the whole toast click-through and Undo stops working.
        panel.ownsEntireFrameForPointer = true
        return panel
    }
}

enum PickyHUDArchiveUndoToastLayout {
    /// Pin the undo toast to the bottom-right of the visible frame (AppKit
    /// `minY` is the bottom edge), inset by the standard margin.
    static func panelFrame(visibleFrame: CGRect, panelSize: CGSize = PickyHUDArchiveUndoToastPolicy.panelSize) -> CGRect {
        let margin = PickyHUDArchiveUndoToastPolicy.screenMargin
        let width = min(panelSize.width, max(0, visibleFrame.width - (margin * 2)))
        let height = min(panelSize.height, max(0, visibleFrame.height - (margin * 2)))
        return CGRect(
            x: visibleFrame.maxX - width - margin,
            y: visibleFrame.minY + margin,
            width: width,
            height: height
        )
    }
}

struct PickyHUDArchiveUndoToastPanelRoot: View {
    let toast: PickyHUDArchiveUndoToast
    let onUndo: () -> Void

    var body: some View {
        PickyHUDArchiveUndoToastView(toast: toast, onUndo: onUndo)
            .padding(16)
            .frame(
                width: PickyHUDArchiveUndoToastPolicy.panelSize.width,
                height: PickyHUDArchiveUndoToastPolicy.panelSize.height,
                alignment: .center
            )
            .transition(.opacity.combined(with: .move(edge: .trailing)))
    }
}

struct PickyHUDArchiveUndoToastView: View {
    let toast: PickyHUDArchiveUndoToast
    let onUndo: () -> Void

    var body: some View {
        switch toast.kind {
        case .archive:
            PickyHUDToastView(
                tone: .neutral,
                systemImage: "archivebox.fill",
                title: Text("hud.archiveToast.title"),
                detail: Text(toast.title),
                textMaxWidth: 128,
                action: .init(title: "hud.archiveToast.undo", perform: onUndo)
            )
            .accessibilityElement(children: .combine)
            .accessibilityLabel(L10n.t("dock.archive.undo.accessibility"))
        case .githubUnlink(_, let number):
            PickyHUDToastView(
                tone: .neutral,
                systemImage: "link",
                title: Text(L10n.t("hud.github.pr.unlinkToast.title", String(number))),
                detail: Text(L10n.t("hud.github.pr.unlinkToast.detail")),
                textMaxWidth: 128,
                action: .init(title: "hud.archiveToast.undo", perform: onUndo)
            )
            .accessibilityElement(children: .combine)
            .accessibilityLabel(L10n.t("hud.github.pr.unlinkToast.accessibility", String(number)))
        case .githubRelinkFailed(let number, let reason):
            let text = reason.trimmingCharacters(in: .whitespacesAndNewlines)
            PickyHUDToastView(
                tone: .error,
                systemImage: "link.badge.plus",
                title: Text(L10n.t("hud.github.pr.relinkToast.title", String(number))),
                detail: text.isEmpty ? nil : Text(verbatim: text),
                detailLineLimit: 2
            )
            .accessibilityElement(children: .combine)
        }
    }
}
