//
//  PickyThemeDocument.swift
//  Picky
//
//  A theme as a person or an agent writes it: a name and the colors it changes.
//  Colors it leaves out keep Picky's own values.
//

import Foundation

/// A color a theme sets: one value for both appearances, or one for each.
nonisolated enum PickyThemeColorEntry: Codable, Equatable, Sendable {
    case uniform(String)
    case adaptive(light: String?, dark: String?)

    private enum CodingKeys: String, CodingKey {
        case light, dark
    }

    init(from decoder: Decoder) throws {
        if let single = try? decoder.singleValueContainer().decode(String.self) {
            self = .uniform(single)
            return
        }
        let container = try decoder.container(keyedBy: CodingKeys.self)
        self = .adaptive(
            light: try container.decodeIfPresent(String.self, forKey: .light),
            dark: try container.decodeIfPresent(String.self, forKey: .dark))
    }

    func encode(to encoder: Encoder) throws {
        switch self {
        case .uniform(let value):
            var container = encoder.singleValueContainer()
            try container.encode(value)
        case .adaptive(let light, let dark):
            var container = encoder.container(keyedBy: CodingKeys.self)
            try container.encodeIfPresent(light, forKey: .light)
            try container.encodeIfPresent(dark, forKey: .dark)
        }
    }

    func value(dark: Bool) -> String? {
        switch self {
        case .uniform(let value): value
        case .adaptive(let light, let darkValue): dark ? darkValue : light
        }
    }
}

nonisolated struct PickyThemeDocument: Codable, Equatable, Sendable {
    static let currentSchemaVersion = 1

    var schemaVersion: Int
    var name: String?
    /// Token key (`PickyColorToken.key`) to the color the theme draws there.
    var colors: [String: PickyThemeColorEntry]
    var images: [String: PickyThemeImageSource]

    init(schemaVersion: Int = PickyThemeDocument.currentSchemaVersion, name: String? = nil, colors: [String: PickyThemeColorEntry], images: [String: PickyThemeImageSource] = [:]) {
        self.schemaVersion = schemaVersion
        self.name = name
        self.colors = colors
        self.images = images
    }

    private enum CodingKeys: String, CodingKey {
        case schemaVersion, name, colors, images
    }

    private struct LossyColorEntry: Decodable {
        let entry: PickyThemeColorEntry?

        init(from decoder: Decoder) throws {
            entry = try? PickyThemeColorEntry(from: decoder)
        }
    }

    /// Reads a theme Picky saved earlier. A stored theme may come from another version of Picky,
    /// so missing fields take their defaults; `PickyThemePalette` skips colors it does not know.
    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        schemaVersion = (try? container.decodeIfPresent(Int.self, forKey: .schemaVersion)) ?? Self.currentSchemaVersion
        name = (try? container.decodeIfPresent(String.self, forKey: .name)) ?? nil
        // One color in a form this version cannot read must not take the rest of the theme with it.
        colors = ((try? container.decodeIfPresent([String: LossyColorEntry].self, forKey: .colors)) ?? [:])
            .compactMapValues(\.entry)
        images = [:]
        if let entries = try? container.decode([String: JSONValue].self, forKey: .images) {
            for (key, value) in entries where PickyImageSlot(key: key) != nil {
                var issues: [PickyThemeIssue] = []
                if let source = PickyThemeImageSource.parse(value, path: "images.\(key)", issues: &issues) {
                    images[key] = source
                }
            }
        }
    }
}

/// One thing wrong with a theme someone asked Picky to apply.
nonisolated struct PickyThemeIssue: Equatable, Sendable {
    /// Where in the document, such as `colors.surface1.dark`.
    let path: String
    let message: String
}

/// Why a theme was not applied. The message lists every issue, one per line, so an agent can fix them all in one pass.
nonisolated struct PickyThemeValidationError: LocalizedError, Equatable {
    let issues: [PickyThemeIssue]

    var errorDescription: String? {
        issues.map { "\($0.path): \($0.message)" }.joined(separator: "\n")
    }
}

