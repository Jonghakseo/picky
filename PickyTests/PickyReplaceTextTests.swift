import AppKit
import CoreGraphics
import CoreText
import Foundation
import Testing
@testable import Picky

/// replaceText draws a translation over the original text with the sampled
/// background, text color, and size. These cases render a synthetic screen,
/// sample it the way the overlay does, and check the drawn layout.
private let fixtureScale: CGFloat = 2

@MainActor
struct PickyReplaceTextTests {

    @Test func samplesButtonFillLabelColorSizeAndCentering() throws {
        let blue = color(0x2563EB)
        let screen = try ScreenFixture(size: CGSize(width: 320, height: 120)) { canvas in
            canvas.fill(CGRect(x: 40, y: 40, width: 124, height: 40), color: blue)
            return [canvas.text("Get started", size: 15, weight: .semibold, color: color(0xFFFFFF), centeredIn: CGRect(x: 40, y: 40, width: 124, height: 40))]
        }
        let style = try #require(PickyReplaceTextStyleAnalyzer.analyze(screen.pixels, rect: screen.textRects[0]))

        #expect(style.background.isClose(to: blue))
        #expect(style.foreground.isClose(to: color(0xFFFFFF)))
        #expect((13...17).contains(style.fontSize))
        #expect(style.isSemibold)
        #expect(style.isCentered)
        #expect(style.lineCount == 1)
    }

    @Test func samplesParagraphAsLeftAlignedRegularLines() throws {
        let ink = color(0x475569)
        let lines = ["Lumen turns scattered updates into", "one weekly brief, so your team spends", "less time syncing and more building."]
        let screen = try ScreenFixture(size: CGSize(width: 460, height: 160)) { canvas in
            lines.enumerated().map { index, line in
                canvas.text(line, size: 15, weight: .regular, color: ink, origin: CGPoint(x: 24, y: 30 + CGFloat(index) * 22))
            }
        }
        let paragraph = screen.textRects.dropFirst().reduce(screen.textRects[0]) { $0.union($1) }
        let style = try #require(PickyReplaceTextStyleAnalyzer.analyze(screen.pixels, rect: paragraph))

        #expect(style.background.isClose(to: color(0xFFFFFF)))
        #expect(style.foreground.isClose(to: ink, tolerance: 0.08))
        #expect(style.lineCount == 3)
        #expect(!style.isCentered)
        #expect(!style.isSemibold)
        #expect((13...17).contains(style.fontSize))
        #expect(abs((style.linePitch ?? 0) - 22) <= 1.5)
    }

    @Test func oneLineTranslationWidensIntoSameBackgroundBeforeShrinking() {
        let rect = CGRect(x: 100, y: 40, width: 40, height: 20)
        let roomy = style(fontSize: 14, lineCount: 1, centered: false, leadingRoom: 0, trailingRoom: 200)
        let layout = PickyReplaceTextFitPolicy.layout(text: "첫 바이트 응답 시간", rect: rect, style: roomy)

        #expect(layout.isSingleLine)
        #expect(layout.fontSize == 14)
        #expect(layout.frame.minX == rect.minX)
        #expect(layout.frame.width > rect.width)
        #expect(layout.frame.height == rect.height)
    }

    @Test func oneLineTranslationInATightChipShrinksToTheFloorThenSpillsEvenly() {
        let rect = CGRect(x: 100, y: 40, width: 30, height: 18)
        let chip = style(fontSize: 12, lineCount: 1, centered: true, leadingRoom: 8, trailingRoom: 8)
        let layout = PickyReplaceTextFitPolicy.layout(text: "기간 한정 특가, 3개 남음", rect: rect, style: chip)

        #expect(layout.isSingleLine)
        #expect(layout.fontSize == 10)
        #expect(layout.frame.width > rect.width + 16)
        #expect(abs(layout.frame.midX - rect.midX) < 0.5)
        #expect(layout.frame.height == rect.height)
    }

    @Test func paragraphTranslationShrinksThenGrowsDownwardKeepingItsWidth() {
        let rect = CGRect(x: 20, y: 40, width: 200, height: 40)
        let paragraph = style(fontSize: 15, lineCount: 2, centered: false, leadingRoom: 0, trailingRoom: 300)
        let fits = PickyReplaceTextFitPolicy.layout(text: "짧은 번역", rect: rect, style: paragraph)
        let long = PickyReplaceTextFitPolicy.layout(
            text: String(repeating: "길게 늘어난 번역 문장이 ", count: 8),
            rect: rect,
            style: paragraph
        )

        #expect(fits.frame == rect)
        #expect(fits.fontSize == 15)
        #expect(!long.isSingleLine)
        #expect(long.fontSize < 15)
        #expect(long.frame.width == rect.width)
        #expect(long.frame.minY == rect.minY)
        #expect(long.frame.height > rect.height)
    }

