//
//  PickyHubInboxTopicTests.swift
//  PickyTests
//
//  Items a source posted with the same key stay separate items, each in its own tab, and the detail lists them as one
//  topic: newest first across every tab, nothing from another topic, and a way to the newest arrived one from an older one.
//

import Foundation
import Testing
@testable import Picky

struct PickyHubInboxTopicTests {
    private let source = PickyInboxSource(kind: .cron, label: "weekly-deps")

    private func item(_ id: String, _ state: PickyInboxItemState, at seconds: TimeInterval, topic: String? = "weekly") -> PickyInboxItemSummary {
        let date = Date(timeIntervalSince1970: seconds)
        return PickyInboxItemSummary(
            id: id, title: "주간 의존성 점검 리포트", source: source, state: state, createdAt: date,
            deliverAt: state == .scheduled ? date : nil,
            deliveredAt: state == .scheduled ? nil : date,
            topic: topic
        )
    }

    @Test func theTopicListsItsItemsFromEveryTabNewestFirst() {
        let items = [
            item("week-1", .done, at: 1_000),
            item("next-week", .scheduled, at: 9_000),
            item("other", .new, at: 5_000, topic: "release"),
            item("week-3", .new, at: 3_000),
            item("week-2", .pending, at: 2_000),
            item("no-key", .new, at: 4_000, topic: nil),
        ]

        let topic = PickyHubInboxPresentation.topicItems(of: items[3], in: items)
        #expect(topic.map(\.id) == ["next-week", "week-3", "week-2", "week-1"])
        #expect(PickyHubInboxPresentation.topicItems(of: items[5], in: items).map(\.id) == ["no-key"])
    }

    @Test func anOlderItemLeadsToTheNewestArrivedOneAndTheNewestLeadsNowhere() {
        let topic = [item("next-week", .scheduled, at: 9_000), item("week-3", .new, at: 3_000), item("week-1", .done, at: 1_000)]

        #expect(PickyHubInboxPresentation.latestArrived(in: topic, otherThan: "week-1")?.id == "week-3")
        #expect(PickyHubInboxPresentation.latestArrived(in: topic, otherThan: "week-3") == nil)
    }
}
