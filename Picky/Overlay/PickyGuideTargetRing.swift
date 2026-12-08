//
//  PickyGuideTargetRing.swift
//  Picky
//
//  The ring drawn around a guide-mode `target`/`hover` annotation
//  (docs/device-control-design.md 4.9, mockup `TargetRing`). It is a plain,
//  non-repeating ring: the user's own click or hover is the animation.
//

import CoreGraphics
import SwiftUI

/// Pure geometry shared by the ring view, the buddy anchor, and click detection.
nonisolated enum PickyGuideTargetGeometry {
    /// The ring is drawn this far outside the target rectangle.
    static let ringMargin: CGFloat = 8
    static let ringCornerRadius: CGFloat = 7
    static let ringLineWidth: CGFloat = 2
    static let ringFillOpacity = 0.12
    /// Gap between the ring and the buddy's resting spot.
    private static let buddyGap: CGFloat = 12

    /// Ring frame for a target rectangle, in whatever coordinate space `rect` is in.
    static func ringRect(for rect: CGRect) -> CGRect {
        rect.insetBy(dx: -ringMargin, dy: -ringMargin)
    }

    /// Where the buddy rests: just outside the ring's bottom-right corner, kept on the
    /// display. Global AppKit coordinates (y grows upward), like every resolved annotation.
    static func buddyAnchor(for rect: CGRect, in displayFrame: CGRect) -> CGPoint {
        let ring = ringRect(for: rect)
        let anchor = CGPoint(x: ring.maxX + buddyGap, y: ring.minY - buddyGap)
        return CGPoint(
            x: min(max(anchor.x, displayFrame.minX), displayFrame.maxX - 1),
            y: min(max(anchor.y, displayFrame.minY), displayFrame.maxY - 1)
        )
    }
}

struct PickyGuideRingItem: Identifiable, Equatable {
    let id: String
    let rect: CGRect
}

struct PickyGuideTargetRing: View {
    var body: some View {
        let shape = RoundedRectangle(
            cornerRadius: PickyGuideTargetGeometry.ringCornerRadius,
            style: .continuous
        )
        shape
            .fill(DS.Colors.overlayCursorBlue.opacity(PickyGuideTargetGeometry.ringFillOpacity))
            .overlay(
                shape.strokeBorder(
                    DS.Colors.overlayCursorBlue,
                    lineWidth: PickyGuideTargetGeometry.ringLineWidth
                )
            )
            .allowsHitTesting(false)
    }
}
