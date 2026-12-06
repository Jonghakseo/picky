//
//  PickyReportSidePanelController.swift
//  Picky
//
//  Shows a message as a report, the tool calls of an activity block, or the
//  current request's work process, in a panel attached beside the HUD card.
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
        /// Puts the panel on screen and gives it the keyboard.
        var orderFront: (NSWindow) -> Void = { window in
            window.orderFrontRegardless()
            window.makeKey()
        }
        /// Whether the window server put the window on the Space the user is looking at.
        var isOnActiveSpace: (NSWindow) -> Bool = { $0.isOnActiveSpace }
    }

    private let environment: Environment
    private let state: PickyReportSidePanelState
    /// Moves the panel's message into its Pickle's report window.
    var onDetach: ((PickyReportDocument) -> Void)?
    private(set) var panel: PickyHUDPanel?
    private var content: PickyReportSidePanelContent?
    private(set) var presented: PickyReportDocument?
    /// Tool calls on screen instead of a report. One panel shows one of them at a time.
    private(set) var presentedToolCalls: PickyToolCallPanelModel?
    /// The current request's work process instead of a report or tool calls.
    private(set) var presentedWorkProcess: PickyWorkProcessPanelModel?

    private var presentedSessionID: String? {
        presented?.sessionID ?? presentedToolCalls?.sessionID ?? presentedWorkProcess?.sessionID
    }

    init(environment: Environment, state: PickyReportSidePanelState? = nil) {
        self.environment = environment
        let state = state ?? .shared
        self.state = state
        state.dismissHandler = { [weak self] in self?.dismissReport() }
    }

    var presentedReportDocumentID: String? { presented?.id }

    func presentReport(_ document: PickyReportDocument) -> PickyReportSidePanelOutcome {
        guard let frame = placement(for: document.sessionID) else { return outcomeWithoutPanel(document.sessionID) }
        let panel = ensurePanel()
        if content?.viewer == nil { content?.attach(viewer: environment.makeViewerModel(document)) }
        content?.show(document)
        replaceToolCalls(with: nil)
        replaceWorkProcess(with: nil)
        presented = document
        state.setPresented(document)
        reveal(panel, at: frame)
        return .presented
    }

    func presentToolCalls(_ model: PickyToolCallPanelModel) -> PickyReportSidePanelOutcome {
        guard let frame = placement(for: model.sessionID) else { return outcomeWithoutPanel(model.sessionID) }
        let panel = ensurePanel()
        replaceToolCalls(with: model)
        replaceWorkProcess(with: nil)
        content?.show(model)
        presented = nil
        state.setPresented(sessionID: model.sessionID, documentID: model.documentID)
        model.onSelectionChange = { [weak state] documentID in
            state?.setPresented(sessionID: model.sessionID, documentID: documentID)
        }
        reveal(panel, at: frame)
        return .presented
    }

    func presentWorkProcess(_ model: PickyWorkProcessPanelModel) -> PickyReportSidePanelOutcome {
        guard let frame = placement(for: model.sessionID) else { return outcomeWithoutPanel(model.sessionID) }
        let panel = ensurePanel()
        replaceToolCalls(with: nil)
        replaceWorkProcess(with: model)
        content?.show(model)
        presented = nil
        state.setPresented(sessionID: model.sessionID, documentID: model.documentID)
        reveal(panel, at: frame)
        return .presented
    }

    private func placement(for sessionID: String) -> CGRect? {
        guard case let .visible(cardFrame, visibleFrame, dockSide) = environment.anchor(sessionID) else { return nil }
        return PickyReportSidePanelLayout.frame(cardFrame: cardFrame, visibleFrame: visibleFrame, dockSide: dockSide)
    }

    private func outcomeWithoutPanel(_ sessionID: String) -> PickyReportSidePanelOutcome {
        if case .visible = environment.anchor(sessionID) { return .noRoom }
        return .noCard
    }

    /// Stops the reads of the tool calls the panel showed before `model`.
    private func replaceToolCalls(with model: PickyToolCallPanelModel?) {
        if let previous = presentedToolCalls, previous !== model {
            previous.onSelectionChange = nil
            previous.close()
        }
        presentedToolCalls = model
    }

    /// Stops following the session for the work process the panel showed before `model`.
    private func replaceWorkProcess(with model: PickyWorkProcessPanelModel?) {
        if let previous = presentedWorkProcess, previous !== model { previous.close() }
        presentedWorkProcess = model
    }

    private func reveal(_ panel: PickyHUDPanel, at frame: CGRect) {
        show(panel, at: frame)
        // The window server can leave a reused panel out of a full-screen Space
        // that already existed, even though the panel joins all Spaces: it then
        // draws only on a desktop Space while the user looks at the full-screen
        // app (seen 2026-12-01 over full-screen Slack). A new window joins every
        // Space that exists, so the panel is rebuilt around the same content.
        guard !environment.isOnActiveSpace(panel), let content else { return }
        panel.orderOut(nil)
        panel.contentView = nil
        show(makePanel(showing: content), at: frame)
    }

    private func show(_ panel: PickyHUDPanel, at frame: CGRect) {
        if panel.frame.integral != frame.integral {
            panel.setFrame(frame, display: true)
        }
        environment.orderFront(panel)
        panel.invalidateShadow()
    }

    func dismissReport() {
        guard presented != nil || presentedToolCalls != nil || presentedWorkProcess != nil || panel?.isVisible == true else { return }
        presented = nil
        replaceToolCalls(with: nil)
        replaceWorkProcess(with: nil)
        // A hidden panel stops observing the calls it showed.
        content?.clearToolCalls()
        state.setPresented(nil)
        panel?.orderOut(nil)
    }

    /// Re-anchors the panel after the HUD card moved, resized, hid, or changed.
    func refreshPlacement() {
        guard let sessionID = presentedSessionID, let panel else { return }
        switch environment.anchor(sessionID) {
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

    private func ensurePanel() -> PickyHUDPanel {
        if let panel, content != nil {
            return panel
        }
        let content = PickyReportSidePanelContent(document: nil, viewer: nil)
        self.content = content
        return makePanel(showing: content)
    }

    private func makePanel(showing content: PickyReportSidePanelContent) -> PickyHUDPanel {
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
        // Cmd+W reaches PickyHUDPanel.performClose; without this the borderless
        // panel's default close does nothing.
        panel.onCloseRequested = { [weak self] in self?.dismissReport() }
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
        return panel
    }

    private func detach() {
        if let workProcess = presentedWorkProcess {
            let open = workProcess.onOpenHistoryWindow
            dismissReport()
            open?()
            return
        }
        if let toolCalls = presentedToolCalls {
            let open = toolCalls.onOpenHistoryWindow
            dismissReport()
            open?()
            return
        }
        guard let presented else { return }
        dismissReport()
        onDetach?(presented)
    }
}

/// What the side panel currently shows: a message's report, or tool calls.
@MainActor
final class PickyReportSidePanelContent: ObservableObject {
    @Published private(set) var document: PickyReportDocument?
    @Published private(set) var toolCalls: PickyToolCallPanelModel?
    @Published private(set) var workProcess: PickyWorkProcessPanelModel?
    /// Built for the first report the panel shows and kept, so reopening keeps the reader's zoom.
    private(set) var viewer: PickyReportViewerModel?

    init(document: PickyReportDocument?, viewer: PickyReportViewerModel?) {
        self.document = document
        self.viewer = viewer
    }

    func attach(viewer: PickyReportViewerModel) {
        self.viewer = viewer
    }

    func show(_ document: PickyReportDocument) {
        toolCalls = nil
        workProcess = nil
        self.document = document
        viewer?.update(title: document.tabTitle, fileURL: document.fileURL, markdown: document.markdown)
    }

    func show(_ toolCalls: PickyToolCallPanelModel) {
        workProcess = nil
        self.toolCalls = toolCalls
    }

    func show(_ workProcess: PickyWorkProcessPanelModel) {
        toolCalls = nil
        self.workProcess = workProcess
    }

    func clearToolCalls() {
        toolCalls = nil
        workProcess = nil
    }
}

struct PickyReportSidePanelRootView: View {
    @ObservedObject var content: PickyReportSidePanelContent
    let onDetach: () -> Void
    let onClose: () -> Void

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: DS.CornerRadius.panel, style: .continuous)
        Group {
            if let workProcess = content.workProcess {
                PickyWorkProcessPanelView(model: workProcess, onDetach: onDetach, onClose: onClose)
            } else if let toolCalls = content.toolCalls {
                PickyToolCallPanelView(model: toolCalls, onDetach: onDetach, onClose: onClose)
            } else if let viewer = content.viewer, let document = content.document {
                PickyReportViewerWindowView(
                    model: viewer,
                    chrome: .sidePanel(PickyReportSidePanelChrome(
                        title: document.title,
                        onDetach: onDetach,
                        onClose: onClose
                    ))
                )
            }
        }
        .background(DS.Colors.surface1)
        .clipShape(shape)
        .overlay(shape.stroke(DS.Colors.borderSubtle, lineWidth: 0.8))
    }
}
