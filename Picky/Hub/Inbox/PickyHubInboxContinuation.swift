//
//  PickyHubInboxContinuation.swift
//  Picky
//
//  Writing back from an inbox item (docs/inbox-plan.md 4.7). The message always goes to the main agent, whoever left
//  the item, so the field behaves the same on every item; a Pickle's own conversation is one click away on "Open
//  Pickle". It carries the item's id and title as context and never its body, so the agent reads the body, and who
//  left it, with its `inbox` tool.
//

import Foundation

enum PickyHubInboxContinuation {
    /// A neutral context packet: the user's words and the item they answer, nothing captured from the screen.
    /// The words are typed text, like the Hub conversation's own field ("text-follow-up" would make the daemon answer
    /// at the cursor and aloud).
    static func context(text: String, item: PickyInboxItemSummary, now: Date = Date()) -> PickyContextPacket {
        PickyContextPacket(
            id: "context-\(UUID().uuidString)",
            source: "text",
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