nonisolated extension PickyThemeDocument {
    private static let colorFormatHint = "Use #RRGGBB or #RRGGBBAA."
    private static let maximumNameLength = 80

    /// Reads a theme someone asks Picky to apply. Unlike a stored theme, nothing is skipped:
    /// an unknown color name or a malformed value refuses the whole document, because a theme
    /// that silently drops what it could not read looks applied while it is not.
    static func parse(_ json: JSONValue) throws -> PickyThemeDocument {
        guard case .object(let root) = json else {
            throw PickyThemeValidationError(issues: [.init(path: "theme", message: "A theme is a JSON object with name and colors.")])
        }
        var issues: [PickyThemeIssue] = []

        for key in root.keys.sorted() where !["schemaVersion", "name", "colors", "images"].contains(key) {
            issues.append(.init(path: key, message: "Unknown field. A theme has name, colors, images, and schemaVersion."))
        }

        var schemaVersion = currentSchemaVersion
        if let value = root["schemaVersion"] {
            // `Int(exactly:)` is nil for a fraction and for a number no Int holds; `Int(_:)` would trap on 1e20.
            if case .number(let number) = value, let version = Int(exactly: number), version >= 1 {
                schemaVersion = version
                if schemaVersion > currentSchemaVersion {
                    issues.append(.init(
                        path: "schemaVersion",
                        message: "This theme is for a newer Picky (schema \(schemaVersion)). This Picky reads schema \(currentSchemaVersion)."))
                }
            } else {
                issues.append(.init(path: "schemaVersion", message: "Use the number \(currentSchemaVersion)."))
            }
        }

        var name: String?
        if let value = root["name"], !value.isNull {
            if case .string(let text) = value,
               !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
               text.count <= maximumNameLength {
                name = text.trimmingCharacters(in: .whitespacesAndNewlines)
            } else {
                issues.append(.init(path: "name", message: "Use a name of 1 to \(maximumNameLength) characters."))
            }
        }

        var colors: [String: PickyThemeColorEntry] = [:]
        if let value = root["colors"] {
            if case .object(let entries) = value {
                for key in entries.keys.sorted() {
                    guard let entry = entries[key] else { continue }
                    guard PickyColorToken(key: key) != nil else {
                        issues.append(.init(path: "colors.\(key)", message: unknownColorMessage(for: key)))
                        continue
                    }
                    if let parsed = parseEntry(entry, path: "colors.\(key)", issues: &issues) {
                        colors[key] = parsed
                    }
                }
            } else {
                issues.append(.init(path: "colors", message: "Use an object of color name to color."))
            }
        }

        var images: [String: PickyThemeImageSource] = [:]
        if let value = root["images"] {
            if case .object(let entries) = value {
                for key in entries.keys.sorted() {
                    guard let entry = entries[key] else { continue }
                    guard PickyImageSlot(key: key) != nil else {
                        let nearest = PickyImageSlot.allCases.min {
                            editDistance(key.lowercased(), $0.key.lowercased()) < editDistance(key.lowercased(), $1.key.lowercased())
                        }
                        let hint: String
                        if let nearest, editDistance(key.lowercased(), nearest.key.lowercased()) <= max(2, key.count / 3) {
                            hint = " Did you mean \(nearest.key)?"
                        } else {
                            hint = " picky ui-theme-tokens lists the image slots."
                        }
                        issues.append(.init(path: "images.\(key)", message: "Unknown image slot." + hint))
                        continue
                    }
                    images[key] = PickyThemeImageSource.parse(entry, path: "images.\(key)", issues: &issues)
                    if key == PickyImageSlot.menuBar.key, images[key]?.rendering == .original {
                        issues.append(.init(path: "images.\(key).rendering", message: "The menu bar icon is always drawn as a template."))
                    }
                }
            } else {
                issues.append(.init(path: "images", message: "Use an object of image slot to file or symbol."))
            }
        }
        guard issues.isEmpty else { throw PickyThemeValidationError(issues: issues) }
        return PickyThemeDocument(schemaVersion: schemaVersion, name: name, colors: colors, images: images)
    }

    private static func parseEntry(
        _ value: JSONValue, path: String, issues: inout [PickyThemeIssue]
    ) -> PickyThemeColorEntry? {
        switch value {
        case .string(let hex):
            guard PickyThemeRGBA(hex: hex) != nil else {
                issues.append(.init(path: path, message: "\"\(hex)\" is not a color. \(colorFormatHint)"))
                return nil
            }
            return .uniform(hex)
        case .object(let pair):
            var valid = true
            for key in pair.keys.sorted() where key != "light" && key != "dark" {
                issues.append(.init(path: "\(path).\(key)", message: "Unknown appearance. Use light and dark."))
                valid = false
            }
            func hex(_ appearance: String) -> String? {
                guard let value = pair[appearance] else { return nil }
                guard case .string(let hex) = value, PickyThemeRGBA(hex: hex) != nil else {
                    issues.append(.init(path: "\(path).\(appearance)", message: "Not a color. \(colorFormatHint)"))
                    valid = false
                    return nil
                }
                return hex
            }
            let light = hex("light")
            let dark = hex("dark")
            if valid, light == nil, dark == nil {
                issues.append(.init(path: path, message: "Give light, dark, or both."))
                valid = false
            }
            return valid ? .adaptive(light: light, dark: dark) : nil
        default:
            issues.append(.init(path: path, message: "Use a color string, or an object with light and dark. \(colorFormatHint)"))
            return nil
        }
    }

    private static func unknownColorMessage(for key: String) -> String {
        let nearest = PickyColorToken.definitions
            .map { (key: $0.key, distance: editDistance(key.lowercased(), $0.key.lowercased())) }
            .min { $0.distance < $1.distance }
        if let nearest, nearest.distance <= max(2, key.count / 3) {
            return "Unknown color. Did you mean \(nearest.key)?"
        }
        return "Unknown color. `picky ui-theme-tokens` lists the names."
    }

    private static func editDistance(_ first: String, _ second: String) -> Int {
        let a = Array(first), b = Array(second)
        guard !a.isEmpty else { return b.count }
        guard !b.isEmpty else { return a.count }
        var previous = Array(0...b.count)
        for (i, left) in a.enumerated() {
            var current = [i + 1]
            for (j, right) in b.enumerated() {
                current.append(min(previous[j + 1] + 1, current[j] + 1, previous[j] + (left == right ? 0 : 1)))
            }
            previous = current
        }
        return previous[b.count]
    }
}

private nonisolated extension JSONValue {
    var isNull: Bool {
        if case .null = self { return true }
        return false
    }
}
