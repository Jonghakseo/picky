//
//  PickyMeetingCardPanelController.swift
//  Picky
//
//  The panel that shows the meeting card beside the dock (docs/meeting-mode-implementation.md, unit S4). It is a
//  HUD-level surface like the report side panel: same window level, hides with the dock, and follows it. Unlike a
//  conversation card it never takes focus: a recording is going on in another app, and the card is only there to
//  look at. Closing the panel does not stop anything; the recording belongs to the app, not to this window.
//

import AppKit
import Combine
import SwiftUI

/// Where the card goes: next to the dock's visible chrome, on the side facing the screen.
enum PickyMeetingCardPanelLayout {
    /// Transparent room around the card for its shadow and the close button's overhang.
    static let inset: CGFloat = 16
    static let gap: CGFloat = 10
    static let screenMargin: CGFloat = 12

    /// `chrome` is the union of the dock's visible chrome in AppKit screen coordinates. `panelSize` includes the inset.
    static func frame(chrome: CGRect, visibleFrame: CGRect, dockSide: PickyHUDDockSide, panelSize: CGSize) -> CGRect {
        let card = CGSize(width: panelSize.width - inset * 2, height: panelSize.height - inset * 2)
        var origin: CGPoint
        switch dockSide {
        case .right: origin = CGPoint(x: chrome.minX - gap - card.width, y: chrome.maxY - card.height)
        case .left: origin = CGPoint(x: chrome.maxX + gap, y: chrome.maxY - card.height)
        case .top: origin = CGPoint(x: chrome.midX - card.width / 2, y: chrome.minY - gap - card.height)
        case .bottom: origin = CGPoint(x: chrome.midX - card.width / 2, y: chrome.maxY + gap)
        }
        origin.x = max(visibleFrame.minX + screenMargin, min(origin.x, visibleFrame.maxX - screenMargin - card.width))
        origin.y = max(visibleFrame.minY + screenMargin, min(origin.y, visibleFrame.maxY - screenMargin - card.height))
        return CGRect(origin: origin, size: card).insetBy(dx: -inset, dy: -inset)
    }
}

/// What the panel's SwiftUI root draws. The meeting controller sets both.
@MainActor
final class PickyMeetingCardPanelModel: ObservableObject {
    @Published var presentation: PickyMeetingCardPresentation?
    var callbacks = PickyMeetingCardCallbacks()
}

private struct PickyMeetingCardPanelRoot: View {
    @ObservedObject var model: PickyMeetingCardPanelModel
    let onSize: (CGSize) -> Void
    let onHover: (Bool) -> Void
    let onClose: () -> Void

    var body: some View {
        Group {
            if let presentation = model.presentation {
                PickyMeetingCardView(presentation: presentation, callbacks: model.callbacks)
                    .shadow(color: Color.black.opacity(PickyHUDNoticeMetrics.shadowOpacity), radius: PickyHUDNoticeMetrics.shadowRadius, y: PickyHUDNoticeMetrics.shadowYOffset)
                    .overlay(alignment: .topTrailing) { closeButton }
                    .onHover(perform: onHover)
            }
        }
        .padding(PickyMeetingCardPanelLayout.inset)
        .fixedSize(horizontal: false, vertical: true)
        .onGeometryChange(for: CGSize.self, of: \.size, action: onSize)
    }

    private var closeButton: some View {
        Button(action: onClose) {
            Image(systemName: "xmark")
                .font(.system(size: 8.5, weight: .bold)) // design-token-exception: close glyph smaller than any text role.
                .foregroundStyle(DS.Colors.textSecondary)
                .frame(width: 18, height: 18)
                .background(Circle().fill(DS.Colors.surface3))
                .overlay(Circle().stroke(DS.Colors.borderSubtle, lineWidth: 1))
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .offset(x: 6, y: -6)
        .accessibilityLabel(L10n.t("common.close"))
        .hoverAffordance()
    }
}

@MainActor
final class PickyMeetingCardPanelController {
    /// The dock's visible chrome on one display, as AppKit screen rects.
    struct Anchor: Equatable {
        var chrome: CGRect
        var visibleFrame: CGRect
        var dockSide: PickyHUDDockSide
    }

    /// The dock chrome on the card's display.
    enum AnchorLookup: Equatable {
        case shown(Anchor)
        /// The dock is hidden or minimized there: the card waits, hidden, and comes back with the dock.
        case hidden
        /// The display went away: the card moves to another one.
        case disconnected
    }

