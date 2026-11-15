//
//  PickyThemeColor.swift
//  Picky
//
//  The color value a theme stores, and the contrast math its checks use.
//

import Foundation

/// One sRGB color with alpha.
nonisolated struct PickyThemeRGBA: Equatable, Sendable {
    var red: Double
    var green: Double
    var blue: Double
    var alpha: Double

    init(red: Double, green: Double, blue: Double, alpha: Double = 1) {
        self.red = red
        self.green = green
        self.blue = blue
        self.alpha = alpha
    }

    /// Reads `#RRGGBB` or `#RRGGBBAA`. Anything else, such as a color name or a three-digit short form, is nil.
    init?(hex: String) {
        let text = hex.trimmingCharacters(in: .whitespaces)
        guard text.hasPrefix("#") else { return nil }
        let digits = text.dropFirst()
        guard digits.count == 6 || digits.count == 8, let value = UInt64(digits, radix: 16) else { return nil }
        let rgb = digits.count == 8 ? value >> 8 : value
        red = Double((rgb >> 16) & 0xFF) / 255
        green = Double((rgb >> 8) & 0xFF) / 255
        blue = Double(rgb & 0xFF) / 255
        alpha = digits.count == 8 ? Double(value & 0xFF) / 255 : 1
    }

    /// `#RRGGBB`, or `#RRGGBBAA` when the color is not opaque.
    var hex: String {
        let channels = [red, green, blue].map(Self.byte)
        let alphaByte = Self.byte(alpha)
        let rgb = channels.map { String(format: "%02X", $0) }.joined()
        return alphaByte == 255 ? "#\(rgb)" : "#\(rgb)\(String(format: "%02X", alphaByte))"
    }

    /// The same color with its alpha multiplied by `factor`.
    func fading(to factor: Double) -> PickyThemeRGBA {
        PickyThemeRGBA(red: red, green: green, blue: blue, alpha: alpha * factor)
    }

    /// What this color looks like on top of `backdrop`, as one opaque color when the backdrop is opaque.
    func composited(over backdrop: PickyThemeRGBA) -> PickyThemeRGBA {
        let outAlpha = alpha + backdrop.alpha * (1 - alpha)
        guard outAlpha > 0 else { return PickyThemeRGBA(red: 0, green: 0, blue: 0, alpha: 0) }
        func mix(_ top: Double, _ bottom: Double) -> Double {
            (top * alpha + bottom * backdrop.alpha * (1 - alpha)) / outAlpha
        }
        return PickyThemeRGBA(
            red: mix(red, backdrop.red), green: mix(green, backdrop.green), blue: mix(blue, backdrop.blue), alpha: outAlpha)
    }

    /// WCAG relative luminance of the color, ignoring alpha.
    var relativeLuminance: Double {
        func linear(_ channel: Double) -> Double {
            channel <= 0.04045 ? channel / 12.92 : pow((channel + 0.055) / 1.055, 2.4)
        }
        return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue)
    }

    /// WCAG contrast ratio between two opaque colors, from 1 (same) to 21 (black on white).
    static func contrastRatio(_ first: PickyThemeRGBA, _ second: PickyThemeRGBA) -> Double {
        let lighter = max(first.relativeLuminance, second.relativeLuminance)
        let darker = min(first.relativeLuminance, second.relativeLuminance)
        return (lighter + 0.05) / (darker + 0.05)
    }

    private static func byte(_ value: Double) -> Int {
        Int((min(max(value, 0), 1) * 255).rounded())
    }
}
