//
//  PickyHUDDockFadingLine.swift
//  Picky
//
//  One line of a dense (S) dock row. A name that does not fit fades out at
//  its trailing edge instead of ending in "…", which would cost about one
//  character of a lane that only holds six or seven.
//

import SwiftUI

/// Takes all the width it is offered. `content` is a single-line `Text`.
struct PickyHUDDockFadingLine<Content: View>: View {
    static var fadeLength: CGFloat { 10 }

    @ViewBuilder let content: () -> Content

    var body: some View {
        ViewThatFits(in: .horizontal) {
            content().fixedSize(horizontal: true, vertical: false)
            content()
                .fixedSize(horizontal: true, vertical: false)
                .frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
                .clipped()
                .mask {
                    HStack(spacing: 0) {
                        Rectangle()
                        LinearGradient(colors: [.black, .clear], startPoint: .leading, endPoint: .trailing)
                            .frame(width: Self.fadeLength)
                    }
                }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
