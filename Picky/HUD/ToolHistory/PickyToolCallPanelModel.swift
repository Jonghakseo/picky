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
    /// The last card built for each call, so a redraw that changed nothing in the call does not parse its output again.
    private var cards: [String: (input: PickyToolCallCardInput, card: PickyToolCallCard)] = [:]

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

    func card(for input: PickyToolCallCardInput, toolCallID: String) -> PickyToolCallCard {
        if let cached = cards[toolCallID], cached.input == input { return cached.card }
        let card = PickyToolCallCard.build(name: input.name, arguments: input.arguments, result: input.result,
                                           details: input.details, failed: input.failed, workingDirectory: input.workingDirectory)
        cards[toolCallID] = (input, card)
        return card
    }

    /// Stops every read the panel started.
    func close() {
        history.closeDetails()
        cards = [:]
    }
}

/// What a call's card is built from: the originals once they were read, the session's previews until then.
struct PickyToolCallCardInput: Equatable {
    let name: String
    let arguments: String?
    let result: String?
    let details: String?
    let failed: Bool
    let workingDirectory: String?

    @MainActor
    init(tool: PickyToolActivity, entry: PickyToolHistoryEntry, result: PickyToolHistoryDetailModel,
         arguments: PickyToolHistoryDetailModel, workingDirectory: String?) {
        let stored = tool.resultPreview ?? (tool.status != "running" ? tool.preview : nil)
        let ready = result.state == .ready
        name = tool.name
        self.arguments = arguments.state == .ready ? arguments.text : tool.argsPreview
        self.result = ready ? result.text : stored
        // The daemon sends a question's answer as its structured result, not as details.
        details = ready ? (tool.name == "ask_user_question" ? result.structuredResult : result.details) : nil
        failed = entry.status == .failed
        self.workingDirectory = workingDirectory
    }
}
