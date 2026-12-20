//
//  PickyInboxStoreTests.swift
//  PickyTests
//
//  What the app does with the Host's inbox: counts the new items for the menu bar and the sidebar, keeps the newest
//  snapshot, opens an item once when the user selects it, and gives a deleted item a short window to come back.
//

import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyInboxStoreTests {
    private final class Sent {
        var commands: [PickyCommandEnvelope] = []
        func types() -> [PickyCommandType] { commands.map(\.type) }
    }

    private func makeStore(undoWindow: Duration = .seconds(60)) -> (PickyInboxStore, Sent) {
        let sent = Sent()
        let store = PickyInboxStore(environment: .init(send: { sent.commands.append($0) }, log: { _ in }, undoWindow: undoWindow))
        return (store, sent)
    }

    private func item(_ id: String, _ state: PickyInboxItemState, updatedAt: TimeInterval = 100) -> PickyInboxItemSummary {
        PickyInboxItemSummary(id: id, title: "Item \(id)", source: PickyInboxSource(kind: .main), state: state, createdAt: Date(timeIntervalSince1970: 0), updatedAt: Date(timeIntervalSince1970: updatedAt))
    }

    private func snapshot(_ revision: Int, _ items: [PickyInboxItemSummary]) -> PickyInboxSnapshot {
        PickyInboxSnapshot(revision: revision, items: items, usage: PickyInboxUsage(items: items.count, maxItems: 2000, attachmentBytes: 0, maxAttachmentBytes: 1_000_000))
    }

    @Test func onlyNewItemsCountTowardsTheBadge() {
        let (store, _) = makeStore()
        store.apply(snapshot(1, [item("a", .new), item("b", .pending), item("c", .done), item("d", .scheduled), item("e", .new)]))
        #expect(store.newCount == 2)
        #expect(store.count(in: .scheduled) == 1)
        #expect(store.items(in: .remaining).map(\.id) == ["a", "b", "e"])
        #expect(store.count(in: .done) == 1)
    }

    @Test func aStaleSnapshotDoesNotReplaceANewerOne() {
        let (store, _) = makeStore()
        store.apply(snapshot(5, [item("a", .new)]))
        store.apply(snapshot(4, [item("a", .new), item("b", .new)]))
        #expect(store.items.map(\.id) == ["a"])
        store.apply(snapshot(6, [item("a", .new), item("b", .new)]))
        #expect(store.items.map(\.id) == ["a", "b"])
    }

    @Test func selectingANewItemOpensItOnceAndAsksForItsBody() async {
        let (store, sent) = makeStore()
        store.apply(snapshot(1, [item("a", .new)]))
        store.select("a")
        store.select(nil)
        store.select("a")
        await store.settleForTesting()
        #expect(sent.commands.filter { $0.type == .markInboxItemOpened }.map(\.itemId) == ["a"])
        #expect(sent.commands.filter { $0.type == .getInboxItem }.map(\.itemId) == ["a"])
    }

    /// The item was opened, put back on the schedule with "remind me again" (the Host clears its opened time), and arrived
    /// again later in the same connection. Opening it then has to reach the Host, or it stays new with its dot and badge.
    @Test func anItemThatArrivesAgainAfterBeingRescheduledIsOpenedAgain() async {
        let (store, sent) = makeStore()
        store.apply(snapshot(1, [item("a", .new)]))
        store.select("a")
        store.apply(snapshot(2, [item("a", .pending)]))
        store.apply(snapshot(3, [item("a", .scheduled)]))
        store.select(nil)
        store.apply(snapshot(4, [item("a", .new)]))
        store.select("a")
        await store.settleForTesting()
        #expect(sent.commands.filter { $0.type == .markInboxItemOpened }.map(\.itemId) == ["a", "a"])
    }

    @Test func anOpenedMarkThatCouldNotBeSentIsSentOnTheNextSelection() async {
        struct Offline: Error {}
        let attempts = Sent()
        var failureLogged = false
        let store = PickyInboxStore(environment: .init(send: { command in
            guard command.type == .markInboxItemOpened else { return }
            attempts.commands.append(command)
            if attempts.commands.count == 1 { throw Offline() }
        }, log: { _ in failureLogged = true }, undoWindow: .seconds(60)))
        store.apply(snapshot(1, [item("a", .new)]))
        store.select("a")
        await store.settleForTesting()
        // The failure is handled on its own task after the send; wait for it.
        for _ in 0..<100 where !failureLogged { await Task.yield() }
        #expect(failureLogged)
        store.select(nil)
        store.select("a")
        await store.settleForTesting()
        #expect(attempts.commands.map(\.itemId) == ["a", "a"])
    }

    /// The Host got the mark but could not save it (an `error` answer, no new snapshot): the item is still new, so the next
    /// selection sends the mark again.
    @Test func anOpenedMarkTheHostRefusedIsSentOnTheNextSelection() async throws {
        let (store, sent) = makeStore()
        store.apply(snapshot(1, [item("a", .new)]))
        store.select("a")
        await store.settleForTesting()
        let first = try #require(sent.commands.first { $0.type == .markInboxItemOpened })
        #expect(store.handleError(commandID: first.id, code: "inboxWriteFailed", message: "disk full"))
        store.select(nil)
        store.select("a")
        await store.settleForTesting()
        #expect(sent.commands.filter { $0.type == .markInboxItemOpened }.map(\.itemId) == ["a", "a"])
    }

    @Test func selectingAnItemThatIsNotNewOnlyLoadsIt() async {
        let (store, sent) = makeStore()
        store.apply(snapshot(1, [item("a", .pending), item("b", .scheduled)]))
        store.select("a")
        store.select("b")
        await store.settleForTesting()
        #expect(!sent.types().contains(.markInboxItemOpened))
    }

    @Test func theBodyArrivesWithTheCommandResultAndIsNotAskedForAgain() async throws {
        let (store, sent) = makeStore()
        let summary = item("a", .pending)
        store.apply(snapshot(1, [summary]))
        store.select("a")
        await store.settleForTesting()
        let ask = try #require(sent.commands.first { $0.type == .getInboxItem })
        store.apply(.commandResult(PickyInboxCommandResult(commandId: ask.id, item: PickyInboxItem(summary: summary, body: "본문"), items: nil, replaced: nil)))
        #expect(store.selectedItem?.body == "본문")
        store.apply(snapshot(2, [summary]))
        await store.settleForTesting()
        #expect(sent.commands.filter { $0.type == .getInboxItem }.count == 1)
        // An item replaced by a later post (newer `updatedAt`) is asked for again.
        store.apply(snapshot(3, [item("a", .pending, updatedAt: 200)]))
        await store.settleForTesting()
        #expect(sent.commands.filter { $0.type == .getInboxItem }.count == 2)
    }

    @Test func previewingABodyLoadsItWithoutSelectingOrOpeningTheItem() async throws {
        let (store, sent) = makeStore()
        let summary = item("a", .new)
        store.apply(snapshot(1, [summary]))
        store.preloadBody("a")
        store.preloadBody("a")
        store.preloadBody("unknown")
        await store.settleForTesting()
        // One request, no "opened" mark (the post stays new) and no selection.
        #expect(sent.types() == [.getInboxItem])
        #expect(store.selectedItemID == nil)
        let ask = try #require(sent.commands.first)
        store.apply(.commandResult(PickyInboxCommandResult(commandId: ask.id, item: PickyInboxItem(summary: summary, body: "본문"), items: nil, replaced: nil)))
        #expect(store.loadedItems["a"]?.body == "본문")
        #expect(store.items.first?.state == .new)
        // A body that is held is not asked for again.
        store.preloadBody("a")
        await store.settleForTesting()
        #expect(sent.commands.count == 1)
    }

    @Test func connectionLossResetsEverythingTheHostSaid() {
        let (store, _) = makeStore()
        store.apply(snapshot(9, [item("a", .new)]))
        store.select("a")
        store.connectionLost()
        #expect(store.items.isEmpty && store.newCount == 0 && store.usage == nil && store.selectedItem == nil)
        // The Host numbers its snapshots again after a reconnect.
        store.connectionStarted()
        store.apply(snapshot(1, [item("b", .new)]))
        #expect(store.items.map(\.id) == ["b"])
    }

    @Test func aDeletedItemDisappearsAtOnceAndComesBackOnUndo() async {
        let (store, sent) = makeStore()
        store.apply(snapshot(1, [item("a", .new), item("b", .new)]))
        store.requestRemoval("a")
        #expect(store.visibleItems.map(\.id) == ["b"])
        #expect(store.newCount == 1)
        store.undoRemoval()
        await store.settleForTesting()
        #expect(store.visibleItems.map(\.id) == ["a", "b"])
        #expect(!sent.types().contains(.removeInboxItem))
    }

    @Test func aDeletionIsSentOnlyWhenTheUndoWindowPasses() async throws {
        let (store, sent) = makeStore(undoWindow: .milliseconds(50))
        store.apply(snapshot(1, [item("a", .pending)]))
        store.requestRemoval("a")
        await store.settleForTesting()
        #expect(sent.types().filter { $0 == .removeInboxItem }.isEmpty)
        for _ in 0..<100 where sent.types().filter({ $0 == .removeInboxItem }).isEmpty {
            try await Task.sleep(for: .milliseconds(20))
            await store.settleForTesting()
        }
        #expect(sent.commands.filter { $0.type == .removeInboxItem }.map(\.itemId) == ["a"])
        #expect(store.pendingRemoval == nil)
    }

    /// Handling, deleting, or sending back the open item opens the one under it in the same tab (the one above at the bottom), so
    /// working down the list does not jump back to the top. Acting on another row from the list leaves the open item alone.
    @Test func actingOnTheOpenItemOpensTheNextOneInItsTab() async {
        let (store, sent) = makeStore()
        store.apply(snapshot(1, [item("s", .scheduled), item("a", .pending), item("b", .new), item("c", .pending), item("d", .done), item("e", .done)]))
        store.select("a")
        store.setDone("c", done: true)
        #expect(store.selectedItemID == "a")

        store.setDone("a", done: true)
        #expect(store.selectedItemID == "b")
        await store.settleForTesting()
        // The next one was new: opening it marks it opened, as a click would.
        #expect(sent.commands.filter { $0.type == .markInboxItemOpened }.map(\.itemId) == ["b"])

        store.select("c")
        store.requestRemoval("c")
        #expect(store.selectedItemID == "b")

        store.select("e")
        store.setDone("e", done: false)
        #expect(store.selectedItemID == "d")

        // Handling the only scheduled item leaves nothing to open in its tab.
        store.select("s")
        store.setDone("s", done: true)
        #expect(store.selectedItemID == nil)
        await store.settleForTesting()
        #expect(sent.commands.filter { $0.type == .setInboxItemDone }.map(\.itemId) == ["c", "a", "e", "s"])
    }

    @Test func aRefusedInboxCommandIsNotAnErrorForAnythingElse() {
        let (store, _) = makeStore()
        #expect(store.handleError(commandID: PickyInboxCommandID.make(), code: "inboxNotFound", message: "gone"))
        #expect(!store.handleError(commandID: "cmd-main-turn", code: "x", message: "y"))
        #expect(!store.handleError(commandID: nil, code: "x", message: "y"))
        #expect(PickyInboxCommandID.owns(PickyCommandEnvelope.setInboxItemDone("a", done: true).id))
    }

    @Test func nearTheLimitMeansEightyPercentOfItemsOrAttachmentBytes() {
        #expect(!PickyInboxUsage(items: 1599, maxItems: 2000, attachmentBytes: 0, maxAttachmentBytes: 100).isNearLimit)
        #expect(PickyInboxUsage(items: 1600, maxItems: 2000, attachmentBytes: 0, maxAttachmentBytes: 100).isNearLimit)
        #expect(PickyInboxUsage(items: 1, maxItems: 2000, attachmentBytes: 80, maxAttachmentBytes: 100).isNearLimit)
    }
}
