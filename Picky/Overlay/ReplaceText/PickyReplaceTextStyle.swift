//
//  PickyReplaceTextStyle.swift
//  Picky
//
//  `[RECT: ... replaceText="..."]` draws a translation over the original text
//  as if the screen were already in the user's language. The style comes from
//  the pixels under the box: the most common edge color becomes the fill, the
//  glyph cores give the text color, and the line ink profile gives the size.
//

import AppKit
import CoreGraphics

/// Appearance sampled from the original text under one replaceText box.
struct PickyReplaceTextStyle: Equatable, Codable, Sendable {
    var background: PickyScreenshotSampleColor
    var foreground: PickyScreenshotSampleColor
    /// Estimated size of the original text, in points.
    var fontSize: CGFloat
    var isSemibold: Bool
    var lineCount: Int
    /// Baseline-to-baseline distance of a multi-line original, in points.
    var linePitch: CGFloat?
    /// The text sits in the middle of a button or chip.
    var isCentered: Bool
    /// Same-background room beside the box, in points, before another color starts.
    var leadingRoom: CGFloat
    var trailingRoom: CGFloat
}

/// Where a replaceText box stands in its pixel sample.
enum PickyReplaceTextAppearance: Equatable, Codable, Sendable {
    /// Capture in flight: draw nothing yet, so the box does not flash as a callout.
    case pending
    case sampled(PickyReplaceTextStyle)
    /// Capture failed or timed out: show the translation as a callout instead.
    case unavailable
}

/// RGBA8 sRGB pixels of a captured screen region.
struct PickyReplaceTextPixels {
    let width: Int
    let height: Int
    /// Pixels per point.
    let scale: CGFloat
    /// Top-left of the buffer in display-local points (top-left origin).
    let origin: CGPoint
    private let rgba: [UInt8]

    init?(width: Int, height: Int, scale: CGFloat, origin: CGPoint, rgba: [UInt8]) {
        guard width > 0, height > 0, scale > 0, rgba.count == width * height * 4 else { return nil }
        self.width = width
        self.height = height
        self.scale = scale
        self.origin = origin
        self.rgba = rgba
    }

    init?(image: CGImage, scale: CGFloat, origin: CGPoint) {
        let width = image.width
        let height = image.height
        var bytes = [UInt8](repeating: 0, count: width * height * 4)
        guard width > 0, height > 0, let space = CGColorSpace(name: CGColorSpace.sRGB) else { return nil }
        let drew = bytes.withUnsafeMutableBytes { buffer -> Bool in
            guard let base = buffer.baseAddress,
                  let context = CGContext(
                    data: base, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
                    space: space,
                    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue
                  ) else { return false }
            context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
            return true
        }
        guard drew else { return nil }
        self.init(width: width, height: height, scale: scale, origin: origin, rgba: bytes)
    }

    func color(x: Int, y: Int) -> PickyScreenshotSampleColor {
        let index = (y * width + x) * 4
        return PickyScreenshotSampleColor(
            red: Double(rgba[index]) / 255,
            green: Double(rgba[index + 1]) / 255,
            blue: Double(rgba[index + 2]) / 255
        )
    }

    /// Pixel bounds of a display-local point rect, clipped to the buffer.
    func pixelBounds(of rect: CGRect) -> (minX: Int, minY: Int, maxX: Int, maxY: Int)? {
        let minX = max(0, Int(((rect.minX - origin.x) * scale).rounded()))
        let minY = max(0, Int(((rect.minY - origin.y) * scale).rounded()))
        let maxX = min(width, Int(((rect.maxX - origin.x) * scale).rounded()))
        let maxY = min(height, Int(((rect.maxY - origin.y) * scale).rounded()))
        guard maxX - minX >= 2, maxY - minY >= 2 else { return nil }
        return (minX, minY, maxX, maxY)
    }
}

private extension PickyScreenshotSampleColor {
    func distance(to other: Self) -> Double {
        let red = red - other.red, green = green - other.green, blue = blue - other.blue
        return (red * red + green * green + blue * blue).squareRoot()
    }
}