    // MARK: - Fixtures

    private func style(
        fontSize: CGFloat,
        lineCount: Int,
        centered: Bool,
        leadingRoom: CGFloat,
        trailingRoom: CGFloat
    ) -> PickyReplaceTextStyle {
        PickyReplaceTextStyle(
            background: PickyScreenshotSampleColor(red: 1, green: 1, blue: 1),
            foreground: PickyScreenshotSampleColor(red: 0, green: 0, blue: 0),
            fontSize: fontSize,
            isSemibold: false,
            lineCount: lineCount,
            linePitch: lineCount > 1 ? fontSize * 1.4 : nil,
            isCentered: centered,
            leadingRoom: leadingRoom,
            trailingRoom: trailingRoom
        )
    }

    private func color(_ hex: UInt32) -> PickyScreenshotSampleColor {
        PickyScreenshotSampleColor(
            red: Double((hex >> 16) & 0xFF) / 255,
            green: Double((hex >> 8) & 0xFF) / 255,
            blue: Double(hex & 0xFF) / 255
        )
    }

    /// A white synthetic screen drawn at 2x in top-left point coordinates.
    private struct ScreenFixture {
        let pixels: PickyReplaceTextPixels
        /// Tight glyph boxes padded by 3pt, like the RECT a model sends.
        let textRects: [CGRect]

        init(size: CGSize, draw: (Canvas) -> [CGRect]) throws {
            let context = try #require(CGContext(
                data: nil,
                width: Int(size.width * fixtureScale),
                height: Int(size.height * fixtureScale),
                bitsPerComponent: 8,
                bytesPerRow: 0,
                space: CGColorSpace(name: CGColorSpace.sRGB)!,
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
            ))
            context.scaleBy(x: fixtureScale, y: fixtureScale)
            let canvas = Canvas(context: context, height: size.height)
            canvas.fill(CGRect(origin: .zero, size: size), color: PickyScreenshotSampleColor(red: 1, green: 1, blue: 1))
            textRects = draw(canvas)
            let image = try #require(context.makeImage())
            pixels = try #require(PickyReplaceTextPixels(image: image, scale: fixtureScale, origin: .zero))
        }
    }

    private struct Canvas {
        let context: CGContext
        let height: CGFloat

        func fill(_ rect: CGRect, color: PickyScreenshotSampleColor) {
            context.setFillColor(red: color.red, green: color.green, blue: color.blue, alpha: 1)
            context.fill(CGRect(x: rect.minX, y: height - rect.maxY, width: rect.width, height: rect.height))
        }

        /// Draws one line with its top-left at `origin` and returns its padded glyph box.
        func text(_ string: String, size: CGFloat, weight: NSFont.Weight, color: PickyScreenshotSampleColor, origin: CGPoint) -> CGRect {
            let font = NSFont.systemFont(ofSize: size, weight: weight)
            let line = CTLineCreateWithAttributedString(NSAttributedString(string: string, attributes: [
                .font: font,
                NSAttributedString.Key(kCTForegroundColorAttributeName as String): CGColor(
                    srgbRed: color.red, green: color.green, blue: color.blue, alpha: 1
                ),
            ]))
            let width = CGFloat(CTLineGetTypographicBounds(line, nil, nil, nil))
            let baseline = origin.y + font.ascender
            context.textPosition = CGPoint(x: origin.x, y: height - baseline)
            CTLineDraw(line, context)
            let glyphTop = baseline - font.capHeight - (font.ascender - font.capHeight) * 0.5
            return CGRect(x: origin.x, y: glyphTop, width: width, height: baseline - font.descender - glyphTop)
                .insetBy(dx: -3, dy: -3)
        }

        func text(_ string: String, size: CGFloat, weight: NSFont.Weight, color: PickyScreenshotSampleColor, centeredIn box: CGRect) -> CGRect {
            let font = NSFont.systemFont(ofSize: size, weight: weight)
            let width = (string as NSString).size(withAttributes: [.font: font]).width
            let lineHeight = font.ascender - font.descender
            return text(string, size: size, weight: weight, color: color, origin: CGPoint(
                x: box.midX - width / 2,
                y: box.midY - lineHeight / 2
            ))
        }
    }
}

private extension PickyScreenshotSampleColor {
    func isClose(to other: Self, tolerance: Double = 0.04) -> Bool {
        abs(red - other.red) <= tolerance && abs(green - other.green) <= tolerance && abs(blue - other.blue) <= tolerance
    }
}
