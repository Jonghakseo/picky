//
//  PickyHubInboxRowTests.swift
//  PickyTests
//
//  What the inbox list does without opening the detail: the row's check button and the E key handle any item that is not
//  handled yet, a scheduled one included, and put a handled one back; the arrow keys walk the tab's rows and stop at its ends.
//

import Testing
@testable import Picky

struct PickyHubInboxRowTests {
    @Test func theCheckHandlesEveryItemNotHandledYetAndPutsAHandledOneBack() {
        for state in [PickyInboxItemState.scheduled, .new, .pending] {
            #expect(PickyHubInboxPresentation.rowStateAction(state) == .markDone)
        }
        #expect(PickyHubInboxPresentation.rowStateAction(.done) == .markPending)
        #expect(PickyHubInboxPresentation.RowStateAction.markPending.titleKey == "hub.inbox.action.backToRemaining")
    }

    @Test func theArrowKeysMoveOneRowAndStopAtTheEnds() {
        let ids = ["a", "b", "c"]
        #expect(PickyHubInboxPresentation.adjacentID(in: ids, from: "b", down: true) == "c")
        #expect(PickyHubInboxPresentation.adjacentID(in: ids, from: "b", down: false) == "a")
        #expect(PickyHubInboxPresentation.adjacentID(in: ids, from: "c", down: true) == nil)
        #expect(PickyHubInboxPresentation.adjacentID(in: ids, from: "a", down: false) == nil)
        // Nothing open (or the open item left the tab): down starts at the top, up at the bottom.
        #expect(PickyHubInboxPresentation.adjacentID(in: ids, from: nil, down: true) == "a")
        #expect(PickyHubInboxPresentation.adjacentID(in: ids, from: "gone", down: false) == "c")
        #expect(PickyHubInboxPresentation.adjacentID(in: [], from: nil, down: true) == nil)
    }
}
