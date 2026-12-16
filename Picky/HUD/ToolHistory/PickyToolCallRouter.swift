//
//  PickyToolCallRouter.swift
//  Picky
//
//  Decides where a Pickle's tool calls open: one call beside the HUD card in
//  the side panel, with its activity block a step away, the current request's
//  work process in the same panel, or the whole slice in the tool history
//  window when the card has no room beside it.
//

import Combine
import Foundation

@MainActor
final class PickyToolCallRouter {
    /// What the router reads of a Pickle to pick a slice and name its window.
    struct Session {
        let title: String
        let tools: [PickyToolActivity]
        let messages: [PickySessionMessage]
    }

    private let presenter: PickyToolHistoryPresenting
    private let storage: any PickySessionProjectionStorage
    private let client: any PickyAgentClient
    private let card: (String) -> Session?
    private let sidePanelHost: () -> PickyReportSidePanelHosting?

    init(
        presenter: PickyToolHistoryPresenting,
        storage: any PickySessionProjectionStorage,
        client: any PickyAgentClient,
        card: @escaping (String) -> Session?,
        sidePanelHost: @escaping () -> PickyReportSidePanelHosting?
    ) {
        self.presenter = presenter
        self.storage = storage
        self.client = client
        self.card = card
        self.sidePanelHost = sidePanelHost
    }

    func openHistory(sessionID: String, scope: PickyToolHistoryScope = .session) {
        pickySessionLog("open tool history session=\(sessionID) scope=\(scope)")
        let source = PickyToolHistorySource(sessionID: sessionID, storage: storage, client: client)
        presenter.openHistory(
            sessionID: sessionID, title: title(sessionID), scope: scope,
            snapshotProvider: { source.snapshot }, updates: source.updates, detailLoader: source.load
        )
    }

    func openHistoryForCurrentTurn(sessionID: String) {
        openHistory(sessionID: sessionID, scope: currentTurn(sessionID))
    }

    func openHistoryForAgentActivity(sessionID: String, messageID: String) {
        openHistory(sessionID: sessionID, scope: agentActivity(sessionID, messageID: messageID))
    }

    /// The calls of the turn an activity chip sums, as its call list and its panel both cut them.
    func activityScope(sessionID: String, messageID: String) -> PickyToolHistoryScope {
        agentActivity(sessionID, messageID: messageID)
    }

    /// Shows one call of an activity chip beside the card; the turn's other calls are a step away.
    func openCall(sessionID: String, messageID: String, toolCallID: String) {
        present(sessionID: sessionID, scope: agentActivity(sessionID, messageID: messageID), selecting: toolCallID)
    }

    /// Shows what the current request has thought and run beside the card, whatever the
    /// presence line under it says. Opening it again closes it. Without room beside the
    /// card the request's calls open in the tool history window.
    func openWorkProcessForCurrentTurn(sessionID: String) {
        let scope = currentTurn(sessionID)
        if PickyReportSidePanelState.shared.presentedDocumentID == PickyReportDocumentID.workProcess(sessionID: sessionID) {
            sidePanelHost()?.dismissReport()
            return
        }
        guard let host = sidePanelHost() else {
            openHistory(sessionID: sessionID, scope: scope)
            return
        }
        let model = PickyWorkProcessPanelModel(
            sessionID: sessionID, card: storage.session(id: sessionID),
            updates: storage.changes.map { $0.finalSnapshot.session(id: sessionID) }.eraseToAnyPublisher()
        )
        model.onOpenCall = { [weak self] toolCallID in
            guard let self else { return }
            // Opened inside the panel: the call stacks on the work process, and Back returns to it.
            present(sessionID: sessionID, scope: currentTurn(sessionID), selecting: toolCallID, origin: .panel)
        }
        model.onOpenHistoryWindow = { [weak self] in
            guard let self else { return }
            openHistory(sessionID: sessionID, scope: currentTurn(sessionID))
        }
        pickySessionLog("open work process panel session=\(sessionID)")
        switch host.presentWorkProcess(model) {
        case .presented:
            return
        case .noRoom, .noCard:
            model.close()
            openHistory(sessionID: sessionID, scope: scope)
        }
    }

    /// Side panel first, the tool history window when the card has no room beside it.
    /// Opening the call the panel already shows closes the panel.
    private func present(sessionID: String, scope: PickyToolHistoryScope, selecting toolCallID: String,
                         origin: PickyReportSidePanelOrigin = .outside) {
        let documentID = PickyReportDocumentID.toolCall(sessionID: sessionID, toolCallID: toolCallID)
        if PickyReportSidePanelState.shared.presentedDocumentID == documentID {
            sidePanelHost()?.dismissReport()
            return
        }
        guard let host = sidePanelHost() else {
            openHistory(sessionID: sessionID, scope: scope)
            return
        }
        let source = PickyToolHistorySource(sessionID: sessionID, storage: storage, client: client)
        let history = PickyToolHistoryViewerModel(
            title: title(sessionID), snapshot: source.snapshot, scope: scope,
            refresh: { source.snapshot }, detailLoader: source.load
        )
        history.connect(updates: source.updates)
        let model = PickyToolCallPanelModel(sessionID: sessionID, history: history, selectedID: toolCallID)
        model.onOpenHistoryWindow = { [weak self] in self?.openHistory(sessionID: sessionID, scope: scope) }
        pickySessionLog("open tool call panel session=\(sessionID) tool=\(toolCallID)")
        switch host.presentToolCalls(model, origin: origin) {
        case .presented:
            return
        case .noRoom, .noCard:
            model.close()
            openHistory(sessionID: sessionID, scope: scope)
        }
    }

    private func title(_ sessionID: String) -> String {
        card(sessionID)?.title ?? "Session"
    }

    private func currentTurn(_ sessionID: String) -> PickyToolHistoryScope {
        card(sessionID).map { PickyToolHistoryScopePolicy.currentTurn(messages: $0.messages) } ?? .session
    }

    private func agentActivity(_ sessionID: String, messageID: String) -> PickyToolHistoryScope {
        card(sessionID).map { PickyToolHistoryScopePolicy.agentActivity(messageID: messageID, messages: $0.messages) } ?? .session
    }
}
