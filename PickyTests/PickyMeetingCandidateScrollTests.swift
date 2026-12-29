//
//  PickyMeetingCandidateScrollTests.swift
//  PickyTests
//
//  The live card's list of promises scrolls inside itself: it opens on the newest, reaches the first, follows a new one,
//  and leaves the reader's place alone when they scrolled up.
//

import AppKit
import Combine
import SwiftUI
import Testing
@testable import Picky

@MainActor
@Suite(.serialized)
struct PickyMeetingCandidateScrollTests {
    /// One 20pt chip and the 4pt under it.
    private static let row: CGFloat = 24

    @Test func theListOpensOnTheNewestAndReachesTheFirst() async throws {
        let card = try await MountedCard(candidates: names(0..<20))
        defer { card.close() }
        // All twenty are laid out, and the end of the list is in view.
        #expect(card.contentHeight == 20 * Self.row - 4)
        #expect(card.distanceFromEnd < 1)

        await card.scroll(to: 0)
        #expect(card.offset == 0)
        await card.scroll(to: card.contentHeight - card.viewportHeight)
        #expect(card.distanceFromEnd < 1)
    }

    @Test func aNewCandidateComesIntoViewWhileTheListIsAtItsEnd() async throws {
        let card = try await MountedCard(candidates: names(0..<10))
        defer { card.close() }
        await card.show(names(0..<11))
        #expect(card.contentHeight == 11 * Self.row - 4)
        #expect(card.distanceFromEnd < 1)
    }

    @Test func theListFollowsOnceItOutgrowsItsHeight() async throws {
        let card = try await MountedCard(candidates: names(0..<2))
        defer { card.close() }
        await card.show(names(0..<9))
        #expect(card.contentHeight == 9 * Self.row - 4)
        #expect(card.distanceFromEnd < 1)
    }

    @Test func aNewCandidateLeavesAReaderWhoScrolledUpWhereTheyAre() async throws {
        let card = try await MountedCard(candidates: names(0..<15))
        defer { card.close() }
        await card.scroll(to: 60)
        await card.show(names(0..<16))
        #expect(card.contentHeight == 16 * Self.row - 4)
        #expect(abs(card.offset - 60) < 1, "offset \(card.offset)")

        // Back at the end, the list follows again.
        await card.scroll(to: card.contentHeight - card.viewportHeight)
        await card.show(names(0..<17))
        #expect(card.distanceFromEnd < 1)
    }

    /// The Host keeps twenty: the twenty-first pushes the first one out, and the rows above the reader get one shorter.
    @Test func aFullListKeepsTheReadRowInPlaceWhenItsFirstCandidateLeaves() async throws {
        let card = try await MountedCard(candidates: names(0..<20))
        defer { card.close() }
        await card.scroll(to: 130)
        await card.show(names(1..<21))
        #expect(abs(card.offset - (130 - Self.row)) < 1, "offset \(card.offset)")

        await card.scroll(to: card.contentHeight - card.viewportHeight)
        await card.show(names(2..<22))
        #expect(card.distanceFromEnd < 1)
    }

    private func names(_ range: Range<Int>) -> [String] { range.map { "후보 \($0)" } }

    /// The production card in an unshown window: never ordered, activated, or drawn on the user's desktop.
    @MainActor
    private final class MountedCard {
        private final class Model: ObservableObject {
            @Published var candidates: [String]
            init(_ candidates: [String]) { self.candidates = candidates }
        }

        private struct Root: View {
            @ObservedObject var model: Model

            var body: some View {
                PickyMeetingCardView(presentation: PickyMeetingCardPresentation(
                    meetingID: "m1", title: "11월 가격 정책 회의", startedAt: nil, endedAt: nil, attendees: [], elapsed: 60,
                    phase: .live(PickyMeetingCardLive(
                        lines: [PickyMeetingCardLine(id: "l1", speaker: .me, text: "발언", isFinal: true)],
                        isPaused: false, health: .listening, strayCandidates: model.candidates))))
                    .environment(\.pickyAppFontScale, 1)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxHeight: .infinity, alignment: .top)
            }
        }

        private let model: Model
        private let window: NSWindow
        private let host: NSView
        private let scrollView: NSScrollView

        init(candidates: [String]) async throws {
            model = Model(candidates)
            host = NSHostingView(rootView: Root(model: model))
            window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 446, height: 900), styleMask: [.borderless], backing: .buffered, defer: false)
            window.isReleasedWhenClosed = false
            window.contentView = host
            await Self.settle(host)
            scrollView = try #require(Self.scrollView(in: host))
        }

        var contentHeight: CGFloat { scrollView.documentView?.frame.height ?? 0 }
        var viewportHeight: CGFloat { scrollView.documentVisibleRect.height }
        var offset: CGFloat { scrollView.documentVisibleRect.minY }
        var distanceFromEnd: CGFloat { abs(contentHeight - scrollView.documentVisibleRect.maxY) }

        func show(_ candidates: [String]) async {
            model.candidates = candidates
            await Self.settle(host)
        }

        func scroll(to y: CGFloat) async {
            scrollView.contentView.scroll(to: NSPoint(x: 0, y: y))
            scrollView.reflectScrolledClipView(scrollView.contentView)
            await Self.settle(host)
        }

        func close() {
            window.contentView = nil
            window.close()
        }

        private static func settle(_ host: NSView) async {
            for _ in 0..<15 {
                host.layoutSubtreeIfNeeded()
                try? await Task.sleep(for: .milliseconds(20))
            }
            host.layoutSubtreeIfNeeded()
        }

        private static func scrollView(in view: NSView) -> NSScrollView? {
            (view as? NSScrollView) ?? view.subviews.lazy.compactMap(scrollView).first
        }
    }
}
