//
//  PickyRewindProtocol.swift
//  Picky
//
//  Wire model for one row of the message-rewind picker (`rewindTargetsSnapshot`).
//

import Foundation

/// One row of the rewind picker: a message the user sent, or the answer that closed a turn. The daemon cleans the
/// text (`preview`, about 200 characters; `detail`, about 400, only when it adds something) so every client agrees.
nonisolated struct PickyRewindTarget: Equatable, Identifiable {
    enum Role: String, Decodable, Equatable { case user, assistant }
    /// What `preview` holds: ordinary text, a table's header cells, a code block's first line, or nothing.
    enum PreviewKind: String, Decodable, Equatable { case text, table, code, empty }
    /// How an answer ended. Anything but `normal` has no text of its own.
    enum Status: String, Decodable, Equatable { case normal, cancelled, failed, empty }

    var id: String { entryId }
    let entryId: String
    let role: Role
    let preview: String
    var previewKind: PreviewKind = .text
    var codeLanguage: String?
    var detail: String?
    var imageCount: Int = 0
    var status: Status = .normal
    /// False for the newest answer: nothing follows it, so there is nothing to remove.
    var selectable: Bool = true
    var createdAt: Date?
}

nonisolated extension PickyRewindTarget: Decodable {
    private enum CodingKeys: String, CodingKey {
        case entryId, role, preview, previewKind, codeLanguage, detail, imageCount, status, selectable, createdAt
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        entryId = try container.decode(String.self, forKey: .entryId)
        role = try container.decode(Role.self, forKey: .role)
        preview = try container.decode(String.self, forKey: .preview)
        // Unknown future values fall back instead of failing the whole list.
        previewKind = (try? container.decodeIfPresent(PreviewKind.self, forKey: .previewKind)) ?? .text
        codeLanguage = try container.decodeIfPresent(String.self, forKey: .codeLanguage)
        detail = try container.decodeIfPresent(String.self, forKey: .detail)
        imageCount = try container.decodeIfPresent(Int.self, forKey: .imageCount) ?? 0
        status = (try? container.decodeIfPresent(Status.self, forKey: .status)) ?? .normal
        selectable = try container.decodeIfPresent(Bool.self, forKey: .selectable) ?? true
        createdAt = try container.decodeIfPresent(Date.self, forKey: .createdAt)
    }
}
