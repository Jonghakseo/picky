//
//  PickyReportSidePanelController.swift
//  Picky
//
//  Shows a message as a report in a panel attached beside the HUD card.
//  It is a HUD-level surface: it appears only next to a visible card of the
//  same Pickle, hides with the HUD, follows the card, and closes when the card
//  closes or switches to another Pickle.
//

import AppKit
import Combine
import SwiftUI

@MainActor
final class PickyReportSidePanelController: PickyReportSidePanelHosting {
    /// Where the card of a Pickle currently is, as seen by the HUD.
    enum Anchor: Equatable {
        /// The card is on screen. `cardFrame` and `visibleFrame` are AppKit screen rects.
        case visible(cardFrame: CGRect, visibleFrame: CGRect, dockSide: PickyHUDDockSide)
        /// The card is still open, but its HUD is hidden or minimized.
        case hidden
        /// No HUD shows this Pickle's card.
        case unavailable
    }

    struct Environment {
        var anchor: (_ sessionID: String) -> Anchor
        var makeHostingView: (AnyView) -> NSView
        var makeViewerModel: (PickyReportDocument) -> PickyReportViewerModel
    }

    private let environment: Environment
    private let state: PickyReportSidePanelState
    /// Moves the panel's message into its Pickle's report window.
    var onDetach: ((PickyReportDocument) -> Void)?
    private var panel: PickyHUDPanel?
    private var content: PickyReportSidePanelContent?
    private(set) var presented: PickyReportDocument?

    init(environment: Environment, state: PickyReportSidePanelState? = nil) {
        self.environment = environment
        let state = state ?? .shared
        self.state = state
        state.dismissHandler = { [weak self] in self?.dismissReport() }
    }

    var presentedReportDocumentID: String? { presented?.id }

    func presentReport(_ document: PickyReportDocument) -> Bool {
        guard case let .visible(cardFrame, visibleFrame, dockSide) = environment.anchor(document.sessionID),
              let frame = PickyReportSidePanelLayout.frame(cardFrame: cardFrame, visibleFrame: visibleFrame, dockSide: dockSide)
        else { return false }
        let panel = ensurePanel(showing: document)
        presented = document
        state.setPresented(document)
        if panel.frame.integral != frame.integral {
            panel.setFrame(frame, display: true)
        }
        panel.orderFrontRegardless()
        panel.makeKey()
        panel.invalidateShadow()
        return true
    }

    func dismissReport() {
        guard presented != nil || panel?.isVisible == true else { return }
        presented = nil
        state.setPresented(nil)
        panel?.orderOut(nil)
    }

    /// Re-anchors the panel after the HUD card moved, resized, hid, or changed.
    func refreshPlacement() {
        guard let presented, let panel else { return }
        switch environment.anchor(presented.sessionID) {
        case .unavailable:
            dismissReport()
        case .hidden:
            if panel.isVisible { panel.orderOut(nil) }
        case let .visible(cardFrame, visibleFrame, dockSide):
            guard let frame = PickyReportSidePanelLayout.frame(
                cardFrame: cardFrame,
                visibleFrame: visibleFrame,
                dockSide: dockSide
            ) else {
                // The card no longer leaves room beside it; the report stays
                // reachable from the bubble or Cmd+R as a window.
                dismissReport()
                return
            }
            if panel.frame.integral != frame.integral {
                panel.setFrame(frame, display: true)
                panel.invalidateShadow()
            }
            if !panel.isVisible { panel.orderFrontRegardless() }
        }
    }

    func tearDown() {
        dismissReport()
        panel?.contentView = nil
        panel = nil
        content = nil
    }

    private func ensurePanel(showing document: PickyReportDocument) -> PickyHUDPanel {
        if let panel, let content {
            content.show(document)
            return panel
        }
        let content = PickyReportSidePanelContent(
            document: document,
            viewer: environment.makeViewerModel(document)
        )
        let panel = PickyHUDPanel(
            contentRect: NSRect(x: 0, y: 0, width: PickyReportSidePanelLayout.preferredWidth, height: 400),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        // Same level as the HUD so the panel reads as part of it.
        panel.level = NSWindow.Level(rawValue: 19)
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.hidesOnDeactivate = false
        panel.isExcludedFromWindowsMenu = true
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
        panel.ownsEntireFrameForPointer = true
        let root = PickyReportSidePanelRootView(
            content: content,
            onDetach: { [weak self] in self?.detach() },
            onClose: { [weak self] in self?.dismissReport() }
        )
        let hostingView = environment.makeHostingView(AnyView(root))
        hostingView.frame = NSRect(origin: .zero, size: panel.frame.size)
        hostingView.autoresizingMask = [.width, .height]
        panel.contentView = hostingView
        self.panel = panel
        self.content = content
        return panel
    }

    private func detach() {
        guard let presented else { return }
        dismissReport()
        onDetach?(presented)
    }
}

/// The message the side panel currently shows.
@MainActor
final class PickyReportSidePanelContent: ObservableObject {
    @Published private(set) var document: PickyReportDocument
    let viewer: PickyReportViewerModel

    init(document: PickyReportDocument, viewer: PickyReportViewerModel) {
        self.document = document
        self.viewer = viewer
    }

    func show(_ document: PickyReportDocument) {
        self.document = document
        viewer.update(title: document.tabTitle, fileURL: document.fileURL, markdown: document.markdown)
    }
}

struct PickyReportSidePanelRootView: View {
    @ObservedObject var content: PickyReportSidePanelContent
    let onDetach: () -> Void
    let onClose: () -> Void

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: DS.CornerRadius.panel, style: .continuous)
        PickyReportViewerWindowView(
            model: content.viewer,
            chrome: .sidePanel(PickyReportSidePanelChrome(
                title: content.document.title,
                onDetach: onDetach,
                onClose: onClose
            ))
        )
        .background(DS.Colors.surface1)
        .clipShape(shape)
        .overlay(shape.stroke(DS.Colors.borderSubtle, lineWidth: 0.8))
    }
}

/// "패널에서 보는 중" above the bubble whose message the side panel shows.
/// Only this leaf observes the panel state, so opening or closing the panel
/// does not re-render the bubbles themselves.
struct PickyReportSidePanelMarker: View {
    let sessionID: String
    let messageID: String
    @ObservedObject var state: PickyReportSidePanelState = .shared
    @Environment(\.pickyReportPanelSide) private var panelSide

    var body: some View {
        if state.isPresenting(sessionID: sessionID, messageID: messageID) {
            HStack(spacing: 4) {
                Image(systemName: PickyReportOpenSymbol.name(for: panelSide ?? .left))
                Text(L10n.t("hud.report.sidePanel.marker"))
            }
            .pickyFont(size: 11, weight: .semibold)
            .foregroundStyle(DS.Colors.accentText)
            .padding(.horizontal, 8)
            .frame(height: 20)
            .background(Capsule().fill(DS.Colors.accentSubtle))
            .accessibilityElement(children: .combine)
        }
    }
}
