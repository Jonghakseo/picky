//
//  PickyHubActivityCalendarLayoutTests.swift
//  PickyTests
//
//  How wide the streak card and the activity calendar are together, measured
//  on the production view at the widths the Hub gives its content column.
//

import AppKit
import SwiftUI
import Testing
@testable import Picky

@MainActor
struct PickyHubActivityCalendarLayoutTests {
    /// The width the streak card and the calendar need, in a content column of `contentWidth`.
    private func neededWidth(inColumnOf contentWidth: CGFloat) async -> CGFloat {
        let view = PickyHubActivityHabitView(records: [])
            .environment(\.pickyHubContentWidth, contentWidth)
            .environment(\.pickyAppFontScale, 1)
        let host = NSHostingView(rootView: view)
        host.frame = NSRect(x: 0, y: 0, width: contentWidth, height: 400)
        // Never ordered in.
        let window = NSWindow(contentRect: host.frame, styleMask: [.borderless], backing: .buffered, defer: true)
        window.contentView = host
        for _ in 0..<4 {
            host.layoutSubtreeIfNeeded()
            await Task.yield()
        }
        return host.fittingSize.width
    }

    /// The calendar shows as many weeks as fit beside the streak card. It used to draw all 26 whatever the
    /// width, so in a Hub window between about 850 and 990 points wide it ran past the content column.
    @Test(arguments: [600, 650, 700] as [CGFloat])
    func theCalendarFitsBesideTheStreakCard(contentWidth: CGFloat) async {
        #expect(await neededWidth(inColumnOf: contentWidth) <= contentWidth)
    }

    /// At the widest column all 26 weeks fit, and the narrower columns show fewer.
    @Test func aNarrowerColumnShowsFewerWeeks() async {
        let widest = await neededWidth(inColumnOf: PickyHubTheme.Layout.contentMaxWidth)
        let narrower = await neededWidth(inColumnOf: 600)
        #expect(narrower < widest)
    }
}
