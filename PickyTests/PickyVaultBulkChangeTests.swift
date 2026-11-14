//
//  PickyVaultBulkChangeTests.swift
//  PickyTests
//
//  The Vault list's bulk edit (docs/vault-implementation.md 12): what it applies to is what the tab and the search leave in the
//  list, closed groups included; one patch carries only the settings the user chose; and the store sends it 500 ids at a time and
//  says how many items took it.
//

import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyVaultBulkChangeTests {
    private let personal = PickyVaultSource(kind: .chrome, label: "Personal")

    private func login(
        _ id: String, host: String? = nil, enabled: Bool = false, approval: PickyVaultApproval = .notify, source: PickyVaultSource? = nil,
        otp: PickyVaultOtpSettings? = nil
    ) -> PickyVaultItem {
        PickyVaultItem(
            id: id, name: host ?? id, kind: .login,
            target: PickyVaultTarget(hosts: [host ?? "\(id).example"], username: "me"),
            enabled: enabled, approval: approval, otp: otp, createdAt: Date(timeIntervalSince1970: 0), source: source
        )
    }

    // MARK: - What it applies to

    @Test func theTargetIsWhatTheTabAndTheSearchLeaveInTheList() {
        let items = [
            login("on-1", host: "github.com", enabled: true),
            login("on-2", host: "linear.app", enabled: true),
            login("off-1", host: "gist.github.com"),
        ]

        #expect(PickyVaultBulkTarget.make(items, tab: .all, query: "", expanded: []).ids == ["on-1", "on-2", "off-1"])
        #expect(PickyVaultBulkTarget.make(items, tab: .enabled, query: "", expanded: []).ids == ["on-1", "on-2"])
        #expect(PickyVaultBulkTarget.make(items, tab: .all, query: " github ", expanded: []).ids == ["on-1", "off-1"])
        #expect(PickyVaultBulkTarget.make(items, tab: .disabled, query: "github", expanded: []).ids == ["off-1"])
        #expect(PickyVaultBulkTarget.make(items, tab: .enabled, query: "nothing", expanded: []).isEmpty)
    }

    /// The items of a closed group are not on the screen but are in the tab: they count, and the dialog is told how many.
    @Test func itemsFoldedIntoAClosedGroupCountAndAreReportedAsFolded() {
        let items = [
            login("by-hand", enabled: true),
            login("chrome-1", source: personal),
            login("chrome-2", source: personal),
            login("f1", source: .file),
        ]

        let closed = PickyVaultBulkTarget.make(items, tab: .all, query: "", expanded: [])
        #expect(Set(closed.ids) == ["by-hand", "chrome-1", "chrome-2", "f1"])
        #expect(closed.foldedCount == 3)
        #expect(closed.foldedNote != nil)

        let opened = PickyVaultBulkTarget.make(items, tab: .all, query: "", expanded: [personal])
        #expect(opened.count == 4)
        #expect(opened.foldedCount == 1)

        // A search shows every match as a row, so nothing is folded.
        let searched = PickyVaultBulkTarget.make(items, tab: .all, query: "chrome", expanded: [])
        #expect(searched.ids == ["chrome-1", "chrome-2"])
        #expect(searched.foldedCount == 0)
        #expect(searched.foldedNote == nil)
    }

    // MARK: - What it sets

    @Test func thePatchCarriesOnlyWhatTheUserChose() {
        #expect(PickyVaultBulkChange().isEmpty)
        #expect(PickyVaultBulkChange(enabled: true).patch == PickyVaultItemPatch(enabled: true))
        #expect(PickyVaultBulkChange(subject: .main).patch == PickyVaultItemPatch(subject: .main))
        #expect(PickyVaultBulkChange(approval: .direct).patch == PickyVaultItemPatch(approval: .direct))
        #expect(
            PickyVaultBulkChange(enabled: false, subject: .pickle, approval: .notify(seconds: 10)).patch
                == PickyVaultItemPatch(enabled: false, subject: .pickle, approval: .notify, notifySeconds: 10)
        )
        // "Ask" without a limit clears a limit an item had; "ask, then deny" sets one.
        #expect(PickyVaultBulkChange(approval: .ask).patch == PickyVaultItemPatch(approval: .ask, askTimeout: .clear))
        #expect(PickyVaultBulkChange(approval: .askThenDeny(seconds: 60)).patch == PickyVaultItemPatch(approval: .ask, askTimeout: .seconds(60)))
    }

    @Test func turningOnCountsOnlyTheItemsThatAreOffNow() {
        let target = PickyVaultBulkTarget.make(
            [login("on", enabled: true), login("off-1"), login("off-2", source: personal)], tab: .all, query: "", expanded: []
        )

        #expect(PickyVaultBulkChange(enabled: true).turnsOnCount(in: target) == 2)
        #expect(PickyVaultBulkChange(enabled: false).turnsOnCount(in: target) == 0)
        #expect(PickyVaultBulkChange(approval: .direct).turnsOnCount(in: target) == 0)
    }

    /// The warning has to say when turning on also means "used without asking": the change sets it, or the items already had it.
    @Test func turningOnCountsTheItemsThatWillThenBeUsedWithoutAsking() {
        let target = PickyVaultBulkTarget.make(
            [login("on", enabled: true, approval: .direct), login("off-notify"), login("off-ask", approval: .ask), login("off-direct", approval: .direct)],
            tab: .all, query: "", expanded: []
        )
        let turnOn = PickyVaultBulkChange(enabled: true)
        let turnOnDirect = PickyVaultBulkChange(enabled: true, approval: .direct)
        let turnOnAsk = PickyVaultBulkChange(enabled: true, approval: .ask)

        // Left alone, only the item that was already "use without asking" counts; an item that is on is not being turned on.
        #expect(turnOn.turnsOnWithoutAskingCount(in: target) == 1)
        #expect(turnOnDirect.turnsOnWithoutAskingCount(in: target) == 3)
        #expect(turnOnAsk.turnsOnWithoutAskingCount(in: target) == 0)
        #expect(PickyVaultBulkChange(approval: .direct).turnsOnWithoutAskingCount(in: target) == 0)

        // Three different things to tell the user, and nothing when no item turns on.
        let warnings = [turnOnAsk, turnOn, turnOnDirect].map { $0.turnOnWarning(in: target) }
        #expect(warnings.allSatisfy { $0 != nil })
        #expect(Set(warnings).count == 3)
        #expect(PickyVaultBulkChange(approval: .direct).turnOnWarning(in: target) == nil)
        #expect(PickyVaultBulkChange(enabled: false).turnOnWarning(in: target) == nil)
    }

    @Test func theOtpNoteNeedsAnItemWithAnOtp() {
        let plain = PickyVaultBulkTarget.make([login("a")], tab: .all, query: "", expanded: [])
        let withOtp = PickyVaultBulkTarget.make([login("a"), login("b", otp: PickyVaultOtpSettings(approval: .ask, notifySeconds: 5))], tab: .all, query: "", expanded: [])

        #expect(!plain.hasOtp)
        #expect(withOtp.hasOtp)
    }

    // MARK: - Sending

    /// The Host's side: records the bulk commands and answers each with the ids it has, or refuses after a number of them.
    private final class Host {
        var commands: [PickyCommandEnvelope] = []
        var absentIDs: Set<String> = []
        var refusesAfter: Int?
        weak var store: PickyVaultStore?

        func receive(_ command: PickyCommandEnvelope) {
            guard command.type == .updateVaultItems else { return }
            commands.append(command)
            let count = commands.count
            Task { @MainActor [weak self] in
                guard let self, let store = self.store else { return }
                if let after = self.refusesAfter, count > after {
                    _ = store.handleError(commandID: command.id, code: PickyVaultErrorCode.writeFailed, message: "refused")
                    return
                }
                var result = PickyVaultCommandResult(commandId: command.id, item: nil, uses: nil)
                result.updated = (command.itemIds ?? []).filter { !self.absentIDs.contains($0) }
                store.apply(.commandResult(result))
            }
        }
    }

    private func makeStore(items: [PickyVaultItem]) -> (PickyVaultStore, Host) {
        let host = Host()
        let store = PickyVaultStore(environment: .init(send: { host.receive($0) }, log: { _ in }, values: PickyVaultInMemoryValueStore(), commandTimeout: .seconds(5)))
        host.store = store
        store.connectionStarted()
        store.apply(PickyVaultSnapshot(revision: 1, items: items, grants: [], notices: []))
        return (store, host)
    }

    @Test func oneChangeGoesToEveryItemAndTheListShowsIt() async {
        let (store, host) = makeStore(items: [login("a"), login("b"), login("c", enabled: true)])
        let patch = PickyVaultBulkChange(enabled: true, approval: .direct).patch

        let outcome = await store.updateItems(["a", "b"], patch: patch)

        #expect(outcome == PickyVaultStore.UpdateOutcome(updated: 2, failed: 0))
        #expect(host.commands.map { $0.itemIds ?? [] } == [["a", "b"]])
        #expect(host.commands.first?.patch == patch)
        #expect(store.items.map(\.enabled) == [true, true, true])
        #expect(store.items.map(\.approval) == [.direct, .direct, store.item(id: "c")?.approval])
        #expect(PickyVaultBulkChange.note(for: outcome) == nil)
    }

    @Test func manyItemsGoInBatchesOfFiveHundredAndAnIdTheHostDoesNotHaveIsNotAFailure() async {
        let ids = (0..<1_203).map { "p\($0)" }
        let (store, host) = makeStore(items: ids.map { login($0, source: personal) })
        host.absentIDs = ["p7"]

        let outcome = await store.updateItems(ids, patch: PickyVaultItemPatch(subject: .main))

        #expect(host.commands.map { $0.itemIds?.count } == [500, 500, 203])
        #expect(outcome == PickyVaultStore.UpdateOutcome(updated: 1_202, failed: 0))
    }

    @Test func aRefusedBatchStopsTheOnesAfterItAndWhatWentBeforeStays() async {
        let ids = (0..<1_203).map { "p\($0)" }
        let (store, host) = makeStore(items: ids.map { login($0, source: personal) })
        host.refusesAfter = 1

        let outcome = await store.updateItems(ids, patch: PickyVaultItemPatch(enabled: true))

        // The first batch went; the second was refused, and the third was never sent.
        #expect(host.commands.count == 2)
        #expect(outcome == PickyVaultStore.UpdateOutcome(updated: 500, failed: 703))
        #expect(store.items.filter(\.enabled).count == 500)
        #expect(PickyVaultBulkChange.note(for: outcome) != nil)
    }
}
