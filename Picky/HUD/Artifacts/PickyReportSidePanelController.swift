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
    /// What the panel shows, oldest first. A document opened from the one on top
    /// stacks on it; anything opened from outside the panel starts the path again.
    /// Pages under the top keep their models running, so Back returns them as they are now.
    private(set) var path: [PickyReportSidePanelPage] = []

    /// The message on screen, when the top page is a report.
    var presented: PickyReportDocument? {
        if case .report(let document) = path.last { document } else { nil }
    }
    /// Tool calls on screen instead of a report. One panel shows one of them at a time.
    var presentedToolCalls: PickyToolCallPanelModel? {
        if case .toolCalls(let model) = path.last { model } else { nil }
    }
    /// The current request's work process instead of a report or tool calls.
    var presentedWorkProcess: PickyWorkProcessPanelModel? {
        if case .workProcess(let model) = path.last { model } else { nil }
    }
    /// Whether the panel has a page to go back to.
    var canGoBack: Bool { path.count > 1 }
    /// What the panel's headers and Cmd-[ go back with; nil while the path has one page.
    var backAction: PickyReportSidePanelBackAction? { content?.back }

    private var presentedSessionID: String? { path.last?.sessionID }

    init(environment: Environment, state: PickyReportSidePanelState? = nil) {
        self.environment = environment
        let state = state ?? .shared
        self.state = state
        state.dismissHandler = { [weak self] in self?.dismissReport() }
    }

    var presentedReportDocumentID: String? { presented?.id }

    func presentReport(_ document: PickyReportDocument, origin: PickyReportSidePanelOrigin) -> PickyReportSidePanelOutcome {
        present(.report(document), origin: origin)
    }

    func presentToolCalls(_ model: PickyToolCallPanelModel, origin: PickyReportSidePanelOrigin) -> PickyReportSidePanelOutcome {
        present(.toolCalls(model), origin: origin)
    }

    func presentWorkProcess(_ model: PickyWorkProcessPanelModel, origin: PickyReportSidePanelOrigin) -> PickyReportSidePanelOutcome {
        present(.workProcess(model), origin: origin)
    }

    /// Returns to the page under the top one, as it is now. The page left behind stops its reads.
    func goBack() {
        guard canGoBack else { return }
        let left = path.removeLast()
        close(left)
        showPath()
    }

    private func present(_ page: PickyReportSidePanelPage, origin: PickyReportSidePanelOrigin) -> PickyReportSidePanelOutcome {
        guard let frame = placement(for: page.sessionID) else { return outcomeWithoutPanel(page.sessionID) }
        let panel = ensurePanel()
        if case .report(let document) = page, content?.viewer == nil {
            content?.attach(viewer: environment.makeViewerModel(document))
        }
        if origin == .panel, let top = path.last, top.sessionID == page.sessionID, !top.isSame(as: page) {
            path.append(page)
        } else {
            for previous in path where !previous.isSame(as: page) { close(previous) }
            path = [page]
        }
        if case .toolCalls(let model) = page {
            model.onSelectionChange = { [weak self] _ in self?.syncState() }
        }
        showPath()
        reveal(panel, at: frame)
        return .presented
    }

    private func showPath() {
        content?.show(path: path, back: canGoBack ? PickyReportSidePanelBackAction(
            destinationTitle: path[path.count - 2].backTitle,
            perform: { [weak self] in self?.goBack() }
        ) : nil)
        syncState()
    }

    private func syncState() {
        guard let top = path.last else {
            state.setPresented(nil)
            return
        }
        state.setPresented(sessionID: top.sessionID, documentID: top.documentID)
    }

    /// Stops the reads and session updates of a page the panel no longer keeps.
    private func close(_ page: PickyReportSidePanelPage) {
        switch page {
        case .report:
            break
        case .toolCalls(let model):
            model.onSelectionChange = nil
            model.close()
        case .workProcess(let model):
            model.close()
        }
    }

    private func placement(for sessionID: String) -> CGRect? {
        guard case let .visible(cardFrame, visibleFrame, dockSide) = environment.anchor(sessionID) else { return nil }
        return PickyReportSidePanelLayout.frame(cardFrame: cardFrame, visibleFrame: visibleFrame, dockSide: dockSide)
    }

    private func outcomeWithoutPanel(_ sessionID: String) -> PickyReportSidePanelOutcome {
        if case .visible = environment.anchor(sessionID) { return .noRoom }
        return .noCard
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
        guard !path.isEmpty || panel?.isVisible == true else { return }
        let closing = path
        path = []
        closing.forEach(close)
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

/// What the side panel currently shows: its path of reports, tool calls, and work processes.
@MainActor
final class PickyReportSidePanelContent: ObservableObject {
    /// The panel's path, oldest first; the last page is the one on screen.
    @Published private(set) var pages: [PickyReportSidePanelPage] = []
    /// Back to the page under the top one, while there is one.
    @Published private(set) var back: PickyReportSidePanelBackAction?
    /// The last report shown. It stays mounted while the panel is hidden, so reopening keeps the reader in place.
    private(set) var document: PickyReportDocument?
    /// Built for the first report the panel shows and kept, so reopening keeps the reader's zoom.
    private(set) var viewer: PickyReportViewerModel?

    init(document: PickyReportDocument?, viewer: PickyReportViewerModel?) {
        self.document = document
        self.viewer = viewer
        if let document { pages = [.report(document)] }
    }

    func attach(viewer: PickyReportViewerModel) {
        self.viewer = viewer
    }

    /// Shows `document` alone, starting a new path.
    func show(_ document: PickyReportDocument) {
        show(path: [.report(document)], back: nil)
    }

    func show(path: [PickyReportSidePanelPage], back: PickyReportSidePanelBackAction?) {
        if case .report(let document) = path.last {
            self.document = document
            viewer?.update(title: document.tabTitle, fileURL: document.fileURL, markdown: document.markdown)
        }
        self.back = back
        pages = path
    }

    /// Leaves only the last report mounted once the panel hides.
    func clearToolCalls() {
        back = nil
        pages = document.map { [.report($0)] } ?? []
    }
}

struct PickyReportSidePanelRootView: View {
    @ObservedObject var content: PickyReportSidePanelContent
    let onDetach: () -> Void
    let onClose: () -> Void

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: DS.CornerRadius.panel, style: .continuous)
        let pages = content.pages
        // Pages under the top stay mounted, hidden and disabled, so Back returns
        // them with their scroll position and unfolded rows. The one report viewer
        // is drawn only on top.
        ZStack {
            ForEach(Array(pages.enumerated()), id: \.element.viewID) { index, page in
                let isTop = index == pages.count - 1
                if isTop || !page.isReport {
                    pageView(page)
                        .opacity(isTop ? 1 : 0)
                        .allowsHitTesting(isTop)
                        .disabled(!isTop)
                        .accessibilityHidden(!isTop)
                        .environment(\.pickyReportSidePanelBack, isTop ? content.back : nil)
                }
            }
        }
        .background(backShortcut)
        .background(DS.Colors.surface1)
        .clipShape(shape)
        .overlay(shape.stroke(DS.Colors.borderSubtle, lineWidth: 0.8))
    }

    @ViewBuilder private func pageView(_ page: PickyReportSidePanelPage) -> some View {
        switch page {
        case .workProcess(let workProcess):
            PickyWorkProcessPanelView(model: workProcess, onDetach: onDetach, onClose: onClose)
        case .toolCalls(let toolCalls):
            PickyToolCallPanelView(model: toolCalls, onDetach: onDetach, onClose: onClose)
        case .report(let document):
            if let viewer = content.viewer {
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
    }

    /// Cmd-[ goes back, as in Safari and Finder. Hidden, so it takes no room.
    @ViewBuilder private var backShortcut: some View {
        if let back = content.back {
            Button(L10n.t("hud.report.sidePanel.back"), action: back.perform)
                .keyboardShortcut("[", modifiers: .command)
                .opacity(0)
                .frame(width: 0, height: 0)
                .accessibilityHidden(true)
        }
    }
}
