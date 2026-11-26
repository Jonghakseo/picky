//
//  PickyToolCallPanelModel.swift
//  Picky
//
//  The tool calls of one activity block, one of them on screen in the side
//  panel beside the HUD card. The block's calls and their originals come from
//  the same history model the tool history window uses, so a call that is
//  still running fills in as it finishes.
//

import Combine
import Foundation

@MainActor
final class PickyToolCallPanelModel: ObservableObject {
    let sessionID: String
    let history: PickyToolHistoryViewerModel
    @Published private(set) var selectedID: String
    /// Told the document id of the call on screen, so the call list can mark its row.
    var onSelectionChange: ((String) -> Void)?
    /// Opens the same calls in the tool history window.
    var onOpenHistoryWindow: (() -> Void)?
    private var historyChange: AnyCancellable?

    init(sessionID: String, history: PickyToolHistoryViewerModel, selectedID: String) {
        self.sessionID = sessionID
        self.history = history
        self.selectedID = selectedID
        historyChange = history.objectWillChange.sink { [weak self] _ in self?.objectWillChange.send() }
    }

    var documentID: String { PickyReportDocumentID.toolCall(sessionID: sessionID, toolCallID: selectedID) }

    var entries: [PickyToolHistoryEntry] { history.entries }

    var selectedEntry: PickyToolHistoryEntry? { entries.first { $0.id == selectedID } }

    var selectedTool: PickyToolActivity? { history.tools.first { $0.toolCallId == selectedID } }

    /// 1-based place of the call on screen among the block's calls.
    var position: Int? { entries.firstIndex { $0.id == selectedID }.map { $0 + 1 } }

    var canSelectPrevious: Bool { (position ?? 1) > 1 }
    var canSelectNext: Bool { position.map { $0 < entries.count } ?? false }

    /// The call's result and arguments, read from the Pi session file on demand.
    /// The history model keeps them, so stepping back to a call does not read it again.
    var result: PickyToolHistoryDetailModel? { history.inlineDetail(toolCallID: selectedID) }
    var arguments: PickyToolHistoryDetailModel? { history.inlineArguments(toolCallID: selectedID) }

    func select(_ toolCallID: String) {
        guard toolCallID != selectedID, entries.contains(where: { $0.id == toolCallID }) else { return }
        selectedID = toolCallID
        onSelectionChange?(documentID)
    }

    func selectPrevious() {
        guard let position, position > 1 else { return }
        select(entries[position - 2].id)
    }

    func selectNext() {
        guard let position, position < entries.count else { return }
        select(entries[position].id)
    }

    /// Stops every read the panel started.
    func close() {
        history.closeDetails()
    }
}
