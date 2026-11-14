//
//  PickyVaultBulkChange.swift
//  Picky
//
//  One change of the shared settings for many Vault items (docs/vault-implementation.md 12). What it applies to is what the tab
//  and the search leave in the list, so narrowing the list is how the user picks; nothing is selected row by row. A group that is
//  closed still counts, and the dialog says so. What changes is whether agents may use the items, who may, and what happens before
//  a use: the fields every item has. A name, a target, and a login's OTP settings stay with the item's own dialog. Pure values,
//  apart from any view.
//

import Foundation

/// The items a bulk edit applies to, fixed when its dialog opens.
struct PickyVaultBulkTarget: Equatable, Sendable {
    let tab: PickyVaultTab
    /// The search, trimmed; empty when the list is not searched.
    let query: String
    /// In the list's order: the rows, then each group's items.
    let items: [PickyVaultItem]
    /// How many of them sit inside a closed group, where the user does not see their rows.
    let foldedCount: Int

    var ids: [String] { items.map(\.id) }
    var count: Int { items.count }
    var isEmpty: Bool { items.isEmpty }
    /// Whether some item has an OTP, whose own approval a bulk edit leaves alone.
    var hasOtp: Bool { items.contains { $0.otp != nil } }

    /// `expanded`: the groups the user opened in the list.
    static func make(_ items: [PickyVaultItem], tab: PickyVaultTab, query: String, expanded: Set<PickyVaultSource>) -> PickyVaultBulkTarget {
        let sections = PickyVaultListSections.make(items, tab: tab, query: query)
        return PickyVaultBulkTarget(
            tab: tab,
            query: query.trimmingCharacters(in: .whitespacesAndNewlines),
            items: sections.rows + sections.groups.flatMap(\.items),
            foldedCount: sections.groups.filter { !expanded.contains($0.source) }.reduce(0) { $0 + $1.count }
        )
    }

    /// "Applies to items that are on (23)." or, with a search, "... that match "github" (5)."
    var summary: String {
        let number = Int64(count)
        if query.isEmpty {
            switch tab {
            case .all: return L10n.t("vault.bulk.target.all", number)
            case .enabled: return L10n.t("vault.bulk.target.enabled", number)
            case .disabled: return L10n.t("vault.bulk.target.disabled", number)
            }
        }
        switch tab {
        case .all: return L10n.t("vault.bulk.target.search.all", query, number)
        case .enabled: return L10n.t("vault.bulk.target.search.enabled", query, number)
        case .disabled: return L10n.t("vault.bulk.target.search.disabled", query, number)
        }
    }

    /// "Includes 289 inside closed groups.", when some are.
    var foldedNote: String? {
        foldedCount > 0 ? L10n.t("vault.bulk.target.folded", Int64(foldedCount)) : nil
    }
}

/// What a bulk edit sets. A field left nil stays as each item has it.
struct PickyVaultBulkChange: Equatable, Sendable {
    var enabled: Bool?
    var subject: PickyVaultSubjectChoice?
    var approval: PickyVaultApprovalChoice?

    var isEmpty: Bool { enabled == nil && subject == nil && approval == nil }

    /// The one patch sent for every item.
    var patch: PickyVaultItemPatch {
        var patch = approval?.patch ?? PickyVaultItemPatch()
        patch.enabled = enabled
        patch.subject = subject?.subject
        return patch
    }

    /// How many items that are off now this change turns on: what the dialog warns about before many logins open to agents at once.
    func turnsOnCount(in target: PickyVaultBulkTarget) -> Int {
        enabled == true ? target.items.filter { !$0.enabled }.count : 0
    }

    /// How many of the items this change turns on will then be used without asking: the ones it sets to "use without asking", or,
    /// when it leaves the approval alone, the ones that already are.
    func turnsOnWithoutAskingCount(in target: PickyVaultBulkTarget) -> Int {
        guard enabled == true else { return 0 }
        return target.items.filter { !$0.enabled && (approval ?? PickyVaultApprovalChoice(item: $0)) == .direct }.count
    }

    /// The dialog's warning before items open to agents: how many turn on, and whether agents will then use them without asking.
    /// Nil when the change turns nothing on.
    func turnOnWarning(in target: PickyVaultBulkTarget) -> String? {
        let turnsOn = turnsOnCount(in: target)
        guard turnsOn > 0 else { return nil }
        let withoutAsking = turnsOnWithoutAskingCount(in: target)
        if withoutAsking == 0 { return L10n.t("vault.bulk.turnsOn", Int64(turnsOn)) }
        if withoutAsking == turnsOn { return L10n.t("vault.bulk.turnsOn.direct", Int64(turnsOn)) }
        return L10n.t("vault.bulk.turnsOn.someDirect", Int64(turnsOn), Int64(withoutAsking))
    }

    /// What the page says when the change did not go through everywhere: nothing when every item took it.
    static func note(for outcome: PickyVaultStore.UpdateOutcome) -> String? {
        guard outcome.failed > 0 else { return nil }
        if outcome.updated > 0 {
            return L10n.t("vault.bulk.partial", Int64(outcome.updated), Int64(outcome.failed))
        }
        return L10n.t("vault.bulk.failed")
    }
}
