//
//  PickyThemeSettings.swift
//  Picky
//
//  The `ui.theme` setting: how a theme arrives from `picky ui-theme-apply` (or `picky settings-set`)
//  and what Picky answers with.
//

import Foundation

nonisolated enum PickyThemeSettings {
    static let key = "ui.theme"

    /// Values that mean "Picky's own look" instead of a theme.
    private static let standardLookWords: Set<String> = ["default", "reset", "none"]

    /// Reads the value someone set `ui.theme` to. A theme object is checked in full
    /// (`PickyThemeValidator`); nil is Picky's own look.
    static func document(from value: JSONValue) throws -> PickyThemeDocument? {
        switch value {
        case .null:
            return nil
        case .string(let word) where standardLookWords.contains(word.lowercased()):
            return nil
        case .object:
            do {
                return try PickyThemeValidator.validate(value).document
            } catch let error as PickyThemeValidationError {
                throw PickySettingsCLIExposureError(
                    code: "UI_THEME_INVALID",
                    message: "The theme was not applied.\n" + (error.errorDescription ?? ""))
            }
        default:
            throw PickySettingsCLIExposureError(
                code: "UI_THEME_INVALID",
                message: "ui.theme takes a theme object, or \"default\" for Picky's own look.")
        }
    }

    static func json(_ document: PickyThemeDocument?) -> JSONValue {
        guard let document else { return .null }
        var object: [String: JSONValue] = [
            "schemaVersion": .number(Double(document.schemaVersion)),
            "colors": .object(document.colors.mapValues { entry in
                switch entry {
                case .uniform(let value):
                    return .string(value)
                case .adaptive(let light, let dark):
                    var pair: [String: JSONValue] = [:]
                    if let light { pair["light"] = .string(light) }
                    if let dark { pair["dark"] = .string(dark) }
                    return .object(pair)
                }
            }),
        ]
        if !document.images.isEmpty { object["images"] = .object(document.images.mapValues(\.json)) }
        if let name = document.name { object["name"] = .string(name) }
        return .object(object)
    }

    /// What whoever applied the theme reads back: what changed and what is hard to read.
    static func json(_ report: PickyThemeReport) -> JSONValue {
        func finding(_ finding: PickyThemeContrastFinding) -> JSONValue {
            .object([
                "foreground": .string(finding.foreground.key),
                "background": .string(finding.background.key),
                "appearance": .string(finding.appearanceName),
                "ratio": .number((finding.ratio * 100).rounded() / 100),
                "recommended": .number(finding.minimum),
            ])
        }
        return .object([
            "name": report.name.map(JSONValue.string) ?? .null,
            "customized": .array(report.customized.map { .string($0.key) }),
            "tokenCount": .number(Double(PickyColorToken.allCases.count)),
            "imageCount": .number(Double(PickyImageSlot.allCases.count)),
            "images": .array(report.images.keys.sorted().compactMap { key in
                guard let source = report.images[key] else { return nil }
                return .object(["slot": .string(key), "kind": .string(source.file == nil ? "symbol" : "file"),
                                "rendering": .string(source.rendering.rawValue)])
            }),
            "lowContrast": .array(report.lowContrast.map(finding)),
            "lookAlike": .array(report.lookAlikes.map { pair in
                .object([
                    "first": .string(pair.first.key),
                    "second": .string(pair.second.key),
                    "appearance": .string(pair.dark ? "dark" : "light"),
                ])
            }),
            "partlyChanged": .array(report.partialFamilies.map { family in
                .object([
                    "changed": .array(family.changed.map { .string($0.key) }),
                    "unchanged": .array(family.unchanged.map { .string($0.key) }),
                ])
            }),
        ])
    }

    static func imageSlotsJSON(document: PickyThemeDocument?) -> JSONValue {
        .array(PickyImageSlot.allCases.map { slot in
            .object([
                "key": .string(slot.key), "summary": .string(slot.summary),
                "customized": .bool(document?.images[slot.key] != nil),
                "fallback": slot.fallback.map { .string($0.key) } ?? .null,
            ])
        })
    }

    /// Every themable color: the value it has now, the value Picky gives it, what it paints, what it
    /// follows, and the colors it has to stay readable with.
    static func tokensJSON(palette: PickyThemePalette) -> JSONValue {
        let standard = PickyThemePalette.standard
        var readOn: [Int: [JSONValue]] = [:]
        var carries: [Int: [JSONValue]] = [:]
        for pair in PickyColorToken.readingPairs {
            guard let background = pair.backgrounds.first else { continue }
            readOn[pair.text.rawValue, default: []].append(.string(background.key))
            carries[background.rawValue, default: []].append(.string(pair.text.key))
        }
        return .array(PickyColorToken.definitions.map { definition in
            let token = definition.token
            var object: [String: JSONValue] = [
                "token": .string(definition.key),
                "group": .string(definition.group.rawValue),
                "kind": .string(definition.roles.first?.name ?? PickyColorTokenRole.fill.name),
                "summary": .string(definition.summary),
                "light": .string(palette.color(token, dark: false).hex),
                "dark": .string(palette.color(token, dark: true).hex),
                "defaultLight": .string(standard.color(token, dark: false).hex),
                "defaultDark": .string(standard.color(token, dark: true).hex),
                "customized": .bool(palette.isCustomized(token, dark: false) || palette.isCustomized(token, dark: true)),
            ]
            if let follows = definition.value.followsDescription { object["follows"] = .string(follows) }
            // A text has to stay readable on each of these; a background has to keep each of these readable.
            if let backgrounds = readOn[token.rawValue] { object["readOn"] = .array(backgrounds) }
            if let texts = carries[token.rawValue] { object["carries"] = .array(texts) }
            return .object(object)
        })
    }
}
