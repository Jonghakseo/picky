//
//  PickyMenuBarBadgeIconTests.swift
//  PickyTests
//
//  The menu bar icon grows to fit its badge, shows 9+ from ten items on, and stays a template image so macOS tints it.
//  Paused shortcuts add a pause mark to the badge, with or without a count.
//

import AppKit
import Testing
@testable import Picky

@MainActor
struct PickyMenuBarBadgeIconTests {
    private let glyph = NSImage(size: NSSize(width: 18, height: 18), flipped: false) { rect in
        NSColor.black.setFill()
        rect.fill()
        return true
    }

    @Test func noCountKeepsTheSquareGlyph() {
        let image = PickyMenuBarBadgeIcon.image(base: glyph, count: 0)
        #expect(image.size == NSSize(width: 18, height: 18))
        #expect(image.isTemplate)
    }

    @Test func aBadgeWidensTheImageAndTenOrMoreWidensItFurther() {
        let one = PickyMenuBarBadgeIcon.image(base: glyph, count: 1)
        let twelve = PickyMenuBarBadgeIcon.image(base: glyph, count: 12)
        #expect(one.size.height == 18 && twelve.size.height == 18)
        #expect(one.size.width > 18)
        #expect(twelve.size.width > one.size.width)
        #expect(one.isTemplate && twelve.isTemplate)
        #expect(PickyMenuBarBadgeIcon.badgeText(for: 1) == "1")
        #expect(PickyMenuBarBadgeIcon.badgeText(for: 9) == "9")
        #expect(PickyMenuBarBadgeIcon.badgeText(for: 10) == "9+")
        #expect(PickyMenuBarBadgeIcon.badgeText(for: 12) == "9+")
    }

    @Test func pausedShortcutsShowABadgeWithoutACountAndWidenTheBadgeOfACount() {
        let paused = PickyMenuBarBadgeIcon.image(base: glyph, count: 0, isPaused: true)
        let pausedWithCount = PickyMenuBarBadgeIcon.image(base: glyph, count: 3, isPaused: true)
        #expect(paused.size.width > 18)
        #expect(pausedWithCount.size.width > PickyMenuBarBadgeIcon.image(base: glyph, count: 3).size.width)
        #expect(paused.size.height == 18 && pausedWithCount.size.height == 18)
        #expect(paused.isTemplate && pausedWithCount.isTemplate)
    }

    @Test func theBadgeIsAtLeastTenPointsWideAndOverhangsTheGlyphByFive() {
        // A 10pt badge minimum, 5pt of it past the glyph's right edge; wider digits only add to it.
        #expect(PickyMenuBarBadgeIcon.image(base: glyph, count: 1).size.width >= 18 + 10 - 5)
    }
}
