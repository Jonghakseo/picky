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

    /// Whether the theme draws `token` differently from Picky's own look in that appearance,
    /// because it sets the color or sets the one this color follows.
    func changes(_ token: PickyColorToken, dark isDark: Bool) -> Bool {
        color(token, dark: isDark) != Self.standard.color(token, dark: isDark)
    }

    /// Tokens the theme sets in either appearance, in token order.
    var customizedTokens: [PickyColorToken] {
        PickyColorToken.allCases.filter { customizedLight.contains($0.rawValue) || customizedDark.contains($0.rawValue) }
    }

    /// The token whose value decides `token`'s color in that appearance: the token itself when the theme
    /// sets it or Picky gives it a value of its own, otherwise the one it follows, through every link.
    func source(of token: PickyColorToken, dark isDark: Bool) -> PickyColorToken {
        var current = token
        while !isCustomized(current, dark: isDark), let base = current.definition.value.base(dark: isDark) {
            current = base.token
        }
        return current
    }

    private static func resolve(_ overrides: [Int: PickyThemeRGBA], dark: Bool) -> [PickyThemeRGBA] {
        var colors = [PickyThemeRGBA?](repeating: nil, count: PickyColorToken.definitions.count)
        // Every token comes after the ones it follows, so each base is settled when it is asked for.
        for token in PickyColorToken.resolutionOrder {
            let index = token.rawValue
            if let override = overrides[index] {
                colors[index] = override
                continue
            }
            switch token.definition.value {
            case .fixed(let lightValue, let darkValue):
                colors[index] = dark ? darkValue : lightValue
            case .follows(let lightBase, let darkBase):
                let base = dark ? darkBase : lightBase
                colors[index] = colors[base.token.rawValue]?.fading(to: base.alpha)
            }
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
    /// The tokens that decide the two colors (`PickyThemePalette.source`): the pair itself, or what each
    /// follows when the theme does not set it.
    let foregroundSource: PickyColorToken
    let backgroundSource: PickyColorToken

    var appearanceName: String { dark ? "dark" : "light" }

    var message: String {
        func name(_ token: PickyColorToken, _ source: PickyColorToken) -> String {
            token == source ? token.key : "\(token.key) (follows \(source.key))"
        }
        return String(
            format: "%@ on %@ has a contrast of %.2f in %@ appearance; it needs %.1f.",
            name(foreground, foregroundSource), name(background, backgroundSource), ratio, appearanceName, minimum)
    }
}

/// A background the system's own text cannot be read on in one appearance: too dark for light appearance,
/// where that text is dark, or too bright for dark appearance.
nonisolated struct PickyThemeAppearanceMismatch: Equatable, Sendable {
    let background: PickyColorToken
    /// The token that decides the background's color (`PickyThemePalette.source`).
    let backgroundSource: PickyColorToken
    let dark: Bool
    let ratio: Double
    let minimum: Double

    var appearanceName: String { dark ? "dark" : "light" }

    var message: String {
        let name = background == backgroundSource ? background.key : "\(background.key) (follows \(backgroundSource.key))"
        let (fault, textTone, keep, other) = dark
            ? ("too bright", "light", "dark", "light")
            : ("too dark", "dark", "light", "dark")
        return String(
            format: "%@ is %@ for %@ appearance: text the system colors itself (native controls, hints in text fields, some labels) "
                + "stays %@ there and has a contrast of %.2f on it; it needs %.1f. Keep the %@ value %@ and put %@ colors in the %@ value.",
            name, fault, appearanceName, textTone, ratio, minimum, appearanceName, keep, other, other)
    }
}

/// Tokens that read as one control, of which a theme changed only some.
nonisolated struct PickyThemePartialFamily: Equatable, Sendable {
    let changed: [PickyColorToken]
    let unchanged: [PickyColorToken]
}

/// Two status colors a theme made hard to tell apart.
nonisolated struct PickyThemeLookAlike: Equatable, Sendable {
    let first: PickyColorToken
    let second: PickyColorToken
    let dark: Bool
}

/// What Picky tells whoever applied a theme: what it changed and what is hard to read.
nonisolated struct PickyThemeReport: Equatable, Sendable {
    let name: String?
    let images: [String: PickyThemeImageSource]
    /// Tokens the theme sets.
    let customized: [PickyColorToken]
    /// Text that cannot be read. A theme with any of these is refused.
    let unreadable: [PickyThemeContrastFinding]
    /// Backgrounds the system's own text cannot be read on. A theme with any of these is refused.
    let appearanceMismatches: [PickyThemeAppearanceMismatch]
    /// Pairs under the recommended contrast. The theme is applied; whoever made it should look again.
    let lowContrast: [PickyThemeContrastFinding]
    /// Families the theme changed in part, such as a recolored button whose hover state keeps Picky's blue.
    let partialFamilies: [PickyThemePartialFamily]
    /// Status colors the theme made hard to tell apart. Applied; whoever made it should look again.
    let lookAlikes: [PickyThemeLookAlike]

    /// Colors that say what happened. Two of them looking alike hides which one it was.
    private static let statusGroups: [[PickyColorToken]] = [
        [.destructive, .warning, .success, .info],
        [.destructiveText, .warningText, .successText],
        [.statusRunning, .statusWaiting, .statusBlocked, .statusCompleted, .statusFailed],
    ]

    /// Under this distance (sRGB, 0 to 255 per channel) two status colors read as the same color.
    private static let lookAlikeDistance = 48.0

    /// - Parameter onlyCustomized: Report a pair only when the theme sets one of its two colors in that
    ///   appearance. Picky's own values are not the theme author's to fix.
    init(document: PickyThemeDocument?, palette: PickyThemePalette, onlyCustomized: Bool = true) {
        name = document?.name
        images = document?.images ?? [:]
        customized = palette.customizedTokens

        // Every text against every background of the places they share (`PickyColorToken.readingPairs`),
        // not the pairs some view happens to use today: a color alone can hide what an approval, a
        // question, or a dialog says, and the next view may put the same text on another background.
        var unreadable: [PickyThemeContrastFinding] = []
        var lowContrast: [PickyThemeContrastFinding] = []
        // A token that follows another repeats its trouble on every pair it takes part in. One finding
        // per cause (the two tokens that decide the colors) is what the author has to fix; a pair that is
        // worse than what was said about its cause is still said.
        var unreadableCauses: Set<[Int]> = []
        var reportedCauses: Set<[Int]> = []
        for pair in PickyColorToken.readingPairs {
            guard let background = pair.backgrounds.first else { continue }
            for dark in [false, true] {
                if onlyCustomized, !([pair.text] + pair.backgrounds).contains(where: { palette.changes($0, dark: dark) }) {
                    continue
                }
                let ratio = Self.contrast(of: pair.text, over: pair.backgrounds, in: palette, dark: dark)
                guard ratio < pair.level.recommended else { continue }
                let textSource = palette.source(of: pair.text, dark: dark)
                let backgroundSource = palette.source(of: background, dark: dark)
                let cause = [textSource.rawValue, backgroundSource.rawValue, dark ? 1 : 0]
                let isUnreadable = ratio < pair.level.floor
                guard isUnreadable ? unreadableCauses.insert(cause).inserted : !reportedCauses.contains(cause) else { continue }
                reportedCauses.insert(cause)
                let finding = PickyThemeContrastFinding(
                    foreground: pair.text, background: background, dark: dark, ratio: ratio,
                    minimum: isUnreadable ? pair.level.floor : pair.level.recommended,
                    foregroundSource: textSource, backgroundSource: backgroundSource)
                if isUnreadable { unreadable.append(finding) } else { lowContrast.append(finding) }
            }
        }
        self.unreadable = unreadable
        self.lowContrast = lowContrast

        // Text the system colors itself, on the backgrounds of the places that still have some.
        var mismatches: [PickyThemeAppearanceMismatch] = []
        var mismatchCauses: Set<[Int]> = []
        for place in PickyColorPlace.allCases where place.carriesSystemText {
            for (background, under) in PickyColorToken.backgrounds(in: place) {
                let stack = [background] + under
                for dark in [false, true] {
                    if onlyCustomized, !stack.contains(where: { palette.changes($0, dark: dark) }) { continue }
                    let ratio = Self.contrast(of: Self.systemText(dark: dark), over: stack, in: palette, dark: dark)
                    guard ratio < PickyColorTextLevel.body.floor else { continue }
                    // A thin tint is as dark as what it lies on: name the layer that decides the brightness.
                    let deciding = stack.first { palette.color($0, dark: dark).alpha >= 0.5 } ?? stack[stack.count - 1]
                    let source = palette.source(of: deciding, dark: dark)
                    guard mismatchCauses.insert([source.rawValue, dark ? 1 : 0]).inserted else { continue }
                    mismatches.append(.init(
                        background: deciding, backgroundSource: source, dark: dark, ratio: ratio,
                        minimum: PickyColorTextLevel.body.floor))
                }
            }
        }
        appearanceMismatches = mismatches

        var lookAlikes: [PickyThemeLookAlike] = []
        for group in Self.statusGroups {
            for (index, first) in group.enumerated() {
                for second in group.dropFirst(index + 1) {
                    for dark in [false, true] where palette.changes(first, dark: dark) || palette.changes(second, dark: dark) {
                        let distance = Self.distance(palette.color(first, dark: dark), palette.color(second, dark: dark))
                        if distance < Self.lookAlikeDistance {
                            lookAlikes.append(.init(first: first, second: second, dark: dark))
                        }
                    }
                }
            }
        }
        self.lookAlikes = lookAlikes

        let changedTokens = Set(palette.customizedTokens)
        partialFamilies = PickyColorToken.families.compactMap { family in
            let changed = family.filter(changedTokens.contains)
            let unchanged = family.filter { !changedTokens.contains($0) }
            return changed.isEmpty || unchanged.isEmpty ? nil : PickyThemePartialFamily(changed: changed, unchanged: unchanged)
        }
    }

    /// What may lie under the lowest surface: any brightness. An opaque surface covers it. Under a
    /// see-through one (a dock shell over the desktop, a translucent canvas) the text has to stay readable
    /// on all of it, and the worst backdrop is the one as bright as the text, not black or white.
    private static let backdrops: [PickyThemeRGBA] = (0...32).map { step in
        let gray = Double(step) / 32
        return PickyThemeRGBA(red: gray, green: gray, blue: gray)
    }

    /// Contrast as it is seen, at its worst: each translucent color is first laid over what is under it.
    static func contrast(
        of foreground: PickyColorToken, over surfaces: [PickyColorToken], in palette: PickyThemePalette, dark: Bool
    ) -> Double {
        contrast(of: palette.color(foreground, dark: dark), over: surfaces, in: palette, dark: dark)
    }

    static func contrast(
        of foreground: PickyThemeRGBA, over surfaces: [PickyColorToken], in palette: PickyThemePalette, dark: Bool
    ) -> Double {
        backdrops.map { backdrop in
            let surface = surfaces.reversed().reduce(backdrop) { under, token in
                palette.color(token, dark: dark).composited(over: under)
            }
            return PickyThemeRGBA.contrastRatio(foreground.composited(over: surface), surface)
        }.min() ?? 1
    }

    /// The system's label color: black in light appearance and white in dark, at 85% (read from
    /// `NSColor.labelColor` on macOS 27). AppKit documents what the color is for, not its value, and the
    /// rule only needs which end of the scale it is on.
    static func systemText(dark: Bool) -> PickyThemeRGBA {
        dark ? PickyThemeRGBA(red: 1, green: 1, blue: 1, alpha: 0.85) : PickyThemeRGBA(red: 0, green: 0, blue: 0, alpha: 0.85)
    }

    private static func distance(_ first: PickyThemeRGBA, _ second: PickyThemeRGBA) -> Double {
        let red = first.red - second.red, green = first.green - second.green, blue = first.blue - second.blue
        return (red * red + green * green + blue * blue).squareRoot() * 255
    }
}

nonisolated enum PickyThemeValidator {
    /// The checks a theme passes before Picky draws with it: it reads as a theme (`PickyThemeDocument.parse`),
    /// its backgrounds suit the appearance they are for, and its text can be read. Throws
    /// `PickyThemeValidationError` with every issue otherwise.
    static func validate(_ json: JSONValue) throws -> (document: PickyThemeDocument, palette: PickyThemePalette, report: PickyThemeReport) {
        let document = try PickyThemeDocument.parse(json)
        let palette = PickyThemePalette(document: document)
        let report = PickyThemeReport(document: document, palette: palette)
        // The appearance first: a background on the wrong end of the scale is usually why the text on it fails too.
        let issues = report.appearanceMismatches.map {
            PickyThemeIssue(path: "colors.\($0.backgroundSource.key).\($0.appearanceName)", message: $0.message)
        } + report.unreadable.map {
            PickyThemeIssue(path: "colors.\($0.foreground.key)", message: $0.message)
        }
        guard issues.isEmpty else { throw PickyThemeValidationError(issues: issues) }
        return (document, palette, report)
    }
}
