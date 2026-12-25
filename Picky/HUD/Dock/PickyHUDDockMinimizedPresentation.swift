import CoreGraphics
import SwiftUI

/// Keeps the expanded rail's footprint while replacing its interactive subtree with one restore control.
/// This leaves the display-local NSPanel anchored at the same handle in either orientation.
struct PickyHUDDockMinimizedPresentation<ExpandedRail: View>: View {
    let isLoading: Bool
    let isMinimized: Bool
    let dockSide: PickyHUDDockSide
    let metrics: PickyHUDDockMetrics
    let projection: PickyDockProjection
    let activeSessionIDs: Set<String>
    let availableRailLength: CGFloat
    let activeSessionID: String?
    var unreadCount: Int = 0
    let onRestore: () -> Void
    var onDragChanged: (CGPoint) -> Void = { _ in }
    var onDragEnded: () -> Void = {}
    @ViewBuilder var expandedRail: () -> ExpandedRail
    @Environment(\.pickyDockAlarm) private var dockAlarm
    @Environment(\.pickyDockMail) private var dockMail
    @Environment(\.pickyDockMeeting) private var dockMeeting
    @Environment(\.pickyDockShortcutPause) private var dockShortcutPause

    @ViewBuilder var body: some View {
        if !isLoading {
            Group {
            if isMinimized {
                let size = PickyHUDDockMinimizedGeometry.railSize(
                    projection: projection, activeSessionIDs: activeSessionIDs,
                    dockSide: dockSide, metrics: metrics,
                    availableRailLength: availableRailLength, hasAlarm: dockAlarm != nil, hasMail: dockMail != nil,
                    hasMeeting: dockMeeting != nil, meetingNeedsDetailLine: dockMeeting?.needsDetailLine ?? false,
                    hasShortcutPause: dockShortcutPause != nil
                )
                let origin = PickyHUDPlacement.minimizedButtonOrigin(
                    dockSide: dockSide, metrics: metrics, railSize: size
                )
                Color.clear
                    .frame(width: size.width, height: size.height)
                    .allowsHitTesting(false)
                    .overlay(alignment: .topLeading) {
                        PickyHUDDockMinimizedButton(onRestore: onRestore, unreadCount: unreadCount,
                            onDragChanged: onDragChanged, onDragEnded: onDragEnded)
                            .background(PickyHUDVisibleChromeFrameReporter())
                            .offset(x: origin.x, y: origin.y)
                    }
            } else {
                // Each rail reports its animated visible shell, never the
                // reserved width/height used to keep icons and cards anchored.
                expandedRail()
            }
            }
            .zIndex(10)
            .transaction(value: activeSessionID) { transaction in
                transaction.animation = nil
            }
        }
    }
}

/// An open request restores its target display before the pending card is resolved.
enum PickyHUDDockOpenRequestEffect: Equatable {
    case open(String)
    case close(String)
}

@MainActor
enum PickyHUDDockOpenRequestPolicy {
    static func apply(
        _ request: PickyHUDOpenSessionRequest?,
        displayID: CGDirectDisplayID?,
        openedSessionID: String?,
        placement: PickyHUDPlacement
    ) -> PickyHUDDockOpenRequestEffect? {
        guard let request else { return nil }
        if let target = request.targetDisplayID, target != displayID { return nil }
        switch request.action {
        case .open:
            placement.isMinimized = false
            return .open(request.sessionID)
        case .close:
            guard openedSessionID == request.sessionID else { return nil }
            return .close(request.sessionID)
        }
    }
}

@MainActor
enum PickyHUDDockMinimizedGeometry {
    static func railSize(
        projection: PickyDockProjection,
        activeSessionIDs: Set<String>,
        dockSide: PickyHUDDockSide,
        metrics: PickyHUDDockMetrics,
        availableRailLength: CGFloat,
        fontScale: CGFloat = PickyAppFontScaleStore.staticCGScale,
        hasAlarm: Bool = false,
        hasMail: Bool = false,
        hasMeeting: Bool = false,
        meetingNeedsDetailLine: Bool = false,
        hasShortcutPause: Bool = false
    ) -> CGSize {
        let contentLength = PickyHUDDockRailLayoutPolicy.contentLength(
            projection: projection, activeSessionIDs: activeSessionIDs,
            dockSide: dockSide, metrics: metrics, fontScale: fontScale, hasAlarm: hasAlarm, hasMail: hasMail,
            hasMeeting: hasMeeting, meetingNeedsDetailLine: meetingNeedsDetailLine, hasShortcutPause: hasShortcutPause
        )
        let length = PickyHUDDockOverflowPolicy.layout(
            contentLength: contentLength, availableLength: availableRailLength,
            fixedChromeLength: PickyHUDDockRailLayoutPolicy.fixedChromeLength(
                dockSide: dockSide, metrics: metrics, hasDockAddUtility: !projection.items.isEmpty,
                fontScale: fontScale, hasAlarm: hasAlarm, hasMail: hasMail, hasMeeting: hasMeeting,
                meetingNeedsDetailLine: meetingNeedsDetailLine, hasShortcutPause: hasShortcutPause
            )
        ).railLength
        let cross = PickyHUDDockRailLayoutPolicy.crossSize(dockSide: dockSide, metrics: metrics, fontScale: fontScale)
        return dockSide.orientation == .horizontal
            ? CGSize(width: length, height: cross)
            : CGSize(width: cross, height: length)
    }
}