    struct Environment {
        /// The display a newly opened card belongs to. Nil while no dock is on screen.
        var openingDisplay: () -> CGDirectDisplayID?
        var anchor: (CGDirectDisplayID) -> AnchorLookup
        var makeHostingView: (AnyView) -> NSView
        /// Fires when the docks were hidden, shown, or minimized.
        var dockVisibilityChanges: AnyPublisher<Void, Never>
        /// The display whose card is under the pointer, or nil, so that display's dock can stay expanded.
        var hoverChanged: (CGDirectDisplayID?) -> Void = { _ in }
        /// Never takes the keyboard: the card must not take focus from the meeting app.
        var windowing = PickyPanelWindowing.withoutFocus
    }

    let model = PickyMeetingCardPanelModel()
    /// The user closed the panel with its x or Cmd+W.
    var onClose: (() -> Void)?
    private let environment: Environment
    private var windowing: PickyPanelWindowing { environment.windowing }
    private(set) var panel: PickyHUDPanel?
    /// One rebuild for each time the user asks for the card. Placement also runs every second of a recording and with every dock
    /// change, and must not replace the window again and again when a new one is off the active Space too.
    private var mayRebuildPanel = false
    private var lastPlacementLog: String?
    private var contentSize = CGSize(width: PickyHUDDockLayout.detailWidth + PickyMeetingCardPanelLayout.inset * 2, height: 320)
    private(set) var isPresented = false
    /// The display the card was opened on. Like a Pickle's conversation card it stays there until it closes, is opened
    /// from another display's dock, or its display goes away.
    private(set) var displayID: CGDirectDisplayID?
    private var isHovered = false

    private var cancellables: Set<AnyCancellable> = []

    init(environment: Environment) {
        self.environment = environment
        // Follow the dock: it moves, resizes, grows a row, and hides without telling the card.
        let center = NotificationCenter.default
        Publishers.MergeMany([
            center.publisher(for: PickyHUDPanel.chromeDidChange),
            center.publisher(for: NSWindow.didMoveNotification),
            center.publisher(for: NSWindow.didResizeNotification),
        ])
        .filter { $0.object is PickyHUDPanel }
        .map { _ in }
        .merge(with: environment.dockVisibilityChanges)
        .receive(on: DispatchQueue.main)
        .sink { [weak self] in self?.refreshPlacement() }
        .store(in: &cancellables)
    }

    var isVisible: Bool { panel.map(windowing.isVisible) ?? false }

    /// The card's visible rect (without the panel's transparent inset) and its screen's visible frame; nil while the card is not on
    /// screen. The hand-off sheet opens beside it.
    var screenAnchor: (card: CGRect, visibleFrame: CGRect)? {
        guard let panel, windowing.isVisible(panel), let screen = panel.screen else { return nil }
        return (panel.frame.insetBy(dx: PickyMeetingCardPanelLayout.inset, dy: PickyMeetingCardPanelLayout.inset), screen.visibleFrame)
    }

    /// True when `screenPoint` is over the card's visible chrome, for ink capture.
    func contains(_ screenPoint: CGPoint) -> Bool {
        guard let panel, windowing.isVisible(panel) else { return false }
        return panel.frame.insetBy(dx: PickyMeetingCardPanelLayout.inset - 2, dy: PickyMeetingCardPanelLayout.inset - 2).contains(screenPoint)
    }

    func present() {
        isPresented = true
        displayID = environment.openingDisplay()
        _ = ensurePanel()
        showForUser()
    }

    /// Moves an open card to the display the user is opening it from. False when it is already there, so the caller
    /// treats the open request as a toggle, the way a Pickle's dock row closes its own open card.
    func moveToOpeningDisplay() -> Bool {
        guard isPresented, let target = environment.openingDisplay(), target != displayID else { return false }
        displayID = target
        reportHover()
        showForUser()
        return true
    }

    /// Shows an open card again when it is not on the Space the user is looking at. False when the user can see it, and when showing
    /// it again did not bring it there, so that the dock row can always close the card.
    @discardableResult
    func showAgainIfUnseen() -> Bool {
        guard isPresented, !isSeen else { return false }
        showForUser()
        return isSeen
    }

    private var isSeen: Bool { panel.map { windowing.isVisible($0) && windowing.isOnActiveSpace($0) } ?? false }