enum PickyReplaceTextStyleAnalyzer {
    /// Below this distance from the background a box holds no text worth matching.
    static let minimumInkContrast = 0.1
    /// Latin x-height (SF) and CJK/Hangul ink height as a fraction of the font size.
    static let latinXHeightRatio: CGFloat = 0.53
    static let fullGlyphHeightRatio: CGFloat = 0.9
    /// Median vertical stroke width over font size at and above which text reads as semibold.
    static let semiboldStrokeRatio: CGFloat = 0.12
    static let fontSizeRange: ClosedRange<CGFloat> = 9...48

    /// `rect` is in display-local points with a top-left origin, like `pixels.origin`.
    static func analyze(_ pixels: PickyReplaceTextPixels, rect: CGRect) -> PickyReplaceTextStyle? {
        guard let bounds = pixels.pixelBounds(of: rect) else { return nil }
        let background = dominantEdgeColor(pixels, bounds: bounds)
        var maxDistance = 0.0
        for y in bounds.minY..<bounds.maxY {
            for x in bounds.minX..<bounds.maxX {
                maxDistance = max(maxDistance, pixels.color(x: x, y: y).distance(to: background))
            }
        }
        let room = sameBackgroundRoom(pixels, bounds: bounds, background: background)
        guard maxDistance >= minimumInkContrast else {
            // Nothing legible under the box: keep the fill and use a readable default.
            let foreground = background.relativeLuminance > 0.4
                ? PickyScreenshotSampleColor(red: 0.07, green: 0.07, blue: 0.07)
                : PickyScreenshotSampleColor(red: 0.96, green: 0.96, blue: 0.96)
            return PickyReplaceTextStyle(
                background: background, foreground: foreground,
                fontSize: clampedSize(rect.height * 0.6), isSemibold: false, lineCount: 1, linePitch: nil,
                isCentered: false, leadingRoom: room.leading, trailingRoom: room.trailing
            )
        }

        // Glyph cores (far from the background) give the text color without anti-aliasing.
        var red = 0.0, green = 0.0, blue = 0.0, coreCount = 0.0
        var rowInk = [Int](repeating: 0, count: bounds.maxY - bounds.minY)
        var strokeRuns: [Int] = []
        for y in bounds.minY..<bounds.maxY {
            var run = 0
            for x in bounds.minX..<bounds.maxX {
                let color = pixels.color(x: x, y: y)
                let distance = color.distance(to: background)
                if distance >= 0.8 * maxDistance {
                    red += color.red; green += color.green; blue += color.blue; coreCount += 1
                }
                if distance >= 0.5 * maxDistance {
                    rowInk[y - bounds.minY] += 1
                    run += 1
                } else if run > 0 {
                    strokeRuns.append(run)
                    run = 0
                }
            }
            if run > 0 { strokeRuns.append(run) }
        }
        let foreground = PickyScreenshotSampleColor(red: red / coreCount, green: green / coreCount, blue: blue / coreCount)
        let bands = lineBands(rowInk, scale: pixels.scale)
        let size = clampedSize(estimatedFontSize(bands: bands, rowInk: rowInk, scale: pixels.scale) ?? rect.height * 0.6)
        var pitch: CGFloat?
        if bands.count >= 2 {
            let gaps = zip(bands.dropFirst(), bands).map { next, previous in CGFloat(next.lowerBound - previous.lowerBound) / pixels.scale }.sorted()
            pitch = gaps[gaps.count / 2]
        }
        let sortedRuns = strokeRuns.sorted()
        let stroke = sortedRuns.isEmpty ? 0 : CGFloat(sortedRuns[sortedRuns.count / 2]) / pixels.scale
        let centered = bands.count <= 1
            && room.leading > 2 && room.trailing > 2
            && abs(room.leading - room.trailing) <= max(4, (room.leading + room.trailing) * 0.2)
        return PickyReplaceTextStyle(
            background: background,
            foreground: foreground,
            fontSize: size,
            isSemibold: stroke / size >= semiboldStrokeRatio,
            lineCount: max(1, bands.count),
            linePitch: pitch,
            isCentered: centered,
            leadingRoom: room.leading,
            trailingRoom: room.trailing
        )
    }

