//
//  PickyHubDashboardPresentationTests.swift
//  PickyTests
//

import CoreGraphics
import Foundation
import Testing
@testable import Picky

struct PickyHubDashboardPresentationTests {
    @Test func buildsKoreanGreetingForEachDayPart() {
        let locale = Locale(identifier: "ko_KR")

        #expect(PickyHubDashboardPresentation.greeting(date: date("2026-07-16T08:00:00Z"), locale: locale, name: "서 종학", calendar: calendar).title == "좋은 아침입니다, 서님")
        #expect(PickyHubDashboardPresentation.greeting(date: date("2026-07-16T13:00:00Z"), locale: locale, name: "서 종학", calendar: calendar).title == "좋은 오후입니다, 서님")
        #expect(PickyHubDashboardPresentation.greeting(date: date("2026-07-16T20:00:00Z"), locale: locale, name: "서 종학", calendar: calendar).title == "좋은 저녁입니다, 서님")
    }

    @Test func omitsNameWhenItIsBlankAndUsesEnglishCopy() {
        let greeting = PickyHubDashboardPresentation.greeting(
            date: date("2026-07-16T08:00:00Z"),
            locale: Locale(identifier: "en_US"),
            name: "   ",
            calendar: calendar
        )

        #expect(greeting.title == "Good morning")
        #expect(!greeting.subtitle.isEmpty)
    }

    private var calendar: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT: 0)!
        return calendar
    }

    private func date(_ string: String) -> Date {
        ISO8601DateFormatter().date(from: string)!
    }
}

/// Five 246pt cards with 16pt gaps in a 780pt viewport show three at a time.
struct PickyHubGuideCarouselPageTests {
    private func page(scrolledBy offset: CGFloat, count: Int = 5) -> PickyHubGuideCarouselPage {
        var frames: [Int: CGRect] = [:]
        for index in 0..<count {
            let frame = CGRect(x: CGFloat(index) * 262 - offset, y: 0, width: 246, height: 200)
            // Lazy stacks only report cards that are at least partly on screen.
            if frame.maxX > 0 && frame.minX < 780 { frames[index] = frame }
        }
        return PickyHubGuideCarouselPage(frames: frames, viewportWidth: 780, count: count)
    }

    @Test func atTheStartOnlyNextIsOfferedEvenThoughThreeCardsAppear() {
        let start = page(scrolledBy: 0)
        #expect(!start.canGoBack)
        #expect(start.canGoForward)
        #expect(start.target(movingBy: -1) == nil)
        #expect(start.target(movingBy: 1) == 1)
    }

    @Test func previousScrollsToAnEarlierCardNotALaterOne() {
        let middle = page(scrolledBy: 262)
        #expect(middle.canGoBack)
        #expect(middle.target(movingBy: -1) == 0)
    }

    @Test func atTheEndOnlyPreviousIsOffered() {
        let end = page(scrolledBy: 262 * 2)
        #expect(end.canGoBack)
        #expect(!end.canGoForward)
        #expect(end.target(movingBy: 1) == nil)
        #expect(end.target(movingBy: -1) == 1)
    }

    /// First layout pass, or the carousel scrolled out of the dashboard and back:
    /// no card has reported a frame yet.
    @Test func beforeCardsReportFramesNoArrowsAreOffered() {
        let unmeasured = PickyHubGuideCarouselPage(frames: [:], viewportWidth: 780, count: 5)
        #expect(!unmeasured.canGoBack)
        #expect(!unmeasured.canGoForward)
        #expect(unmeasured.target(movingBy: 1) == nil)
    }

    @Test func aFeedThatFitsOffersNoArrows() {
        let fits = page(scrolledBy: 0, count: 2)
        #expect(!fits.canGoBack)
        #expect(!fits.canGoForward)
    }
}
