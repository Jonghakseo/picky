//
//  PickyHubInboxEmptyStateTests.swift
//  PickyTests
//
//  An empty 남은 것 tab points at the scheduled item that arrives first, whatever order the list holds, and says
//  nothing about a next item when none is scheduled.
//

import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyHubInboxEmptyStateTests {
    private let source = PickyInboxSource(kind: .main, label: nil, sessionId: nil)

    private func item(_ id: String, _ state: PickyInboxItemState, deliverAt: TimeInterval? = nil) -> PickyInboxItemSummary {
        PickyInboxItemSummary(
            id: id, title: id, source: source, state: state, createdAt: Date(timeIntervalSince1970: 0),
            deliverAt: deliverAt.map { Date(timeIntervalSince1970: $0) }
        )
    }

    @Test func theEmptyRemainingTabShowsTheSoonestScheduledItem() {
        let items = [
            item("later", .scheduled, deliverAt: 3_000),
            item("handled", .done, deliverAt: 1),
            item("soonest", .scheduled, deliverAt: 2_000),
            item("undated", .scheduled),
        ]
        let next = PickyHubInboxPresentation.nextArrival(items)
        #expect(next?.id == "soonest")
        #expect(PickyHubInboxEmptyKind.forTab(.remaining, nextArrival: next) == .remainingWithNext(items[2]))
    }

    @Test func withNothingScheduledEachTabSaysWhatCollectsThere() {
        let next = PickyHubInboxPresentation.nextArrival([item("handled", .done)])
        #expect(next == nil)
        #expect(PickyHubInboxEmptyKind.forTab(.remaining, nextArrival: next) == .remaining)
        #expect(PickyHubInboxEmptyKind.forTab(.scheduled, nextArrival: next) == .scheduled)
        #expect(PickyHubInboxEmptyKind.forTab(.done, nextArrival: next) == .done)
    }
}
