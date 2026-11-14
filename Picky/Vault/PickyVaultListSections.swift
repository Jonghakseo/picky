//
//  PickyVaultListSections.swift
//  Picky
//
//  How the Vault list is laid out once an import has brought in many logins (docs/vault-implementation.md 11.7). Only the screen
//  groups: every item keeps its own switch and its own rules. The turned-off items of one import source fold into one group row
//  under the ordinary rows, so a few hundred logins that are off do not bury the ones in use. A pure function of the items, the
//  tab, and the search, apart from any view.
//

import Foundation

/// The turned-off items one import source brought in, shown as one row until opened.
struct PickyVaultSourceGroup: Equatable, Identifiable, Sendable {
    let source: PickyVaultSource
    /// Turned off, by name.
    let items: [PickyVaultItem]

    var id: PickyVaultSource { source }
    var count: Int { items.count }

    /// "Imported from Chrome · Personal", "Imported from a file". A Chrome source without a profile name is just "Imported from Chrome".
    var title: String {
        switch source.kind {
        case .chrome, .unknown:
            if let label = source.label, !label.isEmpty { return L10n.t("vault.group.chrome.named", label) }
            return L10n.t("vault.group.chrome")
        case .file:
            return L10n.t("vault.group.file")
        }
    }

    /// The group as a sentence's subject: the same name the row shows.
    static func title(of source: PickyVaultSource) -> String { PickyVaultSourceGroup(source: source, items: []).title }
}

struct PickyVaultListSections: Equatable, Sendable {
    /// The rows of the list: items in use, items without a source, and every match of a search.
    var rows: [PickyVaultItem]
    /// Under the rows: the turned-off imported items, one group per source. Chrome profiles by name, then the file.
    var groups: [PickyVaultSourceGroup]

    var isEmpty: Bool { rows.isEmpty && groups.isEmpty }

    /// A search ungroups: every match is a row, so an item can be found and turned on without opening a group. The "In use" tab has
    /// nothing turned off to group. The turned-off items without a source stay rows.
    static func make(_ items: [PickyVaultItem], tab: PickyVaultTab, query: String) -> PickyVaultListSections {
        let matches = PickyVaultListPresentation.items(items, tab: tab, query: query)
        let isSearching = !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        guard !isSearching, tab != .enabled else { return PickyVaultListSections(rows: matches, groups: []) }

        var rows: [PickyVaultItem] = []
        var grouped: [PickyVaultSource: [PickyVaultItem]] = [:]
        for item in matches {
            if !item.enabled, let source = item.source {
                grouped[source, default: []].append(item)
            } else {
                rows.append(item)
            }
        }
        // One import creates its items in the same instant, so the list's own order (creation time, then a random id) scatters
        // them. Inside a group they go by name, which is what the user scans a few hundred sites by.
        let groups = grouped.keys.sorted(by: Self.sourceOrder).map { source in
            PickyVaultSourceGroup(source: source, items: (grouped[source] ?? []).sorted(by: Self.nameOrder))
        }
        return PickyVaultListSections(rows: rows, groups: groups)
    }

    private nonisolated static func nameOrder(_ a: PickyVaultItem, _ b: PickyVaultItem) -> Bool {
        let order = a.name.localizedStandardCompare(b.name)
        return order == .orderedSame ? a.id < b.id : order == .orderedAscending
    }

    /// Chrome profiles first, by name (a Chrome source without a name before the named ones), then the file.
    private nonisolated static func sourceOrder(_ a: PickyVaultSource, _ b: PickyVaultSource) -> Bool {
        let rank = { (source: PickyVaultSource) -> Int in source.kind == .file ? 1 : 0 }
        if rank(a) != rank(b) { return rank(a) < rank(b) }
        switch (a.label, b.label) {
        case (nil, nil): return false
        case (nil, _?): return true
        case (_?, nil): return false
        case (let left?, let right?):
            let order = left.localizedStandardCompare(right)
            return order == .orderedSame ? left < right : order == .orderedAscending
        }
    }
}
