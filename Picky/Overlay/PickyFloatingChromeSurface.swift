//
//  PickyFloatingChromeSurface.swift
//  Picky
//
//  The one surface of what Picky draws outside its windows: the Quick Input
//  composer, the reply and activity cards beside the pointer, the waiting dots,
//  and the stop pill at the top of the screen. Before 2026-12 each had its own
//  fill (a blue bubble, dark chips, a navy pill), and the blue bubble's text was
//  3.7:1 against its fill.
//

import AppKit
import Combine
import SwiftUI

enum PickyFloatingChromeSurface {
    /// Near-solid: these sit on arbitrary desktops and hold text that is read.
    static let fillOpacity: Double = 0.96
    static let borderOpacity: Double = 0.55
    static let borderWidth: CGFloat = 0.8
    static let mainShadowOpacity: Double = 0.08
    static let mainShadowRadius: CGFloat = 4
    static let mainShadowYOffset: CGFloat = 2
    static let tightShadowOpacity: Double = 0.04
    static let tightShadowRadius: CGFloat = 0.8
    static let tightShadowYOffset: CGFloat = 0.3
    /// Transparent room a hosting panel keeps around the surface so neither shadow is clipped.
    static var shadowOutset: CGFloat { mainShadowRadius + abs(mainShadowYOffset) }
}

extension View {
    /// Fill, hairline, and the two shadows of `PickyFloatingChromeSurface`, behind this view.
    func pickyFloatingChromeSurface(
        _ shape: some InsettableShape,
        fill: Color = DS.Colors.surface1,
        border: Color = DS.Colors.borderSubtle.opacity(PickyFloatingChromeSurface.borderOpacity)
    ) -> some View {
        background(
            shape
                .fill(fill.opacity(PickyFloatingChromeSurface.fillOpacity))
                .overlay(shape.strokeBorder(border, lineWidth: PickyFloatingChromeSurface.borderWidth))
                .shadow(
                    color: Color.black.opacity(PickyFloatingChromeSurface.mainShadowOpacity),
                    radius: PickyFloatingChromeSurface.mainShadowRadius,
                    y: PickyFloatingChromeSurface.mainShadowYOffset
                )
                .shadow(
                    color: Color.black.opacity(PickyFloatingChromeSurface.tightShadowOpacity),
                    radius: PickyFloatingChromeSurface.tightShadowRadius,
                    y: PickyFloatingChromeSurface.tightShadowYOffset
                )
        )
    }
}

/// Keeps windows that host this chrome without a SwiftUI `preferredColorScheme` root (the per-screen
/// cursor overlay, the stop pill) on the light or dark mode the user chose for Picky. Without it they
/// follow the system, and a dark Picky on a light system drew a white card beside a dark Quick Input.
@MainActor
final class PickyWindowAppearanceFollower {
    private var observation: AnyCancellable?
    private var windows: () -> [NSWindow] = { [] }
    private(set) var mode: PickyAppearanceMode?

    /// Applies the store's mode to `windows()` now and on every later change.
    func follow(_ store: PickyAppearanceStore, windows: @escaping () -> [NSWindow]) {
        self.windows = windows
        mode = store.mode
        apply()
        observation = store.$mode.removeDuplicates().sink { [weak self] mode in
            self?.mode = mode
            self?.apply()
        }
    }

    /// For a window made after `follow`.
    func apply(to window: NSWindow) {
        guard let mode else { return }
        window.appearance = mode.nsAppearance
    }

    private func apply() {
        for window in windows() { apply(to: window) }
    }
}

extension PickyAppearanceMode {
    var nsAppearance: NSAppearance? {
        NSAppearance(named: self == .dark ? .darkAqua : .aqua)
    }
}
