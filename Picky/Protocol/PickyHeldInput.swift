//
//  PickyHeldInput.swift
//  Picky
//

import Foundation

/// A queued input a stop set aside instead of discarding, with any screen images it carries (the
/// composer holds text only). It waits, in queue order, until the user sends,
/// edits, or deletes it; the per-item queue commands address it by `id`. `text` is the user's words.
struct PickyHeldInput: Codable, nonisolated Equatable, Identifiable {
    enum Kind: String, Codable, nonisolated Equatable {
        case steering
        case followUp
    }

    let id: String
    let kind: Kind
    let text: String
    let enqueuedAt: Date
    let heldAt: Date
    let attachedImagesCount: Int?
    /// The screenshots it carries, for its waiting row. Nil without screenshots, and for one held before the daemon sent this field.
    let screenContext: PickyScreenContextAttachment?

    init(
        id: String,
        kind: Kind,
        text: String,
        enqueuedAt: Date,
        heldAt: Date,
        attachedImagesCount: Int? = nil,
        screenContext: PickyScreenContextAttachment? = nil
    ) {
        self.id = id
        self.kind = kind
        self.text = text
        self.enqueuedAt = enqueuedAt
        self.heldAt = heldAt
        self.attachedImagesCount = attachedImagesCount
        self.screenContext = screenContext
    }
}
