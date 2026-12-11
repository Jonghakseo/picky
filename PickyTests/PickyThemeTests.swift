//
//  PickyThemeTests.swift
//  PickyTests
//
//  What a theme is allowed to be, what it resolves to, and that a store hands
//  the new colors to SwiftUI and AppKit when it changes.
//

import AppKit
import Observation
import SwiftUI
import Testing
@testable import Picky

@Suite
struct PickyThemeTests {
    private static func json(_ text: String) throws -> JSONValue {
        try JSONDecoder().decode(JSONValue.self, from: Data(text.utf8))
    }

    private static func issues(_ text: String) throws -> [PickyThemeIssue] {
        do {
            _ = try PickyThemeValidator.validate(json(text))
            return []
        } catch let error as PickyThemeValidationError {
            return error.issues
        }
    }

    /// `#RRGGBBAA`, the form of `contracts/ui-theme/default-palette.json`.
    private static func hex8(_ color: PickyThemeRGBA) -> String {
        func byte(_ value: Double) -> Int { Int((value * 255).rounded()) }
        return String(format: "#%02X%02X%02X%02X", byte(color.red), byte(color.green), byte(color.blue), byte(color.alpha))
    }

    @Test func unknownImageHintsOnlySuggestNearbyNames() throws {
        for (key, expected) in [("cursor.nomal", "Did you mean cursor.normal?"),
                                ("unrelated-image-name", "picky ui-theme-tokens lists the image slots.")] {
            do {
                _ = try PickyThemeDocument.parse(.object(["images": .object([key: .string("cat.png")])]))
                Issue.record("Unknown image accepted")
            } catch let error as PickyThemeValidationError {
                #expect(error.issues.first?.message.contains(expected) == true)
            }
        }
    }