    /// Most common 4-bit-quantized color in a one-point ring just inside the box.
    private static func dominantEdgeColor(
        _ pixels: PickyReplaceTextPixels,
        bounds: (minX: Int, minY: Int, maxX: Int, maxY: Int)
    ) -> PickyScreenshotSampleColor {
        let ring = max(1, Int(pixels.scale.rounded()))
        var bins: [Int: (count: Int, red: Double, green: Double, blue: Double)] = [:]
        for y in bounds.minY..<bounds.maxY {
            let edgeRow = y - bounds.minY < ring || bounds.maxY - y <= ring
            for x in bounds.minX..<bounds.maxX where edgeRow || x - bounds.minX < ring || bounds.maxX - x <= ring {
                let color = pixels.color(x: x, y: y)
                let key = (Int(color.red * 15.99) << 8) | (Int(color.green * 15.99) << 4) | Int(color.blue * 15.99)
                let bin = bins[key] ?? (0, 0, 0, 0)
                bins[key] = (bin.count + 1, bin.red + color.red, bin.green + color.green, bin.blue + color.blue)
            }
        }
        guard let top = bins.values.max(by: { $0.count < $1.count }) else {
            return PickyScreenshotSampleColor(red: 1, green: 1, blue: 1)
        }
        let count = Double(top.count)
        return PickyScreenshotSampleColor(red: top.red / count, green: top.green / count, blue: top.blue / count)
    }

    /// How far the background continues left and right of the box at its middle row.
    private static func sameBackgroundRoom(
        _ pixels: PickyReplaceTextPixels,
        bounds: (minX: Int, minY: Int, maxX: Int, maxY: Int),
        background: PickyScreenshotSampleColor
    ) -> (leading: CGFloat, trailing: CGFloat) {
        let y = (bounds.minY + bounds.maxY) / 2
        func reach(from start: Int, step: Int) -> CGFloat {
            var x = start
            var count = 0
            while x >= 0, x < pixels.width, pixels.color(x: x, y: y).distance(to: background) < 0.06 {
                x += step
                count += 1
            }
            return CGFloat(count) / pixels.scale
        }
        return (reach(from: bounds.minX - 1, step: -1), reach(from: bounds.maxX, step: 1))
    }

    /// Row ranges holding a line of text, ignoring diacritic gaps and specks.
    private static func lineBands(_ rowInk: [Int], scale: CGFloat) -> [Range<Int>] {
        var bands: [Range<Int>] = []
        var start: Int?
        for (index, ink) in rowInk.enumerated() {
            if ink > 0, start == nil { start = index }
            if ink == 0, let begin = start {
                bands.append(begin..<index)
                start = nil
            }
        }
        if let begin = start { bands.append(begin..<rowInk.count) }
        var merged: [Range<Int>] = []
        for band in bands {
            if let last = merged.last, band.lowerBound - last.upperBound <= Int(2 * scale) {
                merged[merged.count - 1] = last.lowerBound..<band.upperBound
            } else {
                merged.append(band)
            }
        }
        return merged.filter { CGFloat($0.count) >= 3 * scale }
    }

    /// Latin lines have a dense x-height zone well inside the band (ascenders and
    /// descenders are sparse); CJK and Hangul fill the whole band.
    private static func estimatedFontSize(bands: [Range<Int>], rowInk: [Int], scale: CGFloat) -> CGFloat? {
        let estimates = bands.map { band -> CGFloat in
            let rows = rowInk[band]
            let peak = Double(rows.max() ?? 1)
            let dense = CGFloat(rows.filter { Double($0) >= peak * 0.45 }.count) / scale
            let full = CGFloat(band.count) / scale
            return dense / full < 0.72 ? dense / latinXHeightRatio : full / fullGlyphHeightRatio
        }.sorted()
        return estimates.isEmpty ? nil : estimates[estimates.count / 2]
    }

    private static func clampedSize(_ value: CGFloat) -> CGFloat {
        min(fontSizeRange.upperBound, max(fontSizeRange.lowerBound, value.rounded()))
    }
}

