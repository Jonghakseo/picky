//
//  PickyHUDDockGroupRunningBadge.swift
//  Picky
//
//  Running mark on a collapsed group's folder: a shrunken copy of the running
//  Pickle glyph (ring + pickle) for one member, and a count for two or more.
//  Expanded groups hide it because each member row shows its own ring.
//

import AppKit
import CoreText
import os
import SwiftUI

enum PickyHUDDockGroupRunningBadgeLayout {
    /// Badge diameter. Fits the 36pt icon lane and the horizontal square cell
    /// without crossing the shell's clip edge.
    static let side: CGFloat = 11
    /// Transparent gap cut into the folder around the badge, so the badge
    /// reads on any shell material without drawing a shell-colored disc.
    static let knockoutGap: CGFloat = 1.5
    /// How far the badge sits outside the folder's corner.
    static let outset: CGFloat = 4

    static func label(runningCount: Int) -> String? {
        switch runningCount {
        case ..<2: nil
        case 2...9: "\(runningCount)"
        default: "9+"
        }
    }

    static func countFontSize(_ label: String) -> CGFloat {
        label.count > 1 ? 6.5 : 8
    }
}

struct PickyHUDDockGroupRunningBadge: View {
    let runningCount: Int

    var body: some View {
        let side = PickyHUDDockGroupRunningBadgeLayout.side
        let color = PickyDockPickleStatusVisual.color(.running)
        ZStack {
            // Same ring stroke as a running Pickle row glyph.
            Circle().stroke(color.opacity(0.72), lineWidth: 1.1)
            if let label = PickyHUDDockGroupRunningBadgeLayout.label(runningCount: runningCount) {
                PickyOpticallyCenteredGlyphs(
                    string: label,
                    pointSize: PickyHUDDockGroupRunningBadgeLayout.countFontSize(label)
                )
                .fill(color)
            } else {
                PickyDockMiniPickleGlyph(status: .running, side: side * 0.68)
            }
        }
        .frame(width: side, height: side)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

/// Glyph outlines of a short string, centered on their filled-area centroid.
///
/// `Text` centers its line box, not the ink, which leaves tiny badge digits
/// low and to one side, and open digits such as 3 lean toward their heavy
/// side. Centering the outline's centroid puts every digit on the badge's
/// optical center regardless of text layout rounding.
struct PickyOpticallyCenteredGlyphs: Shape {
    let string: String
    let pointSize: CGFloat

    nonisolated func path(in rect: CGRect) -> Path {
        let glyphs = Self.centeredPath(string: string, pointSize: pointSize)
        return Path(glyphs).offsetBy(dx: rect.midX, dy: rect.midY)
    }

    private nonisolated struct Key: Hashable {
        let string: String
        let pointSize: CGFloat
    }

    private nonisolated static let cache = OSAllocatedUnfairLock<[Key: CGPath]>(initialState: [:])

    /// Outline in SwiftUI's y-down space with its centroid at the origin.
    nonisolated static func centeredPath(string: String, pointSize: CGFloat) -> CGPath {
        let key = Key(string: string, pointSize: pointSize)
        if let cached = cache.withLock({ $0[key] }) { return cached }
        let outline = outlinePath(string: string, pointSize: pointSize)
        let center = centroid(of: outline)
        var move = CGAffineTransform(translationX: -center.x, y: -center.y)
        let centered = outline.copy(using: &move) ?? outline
        cache.withLock { $0[key] = centered }
        return centered
    }

    private nonisolated static func outlinePath(string: String, pointSize: CGFloat) -> CGPath {
        let font = NSFont.monospacedDigitSystemFont(ofSize: pointSize, weight: .bold)
        let line = CTLineCreateWithAttributedString(
            NSAttributedString(string: string, attributes: [.font: font])
        )
        let path = CGMutablePath()
        for run in CTLineGetGlyphRuns(line) as? [CTRun] ?? [] {
            let attributes = CTRunGetAttributes(run) as NSDictionary
            guard let value = attributes[kCTFontAttributeName as String],
                  CFGetTypeID(value as CFTypeRef) == CTFontGetTypeID() else { continue }
            let runFont = value as! CTFont
            let count = CTRunGetGlyphCount(run)
            var glyphs = [CGGlyph](repeating: 0, count: count)
            var positions = [CGPoint](repeating: .zero, count: count)
            CTRunGetGlyphs(run, CFRange(location: 0, length: count), &glyphs)
            CTRunGetPositions(run, CFRange(location: 0, length: count), &positions)
            for index in 0..<count {
                guard let glyph = CTFontCreatePathForGlyph(runFont, glyphs[index], nil) else { continue }
                // Core Text is y-up; SwiftUI shapes are y-down.
                let transform = CGAffineTransform(translationX: positions[index].x, y: positions[index].y)
                    .scaledBy(x: 1, y: -1)
                path.addPath(glyph, transform: transform)
            }
        }
        return path
    }

    /// Area centroid of the filled outline, sampled on a fine grid. Runs once
    /// per label and size; the result is cached.
    private nonisolated static func centroid(of path: CGPath) -> CGPoint {
        let bounds = path.boundingBoxOfPath
        guard bounds.width > 0, bounds.height > 0 else { return CGPoint(x: bounds.midX, y: bounds.midY) }
        let steps = 48
        var sumX: CGFloat = 0, sumY: CGFloat = 0, filled: CGFloat = 0
        for row in 0..<steps {
            for column in 0..<steps {
                let point = CGPoint(
                    x: bounds.minX + (CGFloat(column) + 0.5) * bounds.width / CGFloat(steps),
                    y: bounds.minY + (CGFloat(row) + 0.5) * bounds.height / CGFloat(steps)
                )
                if path.contains(point) {
                    sumX += point.x
                    sumY += point.y
                    filled += 1
                }
            }
        }
        guard filled > 0 else { return CGPoint(x: bounds.midX, y: bounds.midY) }
        return CGPoint(x: sumX / filled, y: sumY / filled)
    }
}
