//
//  PickyConversationReadPositionStore.swift
//  Picky
//
//  Remembers, per Pickle, the last message that was on screen while the
//  transcript was scrolled to its end. Reopening the card resumes at the first
//  message after it instead of the transcript's last line. This is a per-Mac
//  reading position, not session state, so it stays out of the daemon.
//

import Foundation

protocol PickyConversationReadPositionStoring: AnyObject {
    func lastReadMessageID(for sessionID: String) -> String?
    func setLastReadMessageID(_ messageID: String, for sessionID: String)
    func prune(knownSessionIDs: Set<String>)
}

final class PickyUserDefaultsConversationReadPositionStore: PickyConversationReadPositionStoring {
    static let shared = PickyUserDefaultsConversationReadPositionStore()
    static let key = "PickyConversationLastReadMessageIDBySessionID"

    private let defaults: UserDefaults

    init(defaults: UserDefaults = PickyRuntimeEnvironment.userDefaults) {
        self.defaults = defaults
    }

    func lastReadMessageID(for sessionID: String) -> String? {
        guard !sessionID.isEmpty else { return nil }
        return positions()[sessionID]
    }

    /// Called on every geometry pass that finds the end in view, so an
    /// unchanged position must not write.
    func setLastReadMessageID(_ messageID: String, for sessionID: String) {
        guard !sessionID.isEmpty, !messageID.isEmpty else { return }
        var positions = positions()
        guard positions[sessionID] != messageID else { return }
        positions[sessionID] = messageID
        defaults.set(positions, forKey: Self.key)
    }

    func prune(knownSessionIDs: Set<String>) {
        let positions = positions()
        let kept = positions.filter { knownSessionIDs.contains($0.key) }
        guard kept.count != positions.count else { return }
        if kept.isEmpty {
            defaults.removeObject(forKey: Self.key)
        } else {
            defaults.set(kept, forKey: Self.key)
        }
    }

    private func positions() -> [String: String] {
        defaults.dictionary(forKey: Self.key) as? [String: String] ?? [:]
    }
}

final class PickyInMemoryConversationReadPositionStore: PickyConversationReadPositionStoring {
    private var positions: [String: String]

    init(positions: [String: String] = [:]) {
        self.positions = positions
    }

    func lastReadMessageID(for sessionID: String) -> String? { positions[sessionID] }
    func setLastReadMessageID(_ messageID: String, for sessionID: String) { positions[sessionID] = messageID }
    func prune(knownSessionIDs: Set<String>) { positions = positions.filter { knownSessionIDs.contains($0.key) } }
}
