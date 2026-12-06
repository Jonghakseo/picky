//
//  PickyWorkProcessPanelModel.swift
//  Picky
//
//  The work process panel beside the HUD card: what the current request has
//  thought and run so far, kept up to date from the session projection while
//  the panel is open.
//

import Combine
import Foundation

@MainActor
final class PickyWorkProcessPanelModel: ObservableObject {
    let sessionID: String
    @Published private(set) var timeline = PickyWorkProcessTimeline()
    /// Runs the user unfolded, by run id.
    @Published private(set) var expandedRuns: Set<String> = []
    /// Opens one call of the current request in the tool call panel.
    var onOpenCall: ((String) -> Void)?
    /// Opens the current request's calls in the tool history window.
    var onOpenHistoryWindow: (() -> Void)?

    private var requestStart: Date?
    private var retainedThoughts: [PickyWorkProcessThought] = []
    private var memo = PickyToolHistoryEntryMemo()
    private var updates: AnyCancellable?

    init(sessionID: String, card: PickySessionCard?,
         updates: AnyPublisher<PickySessionCard?, Never>) {
        self.sessionID = sessionID
        apply(card)
        self.updates = updates.sink { [weak self] card in self?.apply(card) }
    }

    var documentID: String { PickyReportDocumentID.workProcess(sessionID: sessionID) }

    func apply(_ card: PickySessionCard?) {
        guard let card else { return }
        let start = PickyWorkProcessTimelinePolicy.requestStart(messages: card.messages)
        if start != requestStart {
            requestStart = start
            retainedThoughts = []
            expandedRuns = []
        }
        let scope = PickyToolHistoryScope.dateRange(start: start, end: nil)
        let entries = PickyToolHistoryRenderer.entries(from: card.tools, scope: scope, memo: &memo)
        let next = PickyWorkProcessTimelinePolicy.timeline(.init(
            messages: card.messages,
            entries: entries,
            isRunning: card.status == .running,
            isWritingReply: card.isWritingReply,
            isPreparingToolCall: card.isPreparingToolCall,
            retainedThoughts: retainedThoughts
        ))
        retainedThoughts = next.items.compactMap { item in
            guard case .thought(var thought) = item else { return nil }
            thought.isLive = false
            return thought
        }
        if next != timeline { timeline = next }
    }

    func isExpanded(_ run: PickyWorkProcessToolRun) -> Bool { expandedRuns.contains(run.id) }

    func expand(_ run: PickyWorkProcessToolRun) { expandedRuns.insert(run.id) }

    func openCall(_ toolCallID: String) { onOpenCall?(toolCallID) }

    /// Plain text of everything listed, for the copy button.
    var copyText: String {
        timeline.items.map { item in
            switch item {
            case .thought(let thought):
                return "\(PickyWorkProcessText.thoughtLabel(thought))\n\(thought.text)"
            case .tools(let run):
                return run.entries.map { entry in
                    "- \(PickyToolHistoryPresentation.displayName(for: entry)) \(PickyToolHistoryPresentation.title(for: entry))"
                }.joined(separator: "\n")
            }
        }.joined(separator: "\n\n")
    }

    func close() {
        updates = nil
    }
}

/// Wording shared by the panel and its copy text.
enum PickyWorkProcessText {
    static func thoughtLabel(_ thought: PickyWorkProcessThought) -> String {
        if thought.isLive { return L10n.t("hud.workProcess.thinkingLive") }
        let time = thought.at.formatted(Date.FormatStyle(date: .omitted, time: .standard)
            .locale(LocaleManager.shared.effectiveLocale))
        return L10n.t("hud.workProcess.thinkingAt", time)
    }

    static func summary(_ timeline: PickyWorkProcessTimeline) -> String {
        [
            L10n.t("hud.workProcess.thisRequest"),
            L10n.t("hud.workProcess.thoughtCount", Int64(timeline.thoughtCount)),
            L10n.t("hud.activity.summary.toolCount", Int64(timeline.toolCount)),
        ].joined(separator: " · ")
    }
}
