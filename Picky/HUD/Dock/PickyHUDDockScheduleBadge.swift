//
//  PickyHUDDockScheduleBadge.swift
//  Picky
//
//  "Something is scheduled for this Pickle" mark on the dock glyph. Drawn in
//  the running badge's grammar: a thin ring with no disc, knocked out of the
//  glyph by a transparent gap, in the neutral (queued) tone. A Cron run and a
//  timed message share it; the large dock's detail line says which.
//

import SwiftUI

enum PickyHUDDockScheduleBadgeLayout {
    /// Sized to the ~13pt pickle body the way the 11pt running badge is sized
    /// to the 18pt folder, so it never covers the pickle's face.
    static let side: CGFloat = 9
    static let lineWidth: CGFloat = 1
    /// Transparent gap cut into the glyph around the badge, as on the folder.
    static let knockoutGap: CGFloat = 1.5
    /// How far the badge sits outside the glyph frame's corner.
    static let outset: CGFloat = 1.5

    static func offset(for alignment: Alignment) -> CGSize {
        CGSize(
            width: alignment.horizontal == .leading ? -outset : outset,
            height: alignment.vertical == .top ? -outset : outset
        )
    }
}

/// Clock face: a ring plus two round-capped hands at three o'clock.
struct PickyDockScheduleClockMark: View {
    var side: CGFloat = PickyHUDDockScheduleBadgeLayout.side
    var lineWidth: CGFloat = PickyHUDDockScheduleBadgeLayout.lineWidth
    var color: Color = DS.Colors.textSecondary

    var body: some View {
        ZStack {
            Circle().stroke(color, lineWidth: lineWidth)
            PickyDockClockHands()
                .stroke(color, style: StrokeStyle(lineWidth: lineWidth, lineCap: .round))
        }
        .frame(width: side, height: side)
        .accessibilityHidden(true)
    }
}

private struct PickyDockClockHands: Shape {
    func path(in rect: CGRect) -> Path {
        let center = CGPoint(x: rect.midX, y: rect.midY)
        var path = Path()
        path.move(to: center)
        path.addLine(to: CGPoint(x: center.x, y: center.y - rect.height * 0.28))
        path.move(to: center)
        path.addLine(to: CGPoint(x: center.x + rect.width * 0.2, y: center.y))
        return path
    }
}

extension View {
    /// Cuts a gap out of this glyph at `alignment` and draws the clock mark in it.
    /// `nil` leaves the glyph untouched.
    @ViewBuilder
    func pickyDockScheduleBadge(_ alignment: Alignment?) -> some View {
        if let alignment {
            let layout = PickyHUDDockScheduleBadgeLayout.self
            let offset = layout.offset(for: alignment)
            let knockout = layout.side + layout.knockoutGap * 2
            self
                .mask {
                    ZStack(alignment: alignment) {
                        Rectangle()
                        // Same frame as the badge, so the gap stays concentric.
                        Color.clear
                            .frame(width: layout.side, height: layout.side)
                            .overlay(Circle().frame(width: knockout, height: knockout))
                            .offset(offset)
                            .blendMode(.destinationOut)
                    }
                    .compositingGroup()
                }
                .overlay(alignment: alignment) {
                    PickyDockScheduleClockMark().offset(offset)
                }
        } else {
            self
        }
    }
}
