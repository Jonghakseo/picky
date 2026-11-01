//
//  PickyRewindPickerPresentation.swift
//  Picky
//
//  What the rewind sheet shows for a list of daemon-cleaned rows and one selection: which rows are kept,
//  removed, or going back to the input box, where the "kept up to here" divider sits, and which words
//  the summary and the confirm button use. The daemon already cleaned each row's text; this only words it.
//

import Foundation

struct PickyRewindPickerPresentation: Equatable {
    /// What confirming would do. An answer keeps the conversation up to it; a message goes back to the input box.
    enum Mode: Equatable { case none, keepAnswer, editMessage }

    enum RowState: Equatable {
        /// Not removed by the current selection.
        case normal
        /// The newest answer: nothing follows it, so it cannot be picked.
        case current
        case chosen
        case removed
    }

    enum DividerPlacement: Equatable {
        case above(entryID: String)
        case below(entryID: String)
    }

    enum Summary: Equatable {
        case pickToSeeRemoved
        case removesMessagesAndReplies(messageCount: Int)
        case messageReturnsReplyRemoved
        case messageReturnsLaterRemoved
        case messageReturns
    }

    let targets: [PickyRewindTarget]
    let selectedID: String?

    init(targets: [PickyRewindTarget], selectedID: String?) {
        self.targets = targets
        // A selection that is not in the list, or not selectable, counts as none.
        let valid = selectedID.flatMap { id in targets.first { $0.entryId == id && $0.selectable } }
        self.selectedID = valid?.entryId
    }

    var selectedIndex: Int? {
        guard let selectedID else { return nil }
        return targets.firstIndex { $0.entryId == selectedID }
    }

    var selectedTarget: PickyRewindTarget? { selectedIndex.map { targets[$0] } }

    var mode: Mode {
        guard let selectedTarget else { return .none }
        return selectedTarget.role == .user ? .editMessage : .keepAnswer
    }

    func rowState(at index: Int) -> RowState {
        guard targets.indices.contains(index) else { return .normal }
        if let selectedIndex {
            if index == selectedIndex { return .chosen }
            if index > selectedIndex { return .removed }
        }
        return targets[index].selectable ? .normal : .current
    }

    var dividerPlacement: DividerPlacement? {
        guard let selectedTarget else { return nil }
        return selectedTarget.role == .user ? .above(entryID: selectedTarget.entryId) : .below(entryID: selectedTarget.entryId)
    }

    /// Messages the user sent that leave the conversation, the chosen one included when it returns to the input box.
    var removedUserMessageCount: Int {
        guard let selectedIndex else { return 0 }
        let first = mode == .editMessage ? selectedIndex : selectedIndex + 1
        return targets[first...].filter { $0.role == .user }.count
    }

    var summary: Summary {
        guard let selectedIndex else { return .pickToSeeRemoved }
        let after = targets[(selectedIndex + 1)...]
        switch mode {
        case .none: return .pickToSeeRemoved
        case .keepAnswer: return .removesMessagesAndReplies(messageCount: removedUserMessageCount)
        case .editMessage:
            if after.contains(where: { $0.role == .user }) { return .messageReturnsLaterRemoved }
            return after.isEmpty ? .messageReturns : .messageReturnsReplyRemoved
        }
    }

    var confirmTitleKey: String {
        switch mode {
        case .none: "hud.rewind.confirm"
        case .keepAnswer: "hud.rewind.confirm.keep"
        case .editMessage: "hud.rewind.confirm.edit"
        }
    }

    /// The selectable row one step up or down from the selection (or the nearest end when nothing is picked).
    func selectionMoved(by step: Int) -> String? {
        let selectable = targets.filter(\.selectable)
        guard !selectable.isEmpty else { return nil }
        guard let selectedID, let current = selectable.firstIndex(where: { $0.entryId == selectedID }) else {
            return step < 0 ? selectable.last?.entryId : selectable.first?.entryId
        }
        return selectable[min(max(current + step, 0), selectable.count - 1)].entryId
    }
}

// MARK: - Row wording

extension PickyRewindTarget {
    /// The row's one line of text in the user's language. The daemon sends only the cleaned text; the words for a
    /// table, a code block, images or an answer that never arrived come from the app's catalog.
    var displayText: String {
        if role == .assistant {
            switch status {
            case .cancelled where preview.isEmpty: return L10n.t("hud.rewind.preview.cancelled")
            case .failed where preview.isEmpty: return L10n.t("hud.rewind.preview.failed")
            default: break
            }
        }
        switch previewKind {
        case .text:
            return preview.isEmpty ? emptyText : preview
        case .table:
            return L10n.t("hud.rewind.preview.table", preview)
        case .code:
            let label = codeLanguage.map { L10n.t("hud.rewind.preview.codeLanguage", $0) } ?? L10n.t("hud.rewind.preview.code")
            return preview.isEmpty ? label : "\(label) · \(preview)"
        case .empty:
            return emptyText
        }
    }

    /// True when `displayText` stands in for text that is not there, so it reads as secondary.
    var displaysPlaceholder: Bool {
        switch previewKind {
        case .text: return preview.isEmpty
        case .empty: return true
        case .table, .code: return false
        }
    }

    /// An image chip belongs under the text; when images are all there is, the text itself says so.
    var showsImageChip: Bool { imageCount > 0 && !(previewKind == .empty || (previewKind == .text && preview.isEmpty)) }

    var imageCountText: String { L10n.t("hud.rewind.images", imageCount) }

    private var emptyText: String { imageCount > 0 ? imageCountText : L10n.t("hud.rewind.preview.empty") }

    var roleLabel: String { L10n.t(role == .user ? "hud.rewind.role.user" : "hud.rewind.role.assistant") }
}
