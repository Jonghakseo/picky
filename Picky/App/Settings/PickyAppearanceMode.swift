//
//  PickyAppearanceMode.swift
//  Picky
//
//  User-controllable light/dark switch for the entire Picky UI surface
//  (menu bar companion panel, HUD Pickle cards, and auxiliary panels).
//

import SwiftUI

enum PickyAppearanceMode: String, Codable, CaseIterable, Identifiable {
    case dark
    case light

    var id: String { rawValue }

    /// SwiftUI ColorScheme to feed `.preferredColorScheme(...)` so the entire
    /// hosted view tree adopts the requested appearance regardless of system setting.
    var colorScheme: ColorScheme {
        switch self {
        case .dark: return .dark
        case .light: return .light
        }
    }

    func toggled() -> PickyAppearanceMode {
        self == .dark ? .light : .dark
    }

    /// The values `picky settings-set appearance` takes, light first as in the Hub's menu.
    static let cliChoices = [PickyAppearanceMode.light.rawValue, PickyAppearanceMode.dark.rawValue]
}
