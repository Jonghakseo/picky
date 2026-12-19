//
//  PickyHeldInput.swift
//  Picky
//

import Foundation

/// A queued input a stop set aside instead of discarding, because it or an input queued with it
/// carried screen images the composer cannot hold. It waits, in queue order, until the user sends,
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

    init(id: String, kind: Kind, text: String, enqueuedAt: Date, heldAt: Date, attachedImagesCount: Int? = nil) {
        self.id = id
        self.kind = kind
        self.text = text
        self.enqueuedAt = enqueuedAt
        self.heldAt = heldAt
        self.attachedImagesCount = attachedImagesCount
    }
}
