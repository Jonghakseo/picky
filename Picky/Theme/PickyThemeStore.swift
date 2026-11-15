//
//  PickyThemeStore.swift
//  Picky
//
//  The theme Picky is drawing with right now. `DS.Colors` and `PickyHubTheme.Colors` read their
//  colors here, so a new theme repaints every open window without a restart.
//

import AppKit
import Observation
import os
import SwiftUI

extension Notification.Name {
    /// Posted on the main thread after the live theme changed and Picky's windows were told to repaint.
    static let pickyThemeDidChange = Notification.Name("PickyThemeDidChange")
}

/// An AppKit view that copies theme colors where AppKit does not read them again on a redraw
/// (a layer's CGColor, a control's resolved tint, a sublayer it draws itself). It applies them again here.
@MainActor
protocol PickyThemeRefreshing: AnyObject {
    func pickyThemeDidChange()
}

/// How a theme change reaches the screen:
///
/// - SwiftUI: `color(_:)` reads through the Observation registrar, so every view whose `body` (or style,
///   modifier, lazy row, `Canvas`, `updateNSView`) read a token is evaluated again. Each change hands out
///   new `Color` values; an equal value would let SwiftUI keep the color it already resolved.
/// - AppKit: a token's `NSColor` is dynamic and looks its value up when it is drawn, so an attributed
///   string or a control that kept one from before the change draws the new color on its next redraw.
///   `apply` marks every view of every window for that redraw and calls `PickyThemeRefreshing` views.
///
/// A token kept in a `static let` as a SwiftUI `Color` is the one read that does not follow; the
/// architecture guard refuses it.
nonisolated final class PickyThemeStore: Observable, @unchecked Sendable {
    /// The store the app draws with.
    static let shared = PickyThemeStore()

    private struct State {
        var revision = 0
        var document: PickyThemeDocument?
        var palette = PickyThemePalette.standard
        var colors: [Color] = []
    }

    @MainActor private var images: [PickyImageSlot: PickyThemeImage] = [:]

    private let registrar = ObservationRegistrar()
    private let state = OSAllocatedUnfairLock<State>(uncheckedState: State())
    private let resolved = PickyThemeResolvedColors()

    init() {
        let colors = resolved.makeColors()
        state.withLockUnchecked { $0.colors = colors }
    }

    /// Counts theme changes. Reading it in a view's `body` makes the view follow them.
    var revision: Int {
        registrar.access(self, keyPath: \.revision)
        return state.withLockUnchecked { $0.revision }
    }

    /// The theme in use, or nil while Picky draws its own look. A view that reads it follows theme changes.
    var document: PickyThemeDocument? {
        registrar.access(self, keyPath: \.revision)
        return state.withLockUnchecked { $0.document }
    }

    var palette: PickyThemePalette {
        state.withLockUnchecked { $0.palette }
    }

    /// The live color of `token`.
    func color(_ token: PickyColorToken) -> Color {
        registrar.access(self, keyPath: \.revision)
        return state.withLockUnchecked { $0.colors[token.rawValue] }
    }

    @MainActor
    func image(_ slot: PickyImageSlot) -> PickyThemeImage? {
        registrar.access(self, keyPath: \.revision)
        return images[slot] ?? slot.fallback.flatMap { images[$0] }
    }

    /// Draws with `document` from now on; nil returns to Picky's own look. The caller has validated
    /// a theme that came from outside (`PickyThemeValidator`); a stored one is drawn as far as it can be read.
    @MainActor
    func apply(_ document: PickyThemeDocument?) {
        // The theme already on screen: nothing to redraw. An agent that fixes a theme applies it several times.
        guard document != self.document else { return }
        var nextImages: [PickyImageSlot: PickyThemeImage] = [:]
        for (key, source) in document?.images ?? [:] {
            if let slot = PickyImageSlot(key: key), let image = PickyThemeImage.load(source) {
                nextImages[slot] = image
            }
        }
        let palette = PickyThemePalette(document: document)
        resolved.set(palette)
        let colors = resolved.makeColors()
        registrar.withMutation(of: self, keyPath: \.revision) {
            images = nextImages
            state.withLockUnchecked { state in
                state.revision += 1
                state.document = document
                state.palette = palette
                state.colors = colors
            }
        }
        guard self === Self.shared else { return }
        for window in NSApplication.shared.windows {
            var top = window.contentView
            while let parent = top?.superview { top = parent }
            top?.pickyRepaintForThemeChange()
        }
        NotificationCenter.default.post(name: .pickyThemeDidChange, object: self)
    }
}

/// The colors the dynamic token colors resolve to. AppKit may ask from any thread, so they sit behind a lock.
private nonisolated final class PickyThemeResolvedColors: @unchecked Sendable {
    private struct Colors {
        var light: [NSColor] = []
        var dark: [NSColor] = []
    }

    private let colors = OSAllocatedUnfairLock<Colors>(uncheckedState: Colors())

    init() {
        set(.standard)
    }

    func set(_ palette: PickyThemePalette) {
        func nsColors(dark: Bool) -> [NSColor] {
            PickyColorToken.allCases.map { token in
                let color = palette.color(token, dark: dark)
                return NSColor(srgbRed: color.red, green: color.green, blue: color.blue, alpha: color.alpha)
            }
        }
        let next = Colors(light: nsColors(dark: false), dark: nsColors(dark: true))
        colors.withLockUnchecked { $0 = next }
    }

    /// One new dynamic color per token. Each looks its value up here when it is drawn.
    func makeColors() -> [Color] {
        PickyColorToken.allCases.map { token in
            let index = token.rawValue
            return Color(nsColor: NSColor(name: nil) { [self] appearance in
                let dark = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
                return colors.withLockUnchecked { dark ? $0.dark[index] : $0.light[index] }
            })
        }
    }
}

extension Color {
    /// The live color of a theme token. A view that reads it follows theme changes.
    nonisolated static func themed(_ token: PickyColorToken) -> Color {
        PickyThemeStore.shared.color(token)
    }
}

extension NSView {
    /// Redraws this view and everything under it with the current theme.
    func pickyRepaintForThemeChange() {
        (self as? PickyThemeRefreshing)?.pickyThemeDidChange()
        needsDisplay = true
        for subview in subviews { subview.pickyRepaintForThemeChange() }
    }
}
