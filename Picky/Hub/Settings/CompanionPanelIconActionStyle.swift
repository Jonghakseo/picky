//
//  CompanionPanelIconActionStyle.swift
//  Picky
//

import SwiftUI

/// Shared compact icon-action treatment for small utility buttons. It preserves
/// each glyph's optical size while giving small utility controls a 28pt target
/// and quiet hover/pressed feedback.
struct CompanionPanelIconActionStyle: ButtonStyle {
    var size: CGFloat = 28
    var isSelected = false

    @State private var isHovering = false

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .frame(width: size, height: size)
            .contentShape(RoundedRectangle(cornerRadius: DS.CornerRadius.small, style: .continuous))
            .background(
                RoundedRectangle(cornerRadius: DS.CornerRadius.small, style: .continuous)
                    .fill(backgroundColor(isPressed: configuration.isPressed))
            )
            .scaleEffect(configuration.isPressed ? 0.97 : 1)
            .animation(.easeOut(duration: DS.Animation.fast), value: configuration.isPressed)
            .animation(.easeOut(duration: DS.Animation.fast), value: isHovering)
            .onHover { isHovering = $0 }
    }

    private func backgroundColor(isPressed: Bool) -> Color {
        if isPressed { return DS.Colors.surface4 }
        if isHovering { return DS.Colors.surface3.opacity(0.7) }
        if isSelected { return DS.Colors.surface2.opacity(0.72) }
        return .clear
    }
}
