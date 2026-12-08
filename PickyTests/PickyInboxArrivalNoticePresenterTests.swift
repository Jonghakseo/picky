//
//  PickyInboxArrivalNoticePresenterTests.swift
//  PickyTests
//
//  What the user sees when mail arrives (docs/inbox-plan.md 4.4): the newest item in the dock for a few seconds with
//  a count of the ones that came behind it, a countdown that waits for the pointer, buttons that dismiss or open, a
//  macOS banner only while no dock is on screen, and nothing at all when arrival notices are off.
//

import Combine
import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyInboxArrivalNoticePresenterTests {
    /// A countdown the test lets run out by hand. Each notice that starts one asks for its own sleep; `elapse`
    /// finishes the latest. A sleep that was cancelled has already ended and ignores it.
    @MainActor
    private final class ManualCountdown {
        private(set) var requested: [Duration] = []
        private var finished: Set<Int> = []
        /// Tickets whose sleep has returned or thrown: the countdown task has reacted to them.
        private(set) var ended: Set<Int> = []

        func sleep(_ duration: Duration) async throws {
            let ticket = requested.count
            defer { ended.insert(ticket) }
            requested.append(duration)
            while !finished.contains(ticket) { try await Task.sleep(for: .milliseconds(1)) }
        }

        func elapse() {
            if let last = requested.indices.last { finished.insert(last) }
        }
    }

    private final class Effects {
        var banners: [PickyInboxArrivalBanner] = []
        var now = Date(timeIntervalSince1970: 1_000)
        /// The banners still on screen: each post takes down the one it replaces, as the system center does.
        var visibleBanners: [PickyInboxArrivalBanner] {
            var visible: [PickyInboxArrivalBanner] = []
            for banner in banners {
                visible.removeAll { $0.identifier == banner.replacing || $0.identifier == banner.identifier }
                visible.append(banner)
            }
            return visible
        }
        var opened: [String] = []
    }

    @MainActor
    private struct Rig {
        let presenter: PickyInboxArrivalNoticePresenter
        let arrivals: PassthroughSubject<PickyInboxItemSummary, Never>
        let countdown: ManualCountdown
        let effects: Effects
        var shown: PickyHUDDockMailPresentation? { presenter.state.presentation }
    }

    private func makeRig(enabled: Bool = true, dockShown: Bool = true, toldByDock: Set<String> = []) -> Rig {
        let arrivals = PassthroughSubject<PickyInboxItemSummary, Never>()
        let countdown = ManualCountdown()
        let effects = Effects()
        let presenter = PickyInboxArrivalNoticePresenter(environment: .init(
            arrivals: arrivals.eraseToAnyPublisher(),
            isEnabled: { enabled },
            isDockShown: { dockShown },
            sourceLabel: { "from \($0.label ?? "?")" },
            postBanner: { effects.banners.append($0) },
            openItem: { effects.opened.append($0) },
            isToldByDock: { toldByDock.contains($0.id) },
            now: { effects.now },
            sleep: { try await countdown.sleep($0) }
        ))
        return Rig(presenter: presenter, arrivals: arrivals, countdown: countdown, effects: effects)
    }

    private func item(_ id: String, label: String = "Deploy") -> PickyInboxItemSummary {
        PickyInboxItemSummary(
            id: id, title: "Title \(id)", source: PickyInboxSource(kind: .pickle, label: label),
            state: .new, createdAt: Date(timeIntervalSince1970: 0)
        )
    }

    /// Waits until the countdown task has reacted, or gives up after a moment.
    private func settle(_ done: () -> Bool) async {
        for _ in 0..<200 where !done() { try? await Task.sleep(for: .milliseconds(5)) }
    }

    /// Waits until the countdown has asked for its `count`-th sleep: the countdown runs in a task of its own.
    private func countdowns(_ rig: Rig, started count: Int) async {
        await settle { rig.countdown.requested.count >= count }
    }

    /// Gives a countdown that must not fire the time it would need to.
    private func letPass() async { try? await Task.sleep(for: .milliseconds(60)) }

    @Test func anArrivalTheDockAlreadyTellsShowsNoNoticeButOthersStillDo() async {
        // A briefing whose meeting row in the dock says "브리핑 있어요" is not told twice; with every dock hidden it is still a banner.
        let rig = makeRig(toldByDock: ["briefing"])
        rig.arrivals.send(item("briefing"))
        #expect(rig.shown == nil)
        rig.arrivals.send(item("other"))
        #expect(rig.shown?.itemID == "other")
        #expect(rig.shown?.othersCount == 0)

        let hidden = makeRig(dockShown: false, toldByDock: ["briefing"])
        hidden.arrivals.send(item("briefing"))
        #expect(hidden.effects.banners.map(\.identifier) == [PickyInboxArrivalBanner.identifierPrefix + "briefing"])
    }

    @Test func anArrivalShowsTheItemAndGoesAwayAfterEightSeconds() async {
        let rig = makeRig()
        rig.arrivals.send(item("a"))

        #expect(rig.shown?.itemID == "a")
        #expect(rig.shown?.title == "Title a")
        #expect(rig.shown?.sourceLabel == "from Deploy")
        #expect(rig.shown?.othersCount == 0)
        await countdowns(rig, started: 1)
        #expect(rig.countdown.requested == [.seconds(8)])

        rig.countdown.elapse()
        await settle { rig.shown == nil }
        #expect(rig.shown == nil)
        #expect(rig.effects.banners.isEmpty)
        #expect(rig.effects.opened.isEmpty)
    }

    @Test func laterArrivalsReplaceTheNoticeAndCountTheOthersUntilItGoesAway() async {
        let rig = makeRig()
        rig.arrivals.send(item("a"))
        rig.arrivals.send(item("b"))
        #expect(rig.shown?.itemID == "b")
        #expect(rig.shown?.othersCount == 1)

        await countdowns(rig, started: 2)
        rig.arrivals.send(item("c"))
        #expect(rig.shown?.itemID == "c")
        #expect(rig.shown?.othersCount == 2)

        // Each arrival starts the full time again, and only the last countdown counts.
        await countdowns(rig, started: 3)
        #expect(rig.countdown.requested == [.seconds(8), .seconds(8), .seconds(8)])
        rig.countdown.elapse()
        await settle { rig.shown == nil }
        #expect(rig.shown == nil)

        rig.arrivals.send(item("d"))
        #expect(rig.shown?.itemID == "d")
        #expect(rig.shown?.othersCount == 0)
    }

    @Test func thePointerOverTheNoticePausesTheCountdownUntilItLeaves() async {
        let rig = makeRig()
        rig.arrivals.send(item("a"))
        await countdowns(rig, started: 1)
        rig.shown?.onHoverChanged(.row, true)

        let elapsed = rig.countdown.requested.count - 1
        rig.countdown.elapse()
        await settle { rig.countdown.ended.contains(elapsed) }
        #expect(rig.shown?.itemID == "a")

        rig.shown?.onHoverChanged(.row, false)
        await countdowns(rig, started: 2)
        #expect(rig.countdown.requested == [.seconds(8), .seconds(8)])
        rig.countdown.elapse()
        await settle { rig.shown == nil }
        #expect(rig.shown == nil)
    }

    @Test func movingBetweenTheCellAndTheNameRowOfAHorizontalDockKeepsItPaused() async {
        let rig = makeRig()
        rig.arrivals.send(item("a"))
        await countdowns(rig, started: 1)
        rig.shown?.onHoverChanged(.cell, true)
        rig.shown?.onHoverChanged(.nameRow, true)
        rig.shown?.onHoverChanged(.cell, false)

        let elapsed = rig.countdown.requested.count - 1
        rig.countdown.elapse()
        await settle { rig.countdown.ended.contains(elapsed) }
        #expect(rig.shown?.itemID == "a")

        rig.shown?.onHoverChanged(.nameRow, false)
        await countdowns(rig, started: 2)
        rig.countdown.elapse()
        await settle { rig.shown == nil }
        #expect(rig.shown == nil)
    }

    @Test func anArrivalUnderThePointerStaysUpUntilThePointerLeaves() async {
        let rig = makeRig()
        rig.arrivals.send(item("a"))
        await countdowns(rig, started: 1)
        rig.shown?.onHoverChanged(.row, true)
        rig.arrivals.send(item("b"))
        #expect(rig.shown?.itemID == "b")
        #expect(rig.shown?.othersCount == 1)

        let elapsed = rig.countdown.requested.count - 1
        rig.countdown.elapse()
        await settle { rig.countdown.ended.contains(elapsed) }
        #expect(rig.shown?.itemID == "b")

        rig.shown?.onHoverChanged(.row, false)
        await countdowns(rig, started: 2)
        rig.countdown.elapse()
        await settle { rig.shown == nil }
        #expect(rig.shown == nil)
    }

    @Test func dismissOnlyClearsTheNotice() {
        let rig = makeRig()
        rig.arrivals.send(item("a"))
        rig.arrivals.send(item("b"))
        rig.shown?.onDismiss()

        #expect(rig.shown == nil)
        #expect(rig.effects.opened.isEmpty)
        #expect(rig.effects.banners.isEmpty)
        // The next arrival starts over without the old count.
        rig.arrivals.send(item("c"))
        #expect(rig.shown?.othersCount == 0)
    }

    @Test func openGoesToTheShownItemAndClearsTheNotice() {
        let rig = makeRig()
        rig.arrivals.send(item("a"))
        rig.arrivals.send(item("b"))
        rig.shown?.onOpen()

        #expect(rig.effects.opened == ["b"])
        #expect(rig.shown == nil)
    }

    @Test func nothingShowsWhileArrivalNoticesAreOff() async {
        let rig = makeRig(enabled: false)
        rig.arrivals.send(item("a"))
        await letPass()

        #expect(rig.shown == nil)
        #expect(rig.effects.banners.isEmpty)
        #expect(rig.countdown.requested.isEmpty)
    }

    @Test func withNoDockOnScreenABannerStandsInForTheRow() throws {
        try LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            let rig = makeRig(dockShown: false)
            rig.arrivals.send(item("a", label: "결제 모듈"))

            #expect(rig.shown == nil)
            #expect(rig.countdown.requested.isEmpty)
            #expect(rig.effects.banners == [PickyInboxArrivalBanner(
                item: item("a", label: "결제 모듈"), subtitle: "수신함", sourceLabel: "from 결제 모듈"
            )])
            let banner = try #require(rig.effects.banners.first)
            #expect(banner.title == "Title a")
            #expect(banner.subtitle == "수신함")
            #expect(banner.body == "from 결제 모듈")
            #expect(PickyInboxArrivalBanner.itemID(fromIdentifier: banner.identifier) == "a")
        }
    }

    @Test func arrivalsInARushShareOneBannerForTheNewestItem() throws {
        try LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            let rig = makeRig(dockShown: false)
            for id in ["a", "b", "c", "d", "e"] {
                rig.arrivals.send(item(id))
                rig.effects.now.addTimeInterval(0.2)
            }

            let visible = rig.effects.visibleBanners
            #expect(visible.count == 1)
            let banner = try #require(visible.first)
            #expect(banner.title == "Title e")
            #expect(banner.othersCount == 4)
            #expect(banner.subtitle == "수신함 · 외 4개")
            // A click on it still opens the newest item.
            #expect(PickyInboxArrivalBanner.itemID(fromIdentifier: banner.identifier) == "e")
        }
    }

    @Test func anArrivalAfterTheWindowGetsABannerOfItsOwn() throws {
        try LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            let rig = makeRig(dockShown: false)
            rig.arrivals.send(item("a"))
            rig.arrivals.send(item("b"))
            rig.effects.now.addTimeInterval(PickyInboxArrivalNoticePresenter.defaultBannerCoalescingWindow + 1)
            rig.arrivals.send(item("c"))

            let visible = rig.effects.visibleBanners
            #expect(visible.map(\.title) == ["Title b", "Title c"])
            let fresh = try #require(visible.last)
            #expect(fresh.othersCount == 0)
            #expect(fresh.subtitle == "수신함")
        }
    }

    @Test func aBannerClickRoutesOnlyForInboxNotifications() {
        #expect(PickyInboxArrivalBanner.itemID(fromIdentifier: "inbox:item-7") == "item-7")
        #expect(PickyInboxArrivalBanner.itemID(fromIdentifier: "inbox:") == nil)
        // Pickle notifications are "<session id>:<key>" and keep their own route.
        #expect(PickyInboxArrivalBanner.itemID(fromIdentifier: "pickle-1:completed") == nil)
    }
}
