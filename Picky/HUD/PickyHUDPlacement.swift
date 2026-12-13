//
//  PickyHUDPlacement.swift
//  Picky
//
//  Per-panel reactive placement state shared between PickyHUDOverlayManager and the
//  SwiftUI HUD view. Exposes the max card height and horizontal dock side so the
//  HUD adapts to wherever the user has dragged or reset the dock.
//

import Combine
import Foundation
import SwiftUI

@MainActor
final class PickyHUDPlacement: ObservableObject {
    /// Largest height the conversation card may take before its internal ScrollView
    /// (`PickyConversationListView`) starts handling overflow. Computed by the overlay
    /// manager from `dockTopAnchoredPointAlignedMaxPanelHeight - dockShadowVerticalPadding`,
    /// optionally clamped by the visible-frame breathing-room cap. Updated whenever
    /// the user drags the dock anchor or the screen configuration changes.
    @Published var availableCardMaxHeight: CGFloat
    /// Horizontal edge where the dock is anchored. Updated immediately when the user
    /// drags across the screen midpoint or resets the handle so SwiftUI can mirror
    /// the card/dock order without rebuilding the hosting view.
    @Published var dockSide: PickyHUDDockSide
    /// Transient display-local dock presentation; never written to Settings.
    @Published var isMinimized = false {
        didSet {
            guard oldValue != isMinimized else { return }
            dockInputGeneration &+= 1
        }
    }
    /// Re-report input bounds even when restore/minimize coalesce into the
    /// same rendered button. The panel clears its bounds on every minimize.
    @Published private(set) var dockInputGeneration: UInt64 = 0
    /// S/M/L size preset for the dock rail. The overlay manager updates this from
    /// Settings without rebuilding the hosting view, preserving HUD hover/open state.
    @Published var dockSizePreset: PickyHUDDockSizePreset
    @Published var dockGroupCollapseOverrides: [String: Bool]
    /// The user pinned this display's vertical dock open with its ribbon.
    @Published var isDockExpansionPinned: Bool
    /// User-resized card size for this display. Nil means the card uses the
    /// built-in default width and stable default height.
    @Published var cardSize: PickyHUDCardSize?
    /// Transparent panel width required for the current dock side, dock size,
    /// session count, and card width. The overlay manager keeps this in sync so
    /// SwiftUI lays out to the same width AppKit applies to the NSPanel.
    @Published var panelWidth: CGFloat
    /// Primary-axis length the dock rail may use on this display after screen
    /// margins, HUD shadow bleed, and the current dock anchor are accounted
    /// for. Vertical rails consume this as height; horizontal rails as width.
    @Published var availableDockRailLength: CGFloat
    /// Side the report panel opens on beside this display's card, or nil when
    /// there is no card or no room. Drives the bubble's open-report icon.
    @Published var reportPanelSide: PickyReportSidePanelSide?

    /// Top-left of the 32pt restore button within the expanded rail's bounds.
    /// Both orientations keep its center on the existing leading/top drag handle.
    static func minimizedButtonOrigin(
        dockSide: PickyHUDDockSide,
        metrics: PickyHUDDockMetrics,
        railSize: CGSize,
        fontScale: CGFloat = PickyAppFontScaleStore.staticCGScale
    ) -> CGPoint {
        let halfButton: CGFloat = 16
        let halfHandle = metrics.handleInset / 2
        switch dockSide.orientation {
        case .vertical:
            let iconCenter = dockSide == .left
                ? metrics.iconColumnWidth / 2
                : railSize.width - metrics.iconColumnWidth / 2
            // The S lane is narrower than the button, which then stays flush
            // with the rail's edge instead of hanging over it.
            let x = min(max(iconCenter - halfButton, 0), max(0, railSize.width - halfButton * 2))
            return CGPoint(x: x, y: halfHandle - halfButton)
        case .horizontal:
            let halfCell = metrics.horizontalCompactCellSide(fontScale: fontScale) / 2
            let iconCenter = dockSide == .top ? halfCell : railSize.height - halfCell
            return CGPoint(x: metrics.horizontalCompactHandleWidth / 2 - halfButton,
                           y: iconCenter - halfButton)
        }
    }

    var cardWidth: CGFloat { cardSize?.width ?? PickyHUDCardSize.defaultWidth }
    var fixedCardHeight: CGFloat? { cardSize?.height }

    /// Default fallback used while the placement hasn't been hydrated yet (e.g. during
    /// the brief window between panel creation and the first `syncPanelsForCurrentScreens`
    /// pass on launch). Matches the historical fixed cap so first-frame layout matches
    /// the prior behavior.
    nonisolated static let defaultAvailableCardMaxHeight: CGFloat = 1080

    init(
        availableCardMaxHeight: CGFloat = PickyHUDPlacement.defaultAvailableCardMaxHeight,
        dockSide: PickyHUDDockSide = .right,
        dockSizePreset: PickyHUDDockSizePreset = .medium,
        dockGroupCollapseOverrides: [String: Bool] = [:],
        isDockExpansionPinned: Bool = false,
        cardSize: PickyHUDCardSize? = nil,
        panelWidth: CGFloat = PickyHUDDockLayout.panelWidth,
        availableDockRailLength: CGFloat = PickyHUDPlacement.defaultAvailableCardMaxHeight
    ) {
        self.availableCardMaxHeight = availableCardMaxHeight
        self.dockSide = dockSide
        self.dockSizePreset = dockSizePreset
        self.dockGroupCollapseOverrides = dockGroupCollapseOverrides
        self.isDockExpansionPinned = isDockExpansionPinned
        self.cardSize = cardSize
        self.panelWidth = panelWidth
        self.availableDockRailLength = availableDockRailLength
    }
}
