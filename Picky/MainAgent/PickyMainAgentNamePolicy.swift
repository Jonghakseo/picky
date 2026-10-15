//
//  PickyMainAgentNamePolicy.swift
//  Picky
//
//  Input policy for the user-chosen main-agent display name. The TypeScript
//  twin lives in `agentd/src/domain/main-agent-name.ts`; both sides are
//  checked against `contracts/main-agent-name/cases.json`.
//

import Foundation

/// The product stays "Picky". Only the name the user gives the main agent is
/// governed here. The name is display data: it never decides permissions or
/// routing, so duplicates (including `Picky` and `Pickle`) are allowed.
nonisolated enum PickyMainAgentNamePolicy {
    static let defaultName = "Picky"
    /// Extended grapheme clusters.
    static let maximumGraphemeCount = 24
    /// UTF-8 bytes after NFC normalization.
    static let maximumByteCount = 256

    enum ValidationError: String, Error, Equatable, LocalizedError, Sendable {
        case empty
        case tooLong
        case invalidCharacters
        case tooLarge

        var errorDescription: String? {
            L10n.t("mainAgent.name.validation.\(rawValue)")
        }
    }

    /// NFC, trim Unicode White_Space at both ends, then validate. An empty
    /// result is an error: clearing the field never silently becomes `Picky`.
    static func normalize(_ raw: String) throws -> String {
        let composed = raw.precomposedStringWithCanonicalMapping
        let trimmed = trimmed(composed.unicodeScalars)
        guard !trimmed.isEmpty else { throw ValidationError.empty }
        if trimmed.contains(where: isForbiddenScalar) { throw ValidationError.invalidCharacters }
        var scalars = String.UnicodeScalarView()
        scalars.append(contentsOf: trimmed)
        let name = String(scalars)
        if name.count > maximumGraphemeCount { throw ValidationError.tooLong }
        if name.utf8.count > maximumByteCount { throw ValidationError.tooLarge }
        return name
    }

    /// Display fallback for legacy or hand-edited data. New input must go
    /// through `normalize` and be rejected instead.
    static func displayName(_ raw: String?) -> String {
        guard let raw, let name = try? normalize(raw) else { return defaultName }
        return name
    }

    // MARK: - Scalar classes

    /// Unicode `White_Space`. Foundation's `CharacterSet.whitespaces` and
    /// JavaScript's `trim()` both differ from this set, so it is spelled out.
    static func isUnicodeWhiteSpace(_ scalar: Unicode.Scalar) -> Bool {
        switch scalar.value {
        case 0x0009...0x000D, 0x0020, 0x0085, 0x00A0, 0x1680,
             0x2000...0x200A, 0x2028, 0x2029, 0x202F, 0x205F, 0x3000:
            true
        default:
            false
        }
    }

    /// C0/DEL/C1 controls, line and paragraph separators, and bidi
    /// override/embedding/isolate controls. ZWJ and variation selectors stay
    /// allowed so emoji sequences survive.
    static func isForbiddenScalar(_ scalar: Unicode.Scalar) -> Bool {
        switch scalar.value {
        case 0x0000...0x001F, 0x007F...0x009F, 0x2028, 0x2029,
             0x202A...0x202E, 0x2066...0x2069:
            true
        default:
            false
        }
    }

    private static func trimmed(_ scalars: String.UnicodeScalarView) -> ArraySlice<Unicode.Scalar> {
        let all = Array(scalars)
        var start = all.startIndex
        var end = all.endIndex
        while start < end, isUnicodeWhiteSpace(all[start]) { start += 1 }
        while end > start, isUnicodeWhiteSpace(all[end - 1]) { end -= 1 }
        return all[start..<end]
    }
}
