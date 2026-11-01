//
//  PickyDeviceControlMascotPlacement.swift
//  Picky
//
//  Where the mascot goes for a device control step (plan section 5). Pure: every rectangle is in
//  AX global coordinates (origin at the top-left of the primary display), so the rules are
//  testable without a window server. A window is never raised, so a target another window
//  covers is shown at the nearest uncovered point of its own window instead.
//

import CoreGraphics

enum PickyDeviceControlMascotPlacement {
    enum Anchor: Equatable {
        /// The element is visible: ring it, and rest the mascot at its guide buddy anchor.
        case element(CGRect)
        /// The element is covered or there is none (`key`, `menu`): go to this point of the window, with no ring.
        case windowPoint(CGPoint)
    }

    /// Distance between samples along the window's edges.
    static let edgeSpacing: CGFloat = 24
    /// Fractions of the window's width and height sampled inside it.
    private static let interiorFractions: [CGFloat] = [0.1, 0.3, 0.5, 0.7, 0.9]

    /// - Parameters:
    ///   - element: the element an input step acts on; nil for `key` and `menu`.
    ///   - window: the target window's frame.
    ///   - occluders: frames of the normal windows stacked above the target window.
    ///   - displays: frames of the displays.
    /// - Returns: nil when there is nowhere visible to go (window covered, off screen, or unknown).
    static func anchor(element: CGRect?, window: CGRect?, occluders: [CGRect], displays: [CGRect]) -> Anchor? {
        func isVisible(_ point: CGPoint) -> Bool {
            displays.contains { $0.contains(point) } && !occluders.contains { $0.contains(point) }
        }
        let window = window.flatMap { $0.isNull || $0.isEmpty ? nil : $0 }
        let reference: CGPoint
        var topCenter: CGPoint?
        if let element, !element.isNull, !element.isEmpty {
            let center = CGPoint(x: element.midX, y: element.midY)
            if window?.contains(center) ?? true, isVisible(center) { return .element(element) }
            reference = center
        } else if let window {
            let point = CGPoint(x: window.midX, y: window.minY)
            topCenter = point
            reference = point
        } else {
            return nil
        }
        guard let window else { return nil }

        var candidates = topCenter.map { [$0] } ?? []
        candidates.append(contentsOf: samples(in: window))
        let best = candidates
            .filter(isVisible)
            .min { distance($0, reference) < distance($1, reference) }
        return best.map(Anchor.windowPoint)
    }

    /// How much farther than the guide buddy anchor the mascot waits between two runs, diagonally away from the
    /// element (design 8.12). At the buddy anchor it sat on the control right below and to the right, often the
    /// next target.
    static let waitingOffset: CGFloat = 20

    /// Where the mascot waits after acting on `element` until the caller's next run. Global AppKit coordinates
    /// (y up), like the buddy anchor it extends; kept on the display.
    static func waitingAnchor(forAppKitElement element: CGRect, in display: CGRect) -> CGPoint {
        let buddy = PickyGuideTargetGeometry.buddyAnchor(for: element, in: display)
        return CGPoint(
            x: min(max(buddy.x + waitingOffset, display.minX), display.maxX - 1),
            y: min(max(buddy.y - waitingOffset, display.minY), display.maxY - 1)
        )
    }

    /// Points on the window's edges every `edgeSpacing`, then a coarse grid inside.
    static func samples(in window: CGRect) -> [CGPoint] {
        let area = window.insetBy(dx: min(1, window.width / 2), dy: min(1, window.height / 2))
        var points: [CGPoint] = []
        for x in stepped(from: area.minX, to: area.maxX) {
            points.append(CGPoint(x: x, y: area.minY))
            points.append(CGPoint(x: x, y: area.maxY))
        }
        for y in stepped(from: area.minY, to: area.maxY) {
            points.append(CGPoint(x: area.minX, y: y))
            points.append(CGPoint(x: area.maxX, y: y))
        }
        for fy in interiorFractions {
            for fx in interiorFractions {
                points.append(CGPoint(x: area.minX + area.width * fx, y: area.minY + area.height * fy))
            }
        }
        return points
    }

    private static func stepped(from start: CGFloat, to end: CGFloat) -> [CGFloat] {
        var values = Array(stride(from: start, to: end, by: edgeSpacing))
        values.append(end)
        return values
    }

    private static func distance(_ a: CGPoint, _ b: CGPoint) -> CGFloat {
        hypot(a.x - b.x, a.y - b.y)
    }
}
