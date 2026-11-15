//
//  PickyThemePalette.swift
//  Picky
//
//  Every token's color after a theme's changes, and what Picky checks before it draws with them.
//

import Foundation

/// The color of every token in both appearances.
nonisolated struct PickyThemePalette: Equatable, Sendable {
    /// Picky's own look: what an empty theme resolves to.
    static let standard = PickyThemePalette(document: nil)

    private var light: [PickyThemeRGBA]
    private var dark: [PickyThemeRGBA]
    private var customizedLight: Set<Int>
    private var customizedDark: Set<Int>

    /// Resolves `document` over Picky's defaults. Names this version does not know and values
    /// that are not colors are skipped, so a theme saved by another version still draws what it can.
    init(document: PickyThemeDocument?) {
        var lightOverrides: [Int: PickyThemeRGBA] = [:]
        var darkOverrides: [Int: PickyThemeRGBA] = [:]
        for (key, entry) in document?.colors ?? [:] {
            guard let token = PickyColorToken(key: key) else { continue }
            if let color = entry.value(dark: false).flatMap(PickyThemeRGBA.init(hex:)) { lightOverrides[token.rawValue] = color }
            if let color = entry.value(dark: true).flatMap(PickyThemeRGBA.init(hex:)) { darkOverrides[token.rawValue] = color }
        }
        light = Self.resolve(lightOverrides, dark: false)
        dark = Self.resolve(darkOverrides, dark: true)
        customizedLight = Set(lightOverrides.keys)
        customizedDark = Set(darkOverrides.keys)
    }

    func color(_ token: PickyColorToken, dark isDark: Bool) -> PickyThemeRGBA {
        isDark ? dark[token.rawValue] : light[token.rawValue]
    }

    /// Whether the theme sets `token` in that appearance (a token that only follows another one is not set).
    func isCustomized(_ token: PickyColorToken, dark isDark: Bool) -> Bool {
        (isDark ? customizedDark : customizedLight).contains(token.rawValue)
    }

    /// Tokens the theme sets in either appearance, in token order.
    var customizedTokens: [PickyColorToken] {
        PickyColorToken.allCases.filter { customizedLight.contains($0.rawValue) || customizedDark.contains($0.rawValue) }
    }

    private static func resolve(_ overrides: [Int: PickyThemeRGBA], dark: Bool) -> [PickyThemeRGBA] {
        var colors = [PickyThemeRGBA?](repeating: nil, count: PickyColorToken.definitions.count)
        for definition in PickyColorToken.definitions {
            let index = definition.token.rawValue
            if let override = overrides[index] {
                colors[index] = override
            } else if case .fixed(let lightValue, let darkValue) = definition.value {
                colors[index] = dark ? darkValue : lightValue
            }
        }
        // A derived token follows a fixed one, so one more pass settles all of them.
        for definition in PickyColorToken.definitions {
            let index = definition.token.rawValue
            guard colors[index] == nil, case .derived(let base, let lightAlpha, let darkAlpha) = definition.value else { continue }
            colors[index] = colors[base.rawValue]?.fading(to: dark ? darkAlpha : lightAlpha)
        }
        return colors.map { $0 ?? PickyThemeRGBA(red: 1, green: 0, blue: 1) }
    }
}

/// One pair of colors that is hard to read in a theme.
nonisolated struct PickyThemeContrastFinding: Equatable, Sendable {
    let foreground: PickyColorToken
    let background: PickyColorToken
    let dark: Bool
    let ratio: Double
    let minimum: Double

    var appearanceName: String { dark ? "dark" : "light" }

    var message: String {
        String(
            format: "%@ on %@ has a contrast of %.2f in %@ appearance; it needs %.1f.",
            foreground.key, background.key, ratio, appearanceName, minimum)
    }
}

/// Tokens that read as one control, of which a theme changed only some.
nonisolated struct PickyThemePartialFamily: Equatable, Sendable {
    let changed: [PickyColorToken]
    let unchanged: [PickyColorToken]
}

