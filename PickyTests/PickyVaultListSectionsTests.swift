//
//  PickyVaultListSectionsTests.swift
//  PickyTests
//
//  How the Vault list folds imported logins (docs/vault-implementation.md 11.7): the turned-off items of one import source become one
//  group under the rows, a turned-on item stays a row, a search shows every match as a row, and no group is ever empty.
//

import Foundation
import Testing
@testable import Picky

struct PickyVaultListSectionsTests {
    private let personal = PickyVaultSource(kind: .chrome, label: "Personal")
    private let work = PickyVaultSource(kind: .chrome, label: "Work")

    private func login(_ id: String, host: String? = nil, enabled: Bool = false, source: PickyVaultSource? = nil) -> PickyVaultItem {
        PickyVaultItem(
            id: id, name: host ?? id, kind: .login,
            target: PickyVaultTarget(hosts: [host ?? "\(id).example"], username: "me"),
            enabled: enabled, createdAt: Date(timeIntervalSince1970: 0), source: source
        )
    }

    private func ids(_ items: [PickyVaultItem]) -> [String] { items.map(\.id) }

    /// Regression (VM check, 2026-11-14): 300 logins imported at once share a creation time, so the list's order (time, then a
    /// random id) showed site083, site173, ... inside the group.
    @Test func aGroupListsItsItemsByNameWhateverOrderTheyArriveIn() {
        let items = [
            login("id-3", host: "site10.example.com", source: personal),
            login("id-1", host: "site2.example.com", source: personal),
            login("id-2", host: "Alpha.example.com", source: personal),
        ]

        let sections = PickyVaultListSections.make(items, tab: .all, query: "")

        #expect(sections.groups.first?.items.map(\.name) == ["Alpha.example.com", "site2.example.com", "site10.example.com"])
    }

    @Test func turnedOffImportedItemsFoldIntoOneGroupPerSourceAndEverythingElseStaysARow() {
        let items = [
            login("by-hand-off"),
            login("p1", source: personal),
            login("in-use", enabled: true, source: personal),
            login("f1", source: .file),
            login("w1", source: work),
            login("p2", source: personal),
            login("by-hand-on", enabled: true),
        ]

        let sections = PickyVaultListSections.make(items, tab: .all, query: "")

        // An item without a source is a row whether it is on or off; an imported one that is on is a row too.
        #expect(ids(sections.rows) == ["by-hand-off", "in-use", "by-hand-on"])
        // Chrome profiles by name, then the file.
        #expect(sections.groups.map(\.source) == [personal, work, .file])
        #expect(sections.groups.map { ids($0.items) } == [["p1", "p2"], ["w1"], ["f1"]])
    }

    @Test func theOffTabFoldsTheSameWayAndTheInUseTabHasNoGroups() {
        let items = [login("p1", source: personal), login("in-use", enabled: true, source: personal), login("by-hand-off")]

        let off = PickyVaultListSections.make(items, tab: .disabled, query: "")
        #expect(ids(off.rows) == ["by-hand-off"])
        #expect(off.groups.map { ids($0.items) } == [["p1"]])

        let on = PickyVaultListSections.make(items, tab: .enabled, query: "")
        #expect(ids(on.rows) == ["in-use"])
        #expect(on.groups.isEmpty)
    }

    @Test func aSearchShowsEveryMatchAsARowSoItCanBeTurnedOnWithoutOpeningAGroup() {
        let items = [
            login("a", host: "github.com", source: personal),
            login("b", host: "gitlab.com", source: personal),
            login("c", host: "github.io", enabled: true, source: .file),
            login("d", host: "example.org", source: work),
        ]

        let sections = PickyVaultListSections.make(items, tab: .all, query: " git ")

        #expect(ids(sections.rows) == ["a", "b", "c"])
        #expect(sections.groups.isEmpty)
        // Spaces alone are no search.
        #expect(PickyVaultListSections.make(items, tab: .all, query: "   ").groups.count == 2)
    }

    @Test func aGroupWithNoTurnedOffItemIsNotThere() {
        // Every item of the source was turned on, so each is a row and the source has no group.
        let items = [login("a", enabled: true, source: personal), login("b", enabled: true, source: personal)]

        let sections = PickyVaultListSections.make(items, tab: .all, query: "")

        #expect(ids(sections.rows) == ["a", "b"])
        #expect(sections.groups.isEmpty)
        #expect(PickyVaultListSections.make([], tab: .all, query: "").isEmpty)
    }

    @Test func turningAnItemOnMovesItOutOfItsGroupAndTurningItOffMovesItBack() {
        var items = [login("a", source: personal), login("b", source: personal)]
        items[0].enabled = true
        let turnedOn = PickyVaultListSections.make(items, tab: .all, query: "")
        #expect(ids(turnedOn.rows) == ["a"])
        #expect(turnedOn.groups.map { ids($0.items) } == [["b"]])

        items[0].enabled = false
        let turnedOff = PickyVaultListSections.make(items, tab: .all, query: "")
        #expect(turnedOff.rows.isEmpty)
        #expect(turnedOff.groups.map { ids($0.items) } == [["a", "b"]])
    }

    @Test func aChromeSourceWithoutAProfileNameComesBeforeTheNamedOnes() {
        let unnamed = PickyVaultSource(kind: .chrome)
        let items = [login("w", source: work), login("f", source: .file), login("u", source: unnamed), login("p", source: personal)]

        let sources = PickyVaultListSections.make(items, tab: .all, query: "").groups.map(\.source)

        #expect(sources == [unnamed, personal, work, .file])
    }

    @Test func aProfileNameBecomesALabelTheHostTakes() {
        #expect(PickyVaultSource.chrome(profileName: "  개인\n") == PickyVaultSource(kind: .chrome, label: "개인"))
        #expect(PickyVaultSource.chrome(profileName: "") == PickyVaultSource(kind: .chrome))
        #expect(PickyVaultSource.chrome(profileName: "a\u{7}b").label == "ab")
        // The Host counts UTF-16 units and allows 80: a longer name is cut, never in the middle of a character.
        let cut = PickyVaultSource.chrome(profileName: String(repeating: "😀", count: 50))
        #expect(cut.label?.utf16.count == 80)
        #expect(cut.label == String(repeating: "😀", count: 40))
    }
}
