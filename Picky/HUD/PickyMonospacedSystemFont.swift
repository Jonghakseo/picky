//
//  PickyMonospacedSystemFont.swift
//  Picky
//
//  `NSFont.monospacedSystemFont(ofSize:weight:)` is declared nonnull, but on
//  macOS 27.0.1 (26A434) it intermittently returns nil. Swift never checks an
//  imported nonnull return, so the nil lands in a text attributes dictionary and
//  CoreText throws NSInvalidArgumentException ("attempt to insert nil object
//  from objects[0]") in `NSString.size(withAttributes:)`.
//
//  It happens when text was laid out with a monospaced system font, that
//  instance was released, and the next call asks for the same face again. The
//  other system fonts (`systemFont`, `monospacedDigitSystemFont`, named fonts)
//  are not affected. Two defenses, both needed:
//  - keep each (size, weight) font alive so the lookup never races a released
//    instance, which also stops drawing code from rebuilding the font per line;
//  - treat a nil result as a miss and retry, then fall back to a font that can
//    always be built, instead of letting nil reach CoreText.
//

import AppKit

enum PickyMonospacedSystemFont {
    private struct Key: Hashable {
        let size: CGFloat
        let weight: CGFloat
    }

    private static var cache: [Key: NSFont] = [:]

    static func font(ofSize size: CGFloat, weight: NSFont.Weight = .regular) -> NSFont {
        let key = Key(size: size, weight: weight.rawValue)
        if let cached = cache[key] { return cached }
        for _ in 0..<5 {
            let font = NSFont.monospacedSystemFont(ofSize: size, weight: weight)
            // The OS can hand back nil through this nonnull return. Test the raw
            // reference, because an optional binding on a nonnull type may be elided.
            if unsafeBitCast(font, to: Int.self) != 0 {
                cache[key] = font
                return font
            }
        }
        return NSFont.userFixedPitchFont(ofSize: size) ?? NSFont.systemFont(ofSize: size, weight: weight)
    }
}
