//
//  PickyHubInboxContinuation.swift
//  Picky
//
//  Writing back from an inbox item (docs/inbox-plan.md 4.7). The message goes to whoever left the item: the Pickle
//  while it is in the dock, otherwise (archived or deleted) the main agent. It carries the item's id and title as
//  context and never its body, so the agent reads the body with its `inbox` tool.
//

import Foundation

enum PickyHubInboxContinuation {
    enum Route: Equatable {
        case pickle(sessionID: String)
        case main
    }

    /// A Pickle that left the item gets the answer while it is still in the dock. Items from the main agent, a Task,
    /// a scheduled job, or outside Picky, and from a Pickle that is archived or deleted, go to the main agent.
    /// `isLivePickle` answers from the dock's active sessions, which never hold an archived Pickle.
    static func route(for source: PickyInboxSource, isLivePickle: (String) -> Bool) -> Route {
        if source.kind == .pickle, let sessionID = source.sessionId, isLivePickle(sessionID) { return .pickle(sessionID: sessionID) }
        return .main
    }

    /// The name the input field speaks to: the Pickle's title, otherwise the main agent's name.
    static func targetName(route: Route, source: PickyInboxSource, mainAgentName: String) -> String {
        if case .pickle = route, let label = source.label?.trimmingCharacters(in: .whitespacesAndNewlines), !label.isEmpty { return label }
        return mainAgentName
    }

    /// A neutral context packet: the user's words and the item they answer, nothing captured from the screen.
    /// A Pickle gets a follow-up; for the main agent the words are typed text, like the Hub conversation's own field.
    static func context(text: String, item: PickyInboxItemSummary, route: Route, now: Date = Date()) -> PickyContextPacket {
        let source: String
        switch route {
        case .pickle: source = "text-follow-up"
        case .main: source = "text"
        }
        return PickyContextPacket(
            id: "context-\(UUID().uuidString)",
            source: source,
            capturedAt: now,
            transcript: text,
            selectedText: nil,
            cwd: nil,
            activeApp: nil,
            activeWindow: nil,
            browser: nil,
            screenshots: [],
            warnings: [],
            inboxItem: PickyInboxItemReference(id: item.id, title: item.title)
        )
    }
}
