//
//  PickyHUDDockDragMotion.swift
//  Picky
//
//  Where the cursor is during a dock drag, and the two views that follow it.
//

import SwiftUI

/// Cursor translation of the drag in flight. The rail writes it on every
/// mouse event and never reads it in its body: only the floating row and the
/// dragged group block do, so a mouse move redraws those and not the dock.
/// Keeping it in rail `@State` re-evaluated every row on every event
/// (2026-11 dock drag case in `docs/perf-profiling.md`).
@MainActor
@Observable
final class PickyHUDDockDragMotion {
    var sessionTranslation: CGSize = .zero
    var groupTranslation: CGSize = .zero
    /// How far an overflowing list is scrolled along its primary axis. Drop
    /// geometry and autoscroll read it; no view draws from it, so a scroll
    /// frame does not evaluate the rail.
    @ObservationIgnored var listScrollOffset: CGFloat = 0
}

/// The dragged Pickle, floating above the rail at the cursor. `row` is built
/// by the rail and stays the same value between mouse events, so following
/// the cursor moves it without evaluating its body again.
struct PickyHUDDockFloatingDragLayer<Row: View>: View {
    let motion: PickyHUDDockDragMotion
    /// Full center of the row when it was picked up, in rail coordinates.
    let startCenter: CGPoint?
    /// Primary-axis center to fall back on when `startCenter` is missing.
    let fallbackAxisCenter: CGFloat
    let orientation: PickyHUDDockOrientation
    let rowHeight: CGFloat
    /// Text of the pull-out badge above the row; nil while it is not armed.
    let pullOutLabel: String?
    let row: Row

    init(
        motion: PickyHUDDockDragMotion,
        startCenter: CGPoint?,
        fallbackAxisCenter: CGFloat,
        orientation: PickyHUDDockOrientation,
        rowHeight: CGFloat,
        pullOutLabel: String?,
        @ViewBuilder row: () -> Row
    ) {
        self.motion = motion
        self.startCenter = startCenter
        self.fallbackAxisCenter = fallbackAxisCenter
        self.orientation = orientation
        self.rowHeight = rowHeight
        self.pullOutLabel = pullOutLabel
        self.row = row()
    }

    var body: some View {
        // Read here, not inside the geometry closure, so this view is the one
        // that follows the cursor.
        let translation = motion.sessionTranslation
        let _ = PickyPerf.event("dock_drag_layer_body")
        GeometryReader { geo in
            let center = center(in: geo.size, translation: translation)
            row.position(center)
            if let pullOutLabel {
                PickyHUDDockPullOutBadge(text: pullOutLabel)
                    .position(x: center.x, y: center.y - (rowHeight / 2 + 14))
            }
        }
        .allowsHitTesting(false)
    }

    private func center(in overlaySize: CGSize, translation: CGSize) -> CGPoint {
        let fallback = CGPoint(
            x: orientation == .vertical ? overlaySize.width / 2 : fallbackAxisCenter,
            y: orientation == .vertical ? fallbackAxisCenter : overlaySize.height / 2
        )
        return PickyHUDDockDragGeometry.floatingIconCenter(
            dragStartCenter: startCenter ?? fallback,
            translation: translation
        )
    }
}

/// Keeps a dragged group block under the cursor. Only the block being dragged
/// reads the translation, so the other groups do not follow mouse events.
struct PickyHUDDockGroupDragOffset: ViewModifier {
    let motion: PickyHUDDockDragMotion
    let isDragging: Bool
    let dragStartCenter: CGFloat
    let orientation: PickyHUDDockOrientation

    func body(content: Content) -> some View {
        let translation = isDragging ? motion.groupTranslation : .zero
        let _ = isDragging ? PickyPerf.event("dock_group_drag_offset_body") : ()
        let isDragging = isDragging
        let dragStartCenter = dragStartCenter
        let orientation = orientation
        content.visualEffect { content, geometry in
            // Keep the dragged block under the cursor even after the
            // preview reorders it to a new home in the same layout pass.
            let frame = geometry.frame(in: .named(PickyHUDDockRailCoordinateSpace))
            let currentHomeCenter = orientation == .horizontal ? frame.midX : frame.midY
            let offset = isDragging
                ? PickyHUDDockDragGeometry.cursorLockedOffset(
                    translation: translation,
                    dragStartCenter: dragStartCenter,
                    currentHomeCenter: currentHomeCenter,
                    orientation: orientation
                )
                : .zero
            return content.offset(x: offset.width, y: offset.height)
        }
    }
}