    @Test func imageSourcesParseStrictlyAndStoredUnknownSlotsAreSkipped() throws {
        let document = try PickyThemeDocument.parse(Self.json(#"{"images":{"cursor.normal":"./cat.svg","pickle":{"file":"/tmp/pickle.png","rendering":"original"},"logo.menuBar":{"symbol":"pawprint.fill"}}}"#))
        #expect(document.images["cursor.normal"] == .init(file: "./cat.svg"))
        #expect(document.images["pickle"]?.rendering == .original)
        #expect(document.images["logo.menuBar"]?.symbol == "pawprint.fill")
        let stored = try JSONDecoder().decode(PickyThemeDocument.self, from: Data(#"{"images":{"unknown":"x.png","pickle":{"symbol":"pawprint.fill"},"cursor.normal":{"file":42}}}"#.utf8))
        #expect(Set(stored.images.keys) == ["pickle"])
        #expect(try JSONDecoder().decode(PickyThemeDocument.self, from: JSONEncoder().encode(document)) == document)
    }

    @Test(arguments: [
        (#"{"images":[]}"#, "images"),
        (#"{"images":{"logo.menuBar":{"symbol":"star","rendering":"original"}}}"#, "images.logo.menuBar.rendering"),
        (#"{"images":{"cursor.nomal":"cat.svg"}}"#, "images.cursor.nomal"),
        (#"{"images":{"pickle":{"file":"a.png","symbol":"star"}}}"#, "images.pickle"),
        (#"{"images":{"pickle":{}}}"#, "images.pickle"),
        (#"{"images":{"pickle":{"file":42}}}"#, "images.pickle.file"),
        (#"{"images":{"pickle":{"file":"a.png","rendering":"other"}}}"#, "images.pickle.rendering"),
        (#"{"images":{"pickle":{"symbol":"star","extra":true}}}"#, "images.pickle.extra"),
    ])
    func invalidImageSourcesNameTheirPath(input: String, path: String) throws {
        #expect(try Self.issues(input).contains { $0.path == path })
    }

    // MARK: - The look without a theme

    private struct RecordedPalette: Decodable {
        struct Pair: Decodable {
            let light: String
            let dark: String
        }

        /// Colors Picky gives a value of its own.
        let tokens: [String: Pair]
        /// Colors that follow another token: what they resolve to without a theme.
        let followers: [String: Pair]
    }

    @Test func standardPaletteIsTheLookRecordedBeforeThemes() throws {
        let url = try #require(try fixtureURLs(in: "contracts/ui-theme").first { $0.lastPathComponent == "default-palette.json" })
        let recorded = try JSONDecoder().decode(RecordedPalette.self, from: Data(contentsOf: url))
        let palette = PickyThemePalette.standard

        // The record says which colors follow another one, and the table has to agree: a follower that
        // quietly got a value of its own would stop following themes written before it existed.
        let followers = PickyColorToken.allCases.filter { $0.definition.value.base(dark: false) != nil }
        #expect(Set(recorded.followers.keys) == Set(followers.map(\.key)))
        #expect(Set(recorded.tokens.keys) == Set(PickyColorToken.allCases.map(\.key)).subtracting(followers.map(\.key)))
        for token in PickyColorToken.allCases {
            let pair = try #require(recorded.tokens[token.key] ?? recorded.followers[token.key], "no record for \(token.key)")
            #expect(Self.hex8(palette.color(token, dark: false)) == pair.light, "\(token.key) light")
            #expect(Self.hex8(palette.color(token, dark: true)) == pair.dark, "\(token.key) dark")
        }
    }

    @Test func standardPaletteKeepsItsBodyTextReadable() {
        let report = PickyThemeReport(document: nil, palette: .standard, onlyCustomized: false)
        #expect(report.unreadable.isEmpty, "\(report.unreadable.map(\.message))")
    }

    // MARK: - The table

    @Test func theTableIsOneRowPerTokenAndEveryChainEndsAtAColor() {
        #expect(PickyColorToken.definitions.map(\.token) == PickyColorToken.allCases)
        #expect(Set(PickyColorToken.definitions.map(\.key)).count == PickyColorToken.allCases.count)
        #expect(!PickyColorToken.definitions.contains { $0.roles.isEmpty })
        // Every token is settled after the ones it follows, in both appearances.
        let order = PickyColorToken.resolutionOrder
        #expect(Set(order) == Set(PickyColorToken.allCases))
        for (position, token) in order.enumerated() {
            for dark in [false, true] {
                guard let base = token.definition.value.base(dark: dark) else { continue }
                let basePosition = try? #require(order.firstIndex(of: base.token))
                #expect((basePosition ?? position) < position, "\(token.key) is settled before \(base.token.key)")
                #expect(base.alpha > 0 && base.alpha <= 1, "\(token.key) follows at an opacity of \(base.alpha)")
            }
        }
    }

    /// The readability checks are built from the table. These are the ways a token could be left out of
    /// them: a text nobody reads anywhere, a place with nothing to read or nothing to read it on, and a
    /// background stacked on something that is not a background.
    @Test func everyTextAndBackgroundTakesPartInTheReadabilityChecks() {
        let pairs = PickyColorToken.readingPairs
        for definition in PickyColorToken.definitions {
            for role in definition.roles {
                switch role {
                case .text(_, let places):
                    #expect(!places.isEmpty, "\(definition.key) is a text read nowhere")
                    #expect(pairs.contains { $0.text == definition.token }, "\(definition.key) is checked on no background")
                case .background(let places, let over):
                    #expect(!places.isEmpty, "\(definition.key) is a background in no place")
                    #expect(pairs.contains { $0.backgrounds.first == definition.token }, "\(definition.key) carries no text")
                    for under in over {
                        let isBackground = under.definition.roles.contains { if case .background = $0 { true } else { false } }
                        #expect(isBackground, "\(definition.key) lies over \(under.key), which is not a background")
                    }
                case .border, .fill:
                    break
                }
            }
        }
        for place in PickyColorPlace.allCases {
            #expect(!PickyColorToken.texts(in: place).isEmpty, "nothing is read in \(place.rawValue)")
            #expect(!PickyColorToken.backgrounds(in: place).isEmpty, "nothing to read on in \(place.rawValue)")
        }
    }

    // MARK: - Reading a theme someone applies

    @Test func acceptsColorsForBothAppearancesOrOne() throws {
        let result = try PickyThemeValidator.validate(Self.json("""
        {"name": " Paper ", "colors": {"borderSubtle": "#B58900", "accentText": {"dark": "#93C5FD"}, "accentSubtle": "#268BD233"}}
        """))

        #expect(result.document.name == "Paper")
        #expect(result.palette.color(.borderSubtle, dark: false).hex == "#B58900")
        #expect(result.palette.color(.borderSubtle, dark: true).hex == "#B58900")
        // Only the dark value was given: light keeps Picky's own.
        #expect(result.palette.color(.accentText, dark: true).hex == "#93C5FD")
        #expect(result.palette.color(.accentText, dark: false) == PickyThemePalette.standard.color(.accentText, dark: false))
        #expect(result.palette.color(.accentSubtle, dark: false).hex == "#268BD233")
        #expect(result.report.customized == [.borderSubtle, .accentText, .accentSubtle])
    }

    @Test func refusesWhatItCannotReadAndNamesEveryProblem() throws {
        let found = try Self.issues("""
        {"title": "x", "schemaVersion": 9, "name": "",
         "colors": {"sufrace1": "#000000", "surface2": "blue", "surface3": {"night": "#000000"}, "surface4": {}, "accent": 3}}
        """)

        #expect(found.map(\.path) == [
            "title", "schemaVersion", "name",
            "colors.accent", "colors.sufrace1", "colors.surface2", "colors.surface3.night", "colors.surface4",
        ])
        #expect(found.first { $0.path == "colors.sufrace1" }?.message == "Unknown color. Did you mean surface1?")
        #expect(try Self.issues("[]").map(\.path) == ["theme"])
        #expect(try Self.issues(##"{"colors": {"surface1": "#FFF"}}"##).map(\.path) == ["colors.surface1"])
    }

    @Test func refusesTextThatCannotBeReadAndReportsWhatIsHardToRead() throws {
        // Dark text on Picky's dark surfaces: nothing could be read.
        let unreadable = try Self.issues(##"{"colors": {"textPrimary": {"dark": "#1B1D1C"}}}"##)
        #expect(!unreadable.isEmpty)
        #expect(unreadable.allSatisfy { $0.path == "colors.textPrimary" && $0.message.contains("dark appearance") })

        // Readable on every surface, yet under the recommended contrast: applied and reported.
        let dim = try PickyThemeValidator.validate(Self.json(##"{"colors": {"textPrimary": {"dark": "#7A7A7A"}}}"##))
        #expect(dim.report.unreadable.isEmpty)
        #expect(!dim.report.lowContrast.isEmpty)
        #expect(dim.report.lowContrast.allSatisfy { $0.foreground == .textPrimary && $0.dark && $0.ratio >= 3 && $0.ratio < 4.5 })
    }

    /// Each of these themes changes one color and leaves the text on it at Picky's value, so the words
    /// of a question, an approval, a dialog, or a dock row would vanish.
    @Test(arguments: [
        (##"{"colors": {"accentSubtle": {"dark": "#ECEEED"}}}"##, "textPrimary on accentSubtle"),
        (##"{"colors": {"hub.modal": {"dark": "#F1F2F4"}}}"##, "hub.textPrimary on hub.modal"),
        (##"{"colors": {"textSecondary": {"dark": "#171918"}}}"##, "textSecondary on surface1"),
        (##"{"colors": {"surface4": {"dark": "#ECEEED"}}}"##, "textPrimary on surface4"),
        // A see-through dock shell leaves its text on whatever the desktop shows.
        (##"{"colors": {"dockShellScrim": {"dark": "#17191833"}}}"##, "textPrimary on dockShellScrim"),
        // The description of a selected answer, in the color of the selection: every other pair still reads.
        (##"{"colors": {"accentSubtle": {"dark": "#777777"}, "textSecondary": {"dark": "#777777"}}}"##, "textSecondary on accentSubtle"),
        // A Hub row in the color of the Hub's warnings.
        (##"{"colors": {"hub.navHighlight": {"dark": "#F1A10D"}}}"##, "hub.warning on hub.navHighlight"),
    ])
    func refusesAColorThatHidesTheTextDrawnOnIt(theme: String, pair: String) throws {
        let found = try Self.issues(theme)
        #expect(found.contains { $0.message.hasPrefix(pair) }, "\(found)")
    }

    /// Colors the hand-picked list of pairs left out until the checks came from the table (2026-11-16):
    /// code colors, the lines a diff tints, and the Hub's success and danger tints.
    @Test(arguments: [
        (##"{"colors": {"syntax.comment": {"dark": "#171918"}}}"##, "syntax.comment on surface1"),
        (##"{"colors": {"diffDeletionBackground": {"light": "#333836"}}}"##, "textBody on diffDeletionBackground"),
        (##"{"colors": {"diffAdditionEmphasis": {"dark": "#D4D8D6"}}}"##, "textBody on diffAdditionEmphasis"),
        (##"{"colors": {"hub.dangerTint": {"light": "#131419"}}}"##, "hub.textPrimary on hub.dangerTint"),
        (##"{"colors": {"hub.successBackground": {"dark": "#F1F2F4"}}}"##, "hub.textPrimary on hub.successBackground"),
        (##"{"colors": {"floatingGradientPurple": {"dark": "#171918"}}}"##, "floatingGradientPurple on surface1"),
    ])
    func refusesColorsTheHandPickedListLeftOut(theme: String, pair: String) throws {
        let found = try Self.issues(theme)
        #expect(found.contains { $0.message.hasPrefix(pair) }, "\(found)")
    }

    @Test func aColorThatFollowsAnotherIsFoldedIntoItsCauseOrNamedWithIt() throws {
        // The dock shell follows surface1. A surface1 no text can be read on is said once, for surface1.
        let folded = try Self.issues(##"{"colors": {"surface1": {"dark": "#ECEEED"}}}"##)
        #expect(folded.contains { $0.message.hasPrefix("textPrimary on surface1 has") }, "\(folded)")
        #expect(!folded.contains { $0.message.contains("dockShellScrim") }, "\(folded)")

        // The changed words of a removed line follow `destructive`, which carries no text itself, so the
        // pair is named together with what it follows.
        let named = try PickyThemeValidator.validate(Self.json(##"{"colors": {"destructive": {"light": "#4A4F55"}}}"##)).report
        #expect(
            named.lowContrast.contains { $0.message.hasPrefix("syntax.comment on diffDeletionEmphasis (follows destructive) has") },
            "\(named.lowContrast.map(\.message))")
    }

    /// Text the system colors itself (native controls, the hint of a text field, a label left at its
    /// default) is dark in light appearance and light in dark, whatever the theme says. A theme that
    /// puts dark backgrounds into light appearance would hide it, and no token pair shows that: this is
    /// the theme of the 2026-11-16 review, which the checks used to accept.
    @Test func refusesBackgroundsOnTheWrongEndOfTheScaleForTheirAppearance() throws {
        let darkDockInLightAppearance = """
        {"colors": {
          "surface1": {"light": "#0B0D10"}, "surface2": {"light": "#101317"}, "surface3": {"light": "#15181D"},
          "surface4": {"light": "#1A1E24"}, "accentSubtle": {"light": "#3B82F620"},
          "textPrimary": {"light": "#F3F4F6"}, "textBody": {"light": "#E5E7EB"}, "textSecondary": {"light": "#CBD5E1"},
          "textTertiary": {"light": "#94A3B8"}, "accentText": {"light": "#93C5FD"}, "successText": {"light": "#6EE7B7"},
          "codeText": {"light": "#BFDBFE"}, "info": {"light": "#93C5FD"}, "cautionText": {"light": "#FDE68A"}
        }}
        """
        let found = try Self.issues(darkDockInLightAppearance)
        #expect(found.first?.path == "colors.surface1.light")
        #expect(found.first?.message.hasPrefix("surface1 is too dark for light appearance") == true, "\(found)")
        // One finding per color the theme has to move, not one per background that follows it.
        #expect(found.map(\.path).filter { $0.hasSuffix(".light") } == [
            "colors.surface1.light", "colors.surface2.light", "colors.surface3.light", "colors.surface4.light",
        ])

        // The same colors where they belong are a theme.
        let darkValues = darkDockInLightAppearance.replacingOccurrences(of: "\"light\"", with: "\"dark\"")
        #expect(try Self.issues(darkValues).isEmpty)

        // And the other way around: a white Hub in dark appearance.
        let brightHub = try Self.issues(##"{"colors": {"hub.canvas": {"dark": "#FFFFFF"}}}"##)
        #expect(brightHub.contains { $0.path == "colors.hub.canvas.dark" && $0.message.hasPrefix("hub.canvas is too bright for dark appearance") }, "\(brightHub)")

        // A place whose every text is a token is free of the rule: a dark diff line in light appearance
        // fails on the code colors drawn on it, not on the system's text.
        let darkCode = try Self.issues(##"{"colors": {"diffAdditionBackground": {"light": "#0B0D10"}}}"##)
        #expect(!darkCode.contains { $0.message.contains("for light appearance") }, "\(darkCode)")
    }

    @Test func judgesTextOverWhatIsReallyUnderItsSurface() throws {
        // A dark Hub in light appearance with a see-through sidebar: white text over black. Laid over the
        // dock's light background instead, the same text would count as unreadable.
        let hub = PickyThemePalette(document: PickyThemeDocument(colors: [
            "hub.canvas": .adaptive(light: "#000000", dark: nil), "hub.surface": .adaptive(light: "#00000000", dark: nil),
            "hub.textPrimary": .adaptive(light: "#FFFFFF", dark: nil),
        ]))
        #expect(PickyThemeReport.contrast(of: .hubTextPrimary, over: [.hubSurface, .hubCanvas], in: hub, dark: false) > 20)

        // A see-through dock shell leaves its text on the desktop. Gray text clears 3:1 on a black and on
        // a white desktop, and vanishes on a gray one: the worst backdrop counts.
        let found = try Self.issues(##"""
        {"colors": {"dockShellScrim": {"dark": "#00000000"}, "textPrimary": {"dark": "#909090"}, "textSecondary": {"dark": "#909090"}}}
        """##)
        #expect(found.contains { $0.message.hasPrefix("textPrimary on dockShellScrim has a contrast of 1.0") }, "\(found)")
    }

    @Test func refusesAVersionNoIntegerHoldsInsteadOfCrashing() throws {
        #expect(try Self.issues(##"{"schemaVersion": 1e20, "colors": {}}"##).map(\.path) == ["schemaVersion"])
        #expect(try Self.issues(##"{"schemaVersion": 1.5, "colors": {}}"##).map(\.path) == ["schemaVersion"])
    }

    @Test func reportsStatusColorsThatLookAlike() throws {
        // An amber "destructive" next to Picky's amber "warning".
        let result = try PickyThemeValidator.validate(Self.json(##"{"colors": {"destructive": "#E0A020"}}"##))
        #expect(result.report.lookAlikes == [
            PickyThemeLookAlike(first: .destructive, second: .warning, dark: false),
            PickyThemeLookAlike(first: .destructive, second: .warning, dark: true),
        ])
    }

    @Test func reportsAControlRecoloredInPart() throws {
        let result = try PickyThemeValidator.validate(Self.json(##"{"colors": {"accent": "#B45309", "accentHover": "#92400E"}}"##))
        #expect(result.report.partialFamilies == [
            PickyThemePartialFamily(changed: [.accent, .accentHover], unchanged: [.accentText, .accentSubtle]),
        ])
    }

    // MARK: - Resolving

    @Test func colorsThatFollowAnotherFollowItsThemeValueUnlessSet() {
        let followed = PickyThemePalette(document: PickyThemeDocument(colors: ["success": .uniform("#00AA55")]))
        #expect(followed.color(.diffAdditionBackground, dark: false).hex == "#00AA5529")
        #expect(followed.color(.diffAdditionBackground, dark: true).hex == "#00AA5521")
        #expect(!followed.isCustomized(.diffAdditionBackground, dark: true))

        let set = PickyThemePalette(document: PickyThemeDocument(colors: [
            "success": .uniform("#00AA55"), "diffAdditionBackground": .uniform("#11223344"),
        ]))
        #expect(set.color(.diffAdditionBackground, dark: true).hex == "#11223344")
    }

    /// Hub prose got its own color after themes existed; a theme that only set the Hub's text color still
    /// colors it, slightly faded, until the theme names `hub.textBody` itself.
    @Test func hubProseFollowsTheHubTextColorOfOlderThemes() {
        let older = PickyThemePalette(document: PickyThemeDocument(colors: ["hub.textPrimary": .uniform("#204080")]))
        #expect(older.color(.hubTextBody, dark: false).hex == "#204080E3")
        #expect(older.color(.hubTextBody, dark: true).hex == "#204080E3")

        let own = PickyThemePalette(document: PickyThemeDocument(colors: [
            "hub.textPrimary": .uniform("#204080"), "hub.textBody": .uniform("#303030"),
        ]))
        #expect(own.color(.hubTextBody, dark: true).hex == "#303030")
    }

    /// A part that got a color of its own draws what it drew before: the general color it used, in each
    /// appearance, at the opacity it applied itself. So a theme that only knows the general colors still
    /// recolors the part.
    @Test func aPartFollowsTheGeneralColorItUsedToDraw() {
        // The message field with the keyboard drew surface1 in light appearance and surface3 in dark.
        let surfaces = PickyThemePalette(document: PickyThemeDocument(colors: [
            "surface1": .uniform("#101010"), "surface2": .uniform("#204060"), "surface3": .uniform("#303030"),
        ]))
        #expect(surfaces.color(.composerBackground, dark: false).hex == "#101010")
        #expect(surfaces.color(.composerBackground, dark: true).hex == "#303030")
        // At rest it drew surface2 at 55%.
        #expect(surfaces.color(.composerBackgroundIdle, dark: true).hex == "#2040608C")
        #expect(surfaces.source(of: .composerBackground, dark: true) == .surface3)

        let text = PickyThemePalette(document: PickyThemeDocument(colors: ["textPrimary": .uniform("#C02080"), "accentText": .uniform("#208040")]))
        #expect(text.color(.composerText, dark: false).hex == "#C02080")
        #expect(text.color(.link, dark: true).hex == "#208040")

        // The part's own key wins, and from then on the part decides its own color.
        let own = PickyThemePalette(document: PickyThemeDocument(colors: ["textPrimary": .uniform("#C02080"), "composer.text": .uniform("#112233")]))
        #expect(own.color(.composerText, dark: false).hex == "#112233")
        #expect(own.source(of: .composerText, dark: false) == .composerText)
    }

    @Test func storedThemeFromAnotherVersionDrawsWhatThisOneCanRead() throws {
        let stored = Data(##"{"schemaVersion": 7, "colors": {"surface1": "#FDF6E3", "sidebar.glow": "#FF00FF", "surface2": "tomato"}, "radius": {"panel": 4}}"##.utf8)
        let document = try JSONDecoder().decode(PickyThemeDocument.self, from: stored)
        let palette = PickyThemePalette(document: document)

        #expect(palette.customizedTokens == [.surface1])
        #expect(palette.color(.surface2, dark: true) == PickyThemePalette.standard.color(.surface2, dark: true))

        // A color in a form this version does not know costs only that color, and a wrong type elsewhere costs nothing.
        let odd = Data(##"{"schemaVersion": "two", "name": 7, "colors": {"accent": "#B45309", "surface1": ["#FFFFFF"]}}"##.utf8)
        #expect(PickyThemePalette(document: try JSONDecoder().decode(PickyThemeDocument.self, from: odd)).customizedTokens == [.accent])
    }

    @Test func acceptedThemeIsStoredAndReadBackUnchanged() throws {
        let document = try PickyThemeDocument.parse(Self.json("""
        {"name": "Paper", "colors": {"surface1": "#FDF6E3", "accentText": {"light": "#1D4ED8", "dark": "#93C5FD"}, "info": {"dark": "#70B8FF"}}}
        """))
        let restored = try JSONDecoder().decode(PickyThemeDocument.self, from: JSONEncoder().encode(document))
        #expect(restored == document)
    }

    // MARK: - The live store

    private final class ChangeCounter: @unchecked Sendable {
        var count = 0
    }

    @MainActor
    private static func resolved(_ color: NSColor, dark: Bool) -> String {
        var result = ""
        NSAppearance(named: dark ? .darkAqua : .aqua)?.performAsCurrentDrawingAppearance {
            result = color.usingColorSpace(.sRGB).map {
                PickyThemeRGBA(red: $0.redComponent, green: $0.greenComponent, blue: $0.blueComponent, alpha: $0.alphaComponent).hex
            } ?? "unresolved"
        }
        return result
    }

    @MainActor
    @Test func applyingAThemeTellsSwiftUIAndRepaintsWhatAppKitAlreadyHolds() {
        let store = PickyThemeStore()
        // What an AppKit surface keeps: the color it was handed before the theme changed.
        let held = NSColor(store.color(.surface1))
        #expect(Self.resolved(held, dark: true) == "#171918")

        let changes = ChangeCounter()
        withObservationTracking({ _ = store.color(.surface1) }, onChange: { changes.count += 1 })
        store.apply(PickyThemeDocument(name: "Paper", colors: ["surface1": .adaptive(light: "#FDF6E3", dark: "#002B36")]))

        // SwiftUI: the read was tracked, and the value is a new one, so a view resolves it again.
        #expect(changes.count == 1)
        #expect(NSColor(store.color(.surface1)) !== held)
        #expect(Self.resolved(NSColor(store.color(.surface1)), dark: false) == "#FDF6E3")
        // AppKit: the color handed out earlier draws the new theme on its next redraw.
        #expect(Self.resolved(held, dark: true) == "#002B36")
        #expect(store.document?.name == "Paper")

        store.apply(nil)
        #expect(Self.resolved(held, dark: true) == "#171918")
        #expect(store.document == nil)
        #expect(store.revision == 2)

        // The look already on screen is not drawn again.
        store.apply(nil)
        #expect(store.revision == 2)
    }
}