/// Where and how large the replacement text is drawn.
struct PickyReplaceTextLayout: Equatable {
    /// Display-local points, top-left origin. Always covers the source box.
    let frame: CGRect
    let fontSize: CGFloat
    let lineSpacing: CGFloat
    let isSingleLine: Bool
}

enum PickyReplaceTextFitPolicy {
    /// A translation may shrink to this fraction of the original size before the box grows.
    static let minimumScale: CGFloat = 0.75
    static let minimumFontSize: CGFloat = 10
    static let horizontalPadding: CGFloat = 2

    static func font(size: CGFloat, style: PickyReplaceTextStyle) -> NSFont {
        .systemFont(ofSize: size, weight: style.isSemibold ? .semibold : .regular)
    }

    /// One-line originals (buttons, chips, titles) stay on one line: widen into the
    /// same background first, then shrink, and only then spill past the container.
    /// Paragraphs wrap at the original width, shrink, and finally grow downward.
    static func layout(text: String, rect: CGRect, style: PickyReplaceTextStyle) -> PickyReplaceTextLayout {
        let start = style.fontSize
        let floor = min(start, max(minimumFontSize, (start * minimumScale).rounded()))
        if style.lineCount <= 1, !text.contains("\n") {
            let room = style.isCentered ? min(style.leadingRoom, style.trailingRoom) * 2 : style.trailingRoom
            let limit = rect.width + max(0, room - 4)
            func naturalWidth(_ size: CGFloat) -> CGFloat {
                let width = (text as NSString).size(withAttributes: [.font: font(size: size, style: style)]).width
                return ceil(width) + horizontalPadding * 2
            }
            var size = start
            while naturalWidth(size) > limit, size - 0.5 >= floor { size -= 0.5 }
            let width = max(rect.width, naturalWidth(size))
            var frame = rect
            frame.size.width = width
            if style.isCentered { frame.origin.x = rect.midX - width / 2 }
            return PickyReplaceTextLayout(frame: frame, fontSize: size, lineSpacing: 0, isSingleLine: true)
        }
        let wrapWidth = max(1, rect.width - horizontalPadding * 2)
        var size = start
        while true {
            let font = font(size: size, style: style)
            let lineHeight = ceil(font.ascender - font.descender + font.leading)
            let spacing = max(0, (style.linePitch ?? lineHeight) * size / start - lineHeight)
            let height = wrappedHeight(text, font: font, width: wrapWidth, lineSpacing: spacing)
            if height <= rect.height + 1 {
                return PickyReplaceTextLayout(frame: rect, fontSize: size, lineSpacing: spacing, isSingleLine: false)
            }
            if size - 0.5 < floor {
                var frame = rect
                frame.size.height = ceil(height + 4)
                return PickyReplaceTextLayout(frame: frame, fontSize: size, lineSpacing: spacing, isSingleLine: false)
            }
            size -= 0.5
        }
    }

    /// Greedy word wrap. AppKit size APIs break Korean between any two syllables
    /// while SwiftUI draws it wrapped at spaces, so measure the way it is drawn.
    static func wrappedHeight(_ text: String, font: NSFont, width: CGFloat, lineSpacing: CGFloat) -> CGFloat {
        let attributes: [NSAttributedString.Key: Any] = [.font: font]
        let space = (" " as NSString).size(withAttributes: attributes).width
        let lineHeight = ceil(font.ascender - font.descender + font.leading)
        var lines = 0
        for paragraph in text.split(separator: "\n", omittingEmptySubsequences: false) {
            lines += 1
            var current: CGFloat = 0
            for word in paragraph.split(separator: " ") {
                let wordWidth = ceil((String(word) as NSString).size(withAttributes: attributes).width)
                if current > 0, current + space + wordWidth <= width {
                    current += space + wordWidth
                } else {
                    if current > 0 { lines += 1 }
                    let extra = max(0, Int(ceil(wordWidth / width)) - 1)
                    lines += extra
                    current = wordWidth - CGFloat(extra) * width
                }
            }
        }
        return CGFloat(lines) * lineHeight + CGFloat(max(0, lines - 1)) * lineSpacing
    }
}
