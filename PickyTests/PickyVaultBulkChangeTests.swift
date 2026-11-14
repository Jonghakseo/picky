//
//  PickyVaultBulkChangeTests.swift
//  PickyTests
//
//  The Vault list's bulk edit (docs/vault-implementation.md 12): what it applies to is what the tab and the search leave in the
//  list, closed groups included; one patch carries only the settings the user chose; and the store sends it 500 ids at a time and
//  says how many items took it.
//

import Foundation
import SwiftUI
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
        /// Keeps each answer until `release()`, as a Host that is slow to answer.
        var holds = false
        private var held: [(PickyCommandEnvelope, Int)] = []
        weak var store: PickyVaultStore?

        func receive(_ command: PickyCommandEnvelope) {
            guard command.type == .updateVaultItems else { return }
            commands.append(command)
            if holds {
                held.append((command, commands.count))
            } else {
                answer(command, count: commands.count)
            }
        }

        func release() {
            let waiting = held
            held = []
            holds = false
            for (command, count) in waiting { answer(command, count: count) }
        }

        private func answer(_ command: PickyCommandEnvelope, count: Int) {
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

    // MARK: - The dialog while the change is on its way

    /// Regression (review of 6ffba36ed): the dialog hid its close button while the change ran, but Esc and the backdrop still closed
    /// it. The page under it could then start a group's removal, which takes the items that are off as the list shows them, before
    /// the answer to a "turn on" had reached that list.
    @Test func theDialogCannotBeClosedUntilTheHostHasAnswered() async {
        let (store, host) = makeStore(items: [login("a", source: personal), login("b", source: personal)])
        host.holds = true
        let target = PickyVaultBulkTarget.make(store.visibleItems, tab: .all, query: "", expanded: [])
        let gate = PickyHubVaultBulkGate()
        let modalHost = PickyHubModalHost()
        let id = modalHost.present(accessibilityLabel: "Bulk edit", canDismiss: { gate.allowsClose }) { EmptyView() }

        let running = Task { @MainActor in await gate.apply(PickyVaultBulkChange(enabled: true), to: target, in: store) }
        for _ in 0..<400 where host.commands.isEmpty { try? await Task.sleep(for: .milliseconds(5)) }
        #expect(host.commands.count == 1)

        // What Esc and a click on the backdrop do.
        modalHost.dismiss()
        #expect(modalHost.presentationID == id)
        // A second press of the button sends nothing more.
        #expect(await gate.apply(PickyVaultBulkChange(enabled: true), to: target, in: store) == nil)
        #expect(host.commands.count == 1)

        host.release()
        let outcome = await running.value
        #expect(outcome == PickyVaultStore.UpdateOutcome(updated: 2, failed: 0))
        #expect(store.items.map(\.enabled) == [true, true])
        modalHost.dismiss(ifPresenting: id)
        #expect(modalHost.presentationID == nil)
    }

    /// A Host that never takes the change does not hold the dialog open for good: the refusal ends the run.
    @Test func aRefusedChangeLetsTheDialogCloseAgain() async {
        let (store, host) = makeStore(items: [login("a")])
        host.refusesAfter = 0
        let target = PickyVaultBulkTarget.make(store.visibleItems, tab: .all, query: "", expanded: [])
        let gate = PickyHubVaultBulkGate()

        let outcome = await gate.apply(PickyVaultBulkChange(enabled: true), to: target, in: store)

        #expect(outcome == PickyVaultStore.UpdateOutcome(updated: 0, failed: 1))
        #expect(gate.allowsClose)
    }
}