    private func showForUser() {
        mayRebuildPanel = true
        lastPlacementLog = nil
        place(ordersFront: true)
        // Unused when the card was on the active Space or is waiting for a hidden dock: a later placement is not the user asking.
        mayRebuildPanel = false
    }

    /// Logs what the user did with the card and where the card is, without the meeting's id or title.
    func logEvent(_ event: String) {
        let dock = switch displayID.map(environment.anchor) {
        case .shown?: "shown"
        case .hidden?: "hidden"
        case .disconnected?: "disconnected"
        case nil: "none"
        }
        windowing.log("meeting card \(event) | presented=\(isPresented) dock=\(dock) \(windowing.describe(panel))")
    }

    /// Placement repeats, so a line equal to the last one is dropped.
    private func logPlacement(_ event: String) {
        guard event != lastPlacementLog else { return }
        lastPlacementLog = event
        logEvent(event)
    }

    func dismiss() {
        if isPresented { logEvent("closing") }
        isPresented = false
        displayID = nil
        if let panel { windowing.orderOut(panel) }
        setHovered(false)
    }

    /// Re-anchors after the dock moved, resized, hid, or the card's own height changed.
    func refreshPlacement() { place(ordersFront: false) }

    /// `ordersFront` orders in a panel that already counts as visible, for a card the user asked to see.
    private func place(ordersFront: Bool) {
        guard isPresented else { return }
        let panel = ensurePanel()
        var lookup = displayID.map(environment.anchor) ?? .disconnected
        if lookup == .disconnected, let next = environment.openingDisplay() {
            displayID = next
            reportHover()
            lookup = environment.anchor(next)
        }
        guard model.presentation != nil, case let .shown(anchor) = lookup else {
            if windowing.isVisible(panel) { windowing.orderOut(panel) }
            setHovered(false)
            logPlacement("waiting hidden")
            return
        }
        let frame = PickyMeetingCardPanelLayout.frame(
            chrome: anchor.chrome, visibleFrame: anchor.visibleFrame, dockSide: anchor.dockSide, panelSize: contentSize
        )
        if panel.frame.integral != frame.integral {
            panel.setFrame(frame, display: true)
            PickyHUDNoticePanelsController.claimOnlyVisibleChrome(of: panel, inset: 4)
        }
        guard ordersFront || !windowing.isVisible(panel) else { return }
        let rebuilt = windowing.show(panel, rebuild: mayRebuildPanel ? { self.rebuildPanel() } : nil)
        logPlacement("shown rebuilt=\(rebuilt)")
    }

    private func rebuildPanel() -> PickyHUDPanel {
        mayRebuildPanel = false
        let panel = makePanel()
        PickyHUDNoticePanelsController.claimOnlyVisibleChrome(of: panel, inset: 4)
        return panel
    }

    private func ensurePanel() -> PickyHUDPanel {
        if let panel { return panel }
        let panel = makePanel()
        let root = PickyMeetingCardPanelRoot(
            model: model,
            onSize: { [weak self] size in
                guard let self, size.width > 0, size.height > 0, size != contentSize else { return }
                contentSize = size
                refreshPlacement()
            },
            onHover: { [weak self] hovering in self?.setHovered(hovering) },
            onClose: { [weak self] in self?.onClose?() }
        )
        let hostingView = environment.makeHostingView(AnyView(root))
        hostingView.frame = NSRect(origin: .zero, size: contentSize)
        hostingView.autoresizingMask = [.width, .height]
        panel.contentView = hostingView
        return panel
    }

    /// An empty panel, which becomes the controller's panel.
    private func makePanel() -> PickyHUDPanel {
        let panel = PickyHUDPanel(
            contentRect: NSRect(origin: .zero, size: contentSize),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        // Same level as the HUD so the card reads as part of it.
        panel.level = NSWindow.Level(rawValue: 19)
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = false
        panel.hidesOnDeactivate = false
        panel.isExcludedFromWindowsMenu = true
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
        panel.onCloseRequested = { [weak self] in self?.onClose?() }
        self.panel = panel
        return panel
    }

    private func setHovered(_ hovering: Bool) {
        guard isHovered != hovering else { return }
        isHovered = hovering
        reportHover()
    }

    private func reportHover() {
        environment.hoverChanged(isHovered ? displayID : nil)
    }
}
