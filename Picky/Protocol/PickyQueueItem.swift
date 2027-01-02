//
//  PickyQueueItem.swift
//  Picky
//

import Foundation

/// One steer or follow-up waiting in a session's queue, as agentd projects it.
struct PickyQueueItem: Codable, nonisolated Equatable {
    /// The text the runtime holds, which for a Picky submission is the built prompt envelope.
    let text: String
    /// The user's own instruction, resolved by agentd. Nil for queue items journaled before
    /// the daemon sent this field, and for anything an older daemon sends now: a
    /// `PICKY_AGENTD_ROOT` dev override can point a current app at a pre-Phase-0 agentd.
    /// Callers fall back to `text`.
    let displayText: String?
    let enqueuedAt: Date
    let id: String?
    /// Display-only screenshot count. Never a restorable attachment reference.
    let attachedImagesCount: Int?
    /// The screenshots this entry will send, for its waiting row. Nil without screenshots, and for a queue
    /// item from a daemon older than this field, which sends the count alone.
    let screenContext: PickyScreenContextAttachment?

    init(
        text: String,
        enqueuedAt: Date,
        id: String? = nil,
        attachedImagesCount: Int? = nil,
        displayText: String? = nil,
        screenContext: PickyScreenContextAttachment? = nil
    ) {
        self.text = text
        self.displayText = displayText
        self.enqueuedAt = enqueuedAt
        self.id = id
        self.attachedImagesCount = attachedImagesCount
        self.screenContext = screenContext
    }

    /// The text every surface shows and restores into the composer. Never the prompt envelope:
    /// agentd resolves it, and an older item without `displayText` predates envelope wrapping
    /// for that queue or was queued as raw text.
    var userFacingText: String { displayText ?? text }
}
