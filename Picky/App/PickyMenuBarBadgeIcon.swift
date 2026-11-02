//
//  PickyMenuBarBadgeIcon.swift
//  Picky
//
//  The menu bar icon with the number of new inbox items (docs/inbox-plan.md 4.4). The glyph keeps its 18pt size and
//  the badge sits on its bottom-right corner, overhanging it by 5pt, so the status item grows only while a count
//  shows. The badge is cut out of the glyph with a 1.5pt gap, and its digits are knocked out of the badge. The result
//  is still one template image, so macOS tints it for light, dark, and wallpaper-tinted menu bars like the plain icon.
//

import AppKit

enum PickyMenuBarBadgeIcon {
    static let glyphSize: CGFloat = 18
    private static let badgeHeight: CGFloat = 10
    private static let overlap: CGFloat = 5
    private static let gap: CGFloat = 1.5
    private static let fontSize: CGFloat = 8.5

    /// `9+` from ten items on, so the badge stays small.
    static func badgeText(for count: Int) -> String { count > 9 ? "9+" : "\(count)" }

    private static var badgeFont: NSFont {
        let font = NSFont.systemFont(ofSize: fontSize, weight: .bold)
        return font.fontDescriptor.withDesign(.rounded).flatMap { NSFont(descriptor: $0, size: fontSize) } ?? font
    }

    /// `base` is the plain glyph; without a badge (`count` of 0) the image is just that glyph.
    static func image(base: NSImage?, count: Int) -> NSImage {
        guard count > 0 else {
            let plain = NSImage(size: NSSize(width: glyphSize, height: glyphSize), flipped: false) { rect in
                base?.draw(in: rect)
                return true
            }
            plain.isTemplate = true
            return plain
        }
        let text = badgeText(for: count)
        let font = badgeFont
        let attributes: [NSAttributedString.Key: Any] = [.font: font, .foregroundColor: NSColor.black]
        let textSize = (text as NSString).size(withAttributes: attributes)
        let badgeWidth = max(badgeHeight, ceil(textSize.width) + 4)
        let size = NSSize(width: glyphSize + badgeWidth - overlap, height: glyphSize)
        let image = NSImage(size: size, flipped: false) { _ in
            guard let context = NSGraphicsContext.current?.cgContext else { return false }
            base?.draw(in: NSRect(x: 0, y: 0, width: glyphSize, height: glyphSize))
            let badge = NSRect(x: size.width - badgeWidth, y: 0, width: badgeWidth, height: badgeHeight)
            let knockOut = badge.insetBy(dx: -gap, dy: -gap)
            context.setBlendMode(.clear)
            NSBezierPath(roundedRect: knockOut, xRadius: badgeHeight / 2 + gap, yRadius: badgeHeight / 2 + gap).fill()
            context.setBlendMode(.normal)
            NSColor.black.setFill()
            NSBezierPath(roundedRect: badge, xRadius: badgeHeight / 2, yRadius: badgeHeight / 2).fill()
            context.setBlendMode(.destinationOut)
            (text as NSString).draw(
                at: CGPoint(x: badge.midX - textSize.width / 2, y: badge.midY - textSize.height / 2 - font.descender / 2),
                withAttributes: attributes
            )
            context.setBlendMode(.normal)
            return true
        }
        image.isTemplate = true
        return image
    }
}
