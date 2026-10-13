//
//  PickyReviewDraftPersistence.swift
//  Picky
//
//  Keeps a Pickle's unsent review work, saved comments not yet sent and the
//  overall note, across window closes, app restarts, and updates. Comments
//  already sent are not kept: the Pickle has them.
//

import Foundation

nonisolated struct PickyReviewSavedDraft: Codable, Equatable, Sendable {
    var comments: [PickyReviewComment]
    var overallComment: String

    var isEmpty: Bool {
        comments.isEmpty && overallComment.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }
}

struct PickyReviewDraftPersistence {
    let load: (_ sessionID: String) -> PickyReviewSavedDraft?
    /// Nil removes the session's entry.
    let save: (_ sessionID: String, _ draft: PickyReviewSavedDraft?) -> Void

    /// Not persisted: tests and previews.
    static var inMemory: PickyReviewDraftPersistence {
        PickyReviewDraftPersistence(load: { _ in nil }, save: { _, _ in })
    }

    static let defaultsKey = "PickyReviewDraftsBySessionID"

    /// One JSON value per session under one key, so a save rewrites only that
    /// session's entry. Unreadable entries load as nothing rather than failing
    /// the review window.
    static func userDefaults(_ defaults: UserDefaults = PickyRuntimeEnvironment.userDefaults) -> PickyReviewDraftPersistence {
        PickyReviewDraftPersistence(
            load: { sessionID in
                guard !sessionID.isEmpty,
                      let entries = defaults.dictionary(forKey: defaultsKey) as? [String: Data],
                      let data = entries[sessionID] else { return nil }
                return try? JSONDecoder().decode(PickyReviewSavedDraft.self, from: data)
            },
            save: { sessionID, draft in
                guard !sessionID.isEmpty else { return }
                var entries = defaults.dictionary(forKey: defaultsKey) as? [String: Data] ?? [:]
                if let draft, !draft.isEmpty, let data = try? JSONEncoder().encode(draft) {
                    entries[sessionID] = data
                } else {
                    entries.removeValue(forKey: sessionID)
                }
                if entries.isEmpty {
                    defaults.removeObject(forKey: defaultsKey)
                } else {
                    defaults.set(entries, forKey: defaultsKey)
                }
            }
        )
    }
}
