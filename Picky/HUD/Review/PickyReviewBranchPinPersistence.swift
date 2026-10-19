//
//  PickyReviewBranchPinPersistence.swift
//  Picky
//
//  The branches the reviewer pinned in each repository's branch picker.
//

import Foundation

struct PickyReviewBranchPinPersistence {
    let load: (_ repositoryRoot: String) -> [String]
    let save: (_ repositoryRoot: String, _ branches: [String]) -> Void

    /// Not persisted: tests and previews.
    static var inMemory: PickyReviewBranchPinPersistence {
        final class Box {
            var pins: [String: [String]] = [:]
        }
        let box = Box()
        return PickyReviewBranchPinPersistence(
            load: { box.pins[$0] ?? [] },
            save: { box.pins[$0] = $1 }
        )
    }

    static let defaultsKey = "PickyReviewPinnedBranchesByRepository"

    static func userDefaults(_ defaults: UserDefaults = PickyRuntimeEnvironment.userDefaults) -> PickyReviewBranchPinPersistence {
        PickyReviewBranchPinPersistence(
            load: { root in
                (defaults.dictionary(forKey: defaultsKey) as? [String: [String]])?[root] ?? []
            },
            save: { root, branches in
                var entries = defaults.dictionary(forKey: defaultsKey) as? [String: [String]] ?? [:]
                entries[root] = branches.isEmpty ? nil : branches
                if entries.isEmpty {
                    defaults.removeObject(forKey: defaultsKey)
                } else {
                    defaults.set(entries, forKey: defaultsKey)
                }
            }
        )
    }
}