/// What Picky tells whoever applied a theme: what it changed and what is hard to read.
nonisolated struct PickyThemeReport: Equatable, Sendable {
    let name: String?
    let images: [String: PickyThemeImageSource]
    /// Tokens the theme sets.
    let customized: [PickyColorToken]
    /// Text that cannot be read. A theme with any of these is refused.
    let unreadable: [PickyThemeContrastFinding]
    /// Pairs under the recommended contrast. The theme is applied; whoever made it should look again.
    let lowContrast: [PickyThemeContrastFinding]
    /// Families the theme changed in part, such as a recolored button whose hover state keeps Picky's blue.
    let partialFamilies: [PickyThemePartialFamily]

    /// Text a person reads on a surface. Under `floor` the text cannot be read and the theme is refused;
    /// under `recommended` it is reported. Pairs without a floor are labels on fills and quiet text:
    /// Picky's own Hub button label sits at 2.8 in dark appearance, so a floor there would refuse the default.
    private struct Check {
        let foreground: PickyColorToken
        let background: PickyColorToken
        let floor: Double?
        let recommended: Double
    }

    /// Body text of at least 3:1 is the WCAG minimum for large text; 4.5:1 is the minimum for normal text.
    private static let checks: [Check] = [
        .init(foreground: .textPrimary, background: .background, floor: 3, recommended: 4.5),
        .init(foreground: .textPrimary, background: .surface1, floor: 3, recommended: 4.5),
        .init(foreground: .textPrimary, background: .surface2, floor: 3, recommended: 4.5),
        .init(foreground: .textBody, background: .surface1, floor: 3, recommended: 4.5),
        .init(foreground: .textBody, background: .surface2, floor: 3, recommended: 4.5),
        .init(foreground: .hubTextPrimary, background: .hubCanvas, floor: 3, recommended: 4.5),
        .init(foreground: .hubTextPrimary, background: .hubSurface, floor: 3, recommended: 4.5),
        .init(foreground: .textSecondary, background: .surface1, floor: nil, recommended: 4.5),
        .init(foreground: .textTertiary, background: .surface1, floor: nil, recommended: 3),
        .init(foreground: .textOnAccent, background: .accent, floor: nil, recommended: 3),
        .init(foreground: .accentText, background: .surface1, floor: nil, recommended: 4.5),
        .init(foreground: .destructiveText, background: .surface1, floor: nil, recommended: 4.5),
        .init(foreground: .successText, background: .surface1, floor: nil, recommended: 4.5),
        .init(foreground: .warningText, background: .surface1, floor: nil, recommended: 4.5),
        .init(foreground: .codeText, background: .surface2, floor: nil, recommended: 4.5),
        .init(foreground: .notificationText, background: .notification, floor: nil, recommended: 3),
        .init(foreground: .hubTextSecondary, background: .hubCanvas, floor: nil, recommended: 4.5),
        .init(foreground: .hubTextTertiary, background: .hubCanvas, floor: nil, recommended: 3),
        .init(foreground: .hubTextOnAction, background: .hubAction, floor: nil, recommended: 3),
        .init(foreground: .hubAction, background: .hubCanvas, floor: nil, recommended: 3),
    ]

    /// - Parameter onlyCustomized: Report a pair only when the theme sets one of its two colors in that
    ///   appearance. Picky's own values are not the theme author's to fix.
    init(document: PickyThemeDocument?, palette: PickyThemePalette, onlyCustomized: Bool = true) {
        name = document?.name
        images = document?.images ?? [:]
        customized = palette.customizedTokens

        var unreadable: [PickyThemeContrastFinding] = []
        var lowContrast: [PickyThemeContrastFinding] = []
        for check in Self.checks {
            for dark in [false, true] {
                if onlyCustomized,
                   !palette.isCustomized(check.foreground, dark: dark),
                   !palette.isCustomized(check.background, dark: dark) { continue }
                let ratio = Self.contrast(of: check.foreground, on: check.background, in: palette, dark: dark)
                if let floor = check.floor, ratio < floor {
                    unreadable.append(.init(
                        foreground: check.foreground, background: check.background, dark: dark, ratio: ratio, minimum: floor))
                } else if ratio < check.recommended {
                    lowContrast.append(.init(
                        foreground: check.foreground, background: check.background, dark: dark, ratio: ratio,
                        minimum: check.recommended))
                }
            }
        }
        self.unreadable = unreadable
        self.lowContrast = lowContrast

        let changedTokens = Set(palette.customizedTokens)
        partialFamilies = PickyColorToken.families.compactMap { family in
            let changed = family.filter(changedTokens.contains)
            let unchanged = family.filter { !changedTokens.contains($0) }
            return changed.isEmpty || unchanged.isEmpty ? nil : PickyThemePartialFamily(changed: changed, unchanged: unchanged)
        }
    }

    /// Contrast as it is seen: a translucent color is first laid over what is under it.
    static func contrast(of foreground: PickyColorToken, on background: PickyColorToken, in palette: PickyThemePalette, dark: Bool) -> Double {
        let paper = PickyThemeRGBA(red: dark ? 0 : 1, green: dark ? 0 : 1, blue: dark ? 0 : 1)
        let canvas = palette.color(.background, dark: dark).composited(over: paper)
        let surface = palette.color(background, dark: dark).composited(over: canvas)
        let ink = palette.color(foreground, dark: dark).composited(over: surface)
        return PickyThemeRGBA.contrastRatio(ink, surface)
    }
}

nonisolated enum PickyThemeValidator {
    /// The checks a theme passes before Picky draws with it: it reads as a theme (`PickyThemeDocument.parse`)
    /// and its text can be read. Throws `PickyThemeValidationError` with every issue otherwise.
    static func validate(_ json: JSONValue) throws -> (document: PickyThemeDocument, palette: PickyThemePalette, report: PickyThemeReport) {
        let document = try PickyThemeDocument.parse(json)
        let palette = PickyThemePalette(document: document)
        let report = PickyThemeReport(document: document, palette: palette)
        guard report.unreadable.isEmpty else {
            throw PickyThemeValidationError(issues: report.unreadable.map {
                PickyThemeIssue(path: "colors.\($0.foreground.key)", message: $0.message)
            })
        }
        return (document, palette, report)
    }
}
