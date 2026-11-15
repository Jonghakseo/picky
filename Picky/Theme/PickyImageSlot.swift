import Foundation

/// Public image names used in a theme document.
nonisolated enum PickyImageSlot: String, CaseIterable, Sendable {
    case cursorNormal = "cursor.normal"
    case cursorBlink = "cursor.blink"
    case cursorHappy = "cursor.happy"
    case cursorWink = "cursor.wink"
    case cursorStartled = "cursor.startled"
    case pickle
    case pickleWaiting = "pickle.waiting"
    case pickleBlocked = "pickle.blocked"
    case pickleFailed = "pickle.failed"
    case menuBar = "logo.menuBar"
    case hub = "logo.hub"
    case hubSymbol = "logo.hubSymbol"

    var key: String { rawValue }
    init?(key: String) { self.init(rawValue: key) }

    var fallback: Self? {
        switch self {
        case .cursorBlink, .cursorHappy, .cursorWink, .cursorStartled: .cursorNormal
        case .pickleWaiting, .pickleBlocked, .pickleFailed: .pickle
        default: nil
        }
    }

    var assetName: String? {
        switch self {
        case .cursorNormal: "PickyCursorNormal"
        case .cursorBlink: "PickyCursorBlink"
        case .cursorHappy: "PickyCursorHappy"
        case .cursorWink: "PickyCursorWink"
        case .cursorStartled: "PickyCursorStartled"
        case .pickle: nil
        case .pickleWaiting: "PickleDockWait"
        case .pickleBlocked: "PickleDockBlocked"
        case .pickleFailed: "PickleDockHelp"
        case .menuBar: "PickyStatusBarIcon"
        case .hub: "PickyHubBrandLogo"
        case .hubSymbol: "PickyHubSymbol"
        }
    }

    init?(assetName: String) {
        guard let slot = Self.allCases.first(where: { $0.assetName == assetName }) else { return nil }
        self = slot
    }

    var summary: String {
        switch self {
        case .cursorNormal: "The pointer mascot and the Picky mark in conversations and the dock."
        case .cursorBlink: "The pointer mascot blinking."
        case .cursorHappy: "The pointer mascot listening or responding."
        case .cursorWink: "The pointer mascot processing."
        case .cursorStartled: "The pointer mascot reacting."
        case .pickle: "The Pickle glyph in the dock, conversations, and overlays."
        case .pickleWaiting: "A waiting Pickle in the dock."
        case .pickleBlocked: "A blocked Pickle in the dock."
        case .pickleFailed: "A failed Pickle in the dock."
        case .menuBar: "The menu bar icon, behind its unread badge."
        case .hub: "The Hub sidebar wordmark."
        case .hubSymbol: "The Hub dashboard symbol."
        }
    }
}

nonisolated struct PickyThemeImageSource: Codable, Equatable, Sendable {
    enum Rendering: String, Codable, Sendable { case template, original }
    var file: String?
    var symbol: String?
    var rendering: Rendering = .template

    private enum CodingKeys: String, CodingKey { case file, symbol, rendering }

    init(file: String? = nil, symbol: String? = nil, rendering: Rendering = .template) {
        self.file = file
        self.symbol = symbol
        self.rendering = rendering
    }

    init(from decoder: Decoder) throws {
        if let path = try? decoder.singleValueContainer().decode(String.self) {
            self.init(file: path)
            return
        }
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let file = try container.decodeIfPresent(String.self, forKey: .file)
        let symbol = try container.decodeIfPresent(String.self, forKey: .symbol)
        let rendering = try container.decodeIfPresent(Rendering.self, forKey: .rendering) ?? .template
        guard (file == nil) != (symbol == nil) else {
            throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "Use exactly one of file or symbol."))
        }
        self.init(file: file, symbol: symbol, rendering: rendering)
    }

    var json: JSONValue {
        var fields: [String: JSONValue] = ["rendering": .string(rendering.rawValue)]
        if let file { fields["file"] = .string(file) }
        if let symbol { fields["symbol"] = .string(symbol) }
        return .object(fields)
    }

    static func parse(_ value: JSONValue, path: String, issues: inout [PickyThemeIssue]) -> Self? {
        if case .string(let file) = value, !file.isEmpty { return Self(file: file) }
        guard case .object(let fields) = value else {
            issues.append(.init(path: path, message: "Use a file path, or an object with file or symbol."))
            return nil
        }
        let before = issues.count
        for key in fields.keys.sorted() where !["file", "symbol", "rendering"].contains(key) {
            issues.append(.init(path: "\(path).\(key)", message: "Unknown image field. Use file, symbol, and rendering."))
        }
        func text(_ key: String) -> String? {
            guard let value = fields[key] else { return nil }
            guard case .string(let text) = value, !text.isEmpty else {
                issues.append(.init(path: "\(path).\(key)", message: "Use a non-empty string."))
                return nil
            }
            return text
        }
        let file = text("file"), symbol = text("symbol")
        if (fields["file"] == nil) == (fields["symbol"] == nil) {
            issues.append(.init(path: path, message: "Use exactly one of file or symbol."))
        }
        var rendering = Rendering.template
        if let raw = fields["rendering"] {
            if case .string(let name) = raw, let parsed = Rendering(rawValue: name) {
                rendering = parsed
            } else {
                issues.append(.init(path: "\(path).rendering", message: "Use template or original."))
            }
        }
        return before == issues.count ? Self(file: file, symbol: symbol, rendering: rendering) : nil
    }
}
