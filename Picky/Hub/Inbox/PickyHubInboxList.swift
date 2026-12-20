//
//  PickyHubInboxList.swift
//  Picky
//
//  The inbox page's list column: the rows of one tab. Clicking a row opens it and gives the list the keyboard, so the open
//  item can be handled without the detail: E handles it (or puts a handled one back), Delete deletes it with the same undo
//  bar, and the arrow keys move to the row above or below.
//

import SwiftUI

struct PickyHubInboxList: View {
    @ObservedObject var store: PickyInboxStore
    let tab: PickyInboxStore.Tab
    let sourceLabel: (PickyInboxItemSummary) -> String
    /// What the row's buttons, its menu, and the keys do: the same store calls as the detail's buttons.
    let rowActions: (PickyInboxItemSummary) -> PickyHubInboxRow.Actions
    @FocusState private var isFocused: Bool

    /// E on a US layout, and the jamo the same key types while the Korean input source is on.
    private static let markDoneKeys = CharacterSet(charactersIn: "eEㄷ")

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView(.vertical, showsIndicators: false) {
                VStack(alignment: .leading, spacing: 2) {
                    ForEach(store.items(in: tab)) { item in
                        PickyHubInboxRow(
                            item: item,
                            sourceLabel: sourceLabel(item),
                            isSelected: item.id == store.selectedItemID,
                            actions: rowActions(item)
                        ) {
                            store.select(item.id)
                            isFocused = true
                        }
                        .id(item.id)
                    }
                }
                .padding(6) // design-token-exception: the approved inbox mockup's list inset, moved from the page
            }
            .focusable()
            .focusEffectDisabled()
            .focused($isFocused)
            .onKeyPress(characters: Self.markDoneKeys) { press in
                // ⌘E and the like are someone's shortcut, not a request to handle the item. Shift stays, for a capital E.
                guard press.modifiers.isDisjoint(with: [.command, .control, .option]),
                      let item = store.selectedSummary else { return .ignored }
                rowActions(item).toggleDone()
                return .handled
            }
            // ⌫ and ⌦ reach a focused view as the Delete command, not as key presses.
            .onDeleteCommand {
                guard let item = store.selectedSummary else { return }
                rowActions(item).delete()
            }
            .onKeyPress(keys: [.upArrow, .downArrow]) { press in
                let ids = store.items(in: tab).map(\.id)
                guard let id = PickyHubInboxPresentation.adjacentID(in: ids, from: store.selectedItemID, down: press.key == .downArrow) else { return .ignored }
                store.select(id)
                proxy.scrollTo(id)
                return .handled
            }
        }
    }
}
