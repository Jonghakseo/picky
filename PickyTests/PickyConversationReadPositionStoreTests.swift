//
//  PickyConversationReadPositionStoreTests.swift
//  PickyTests
//

import Foundation
import Testing
@testable import Picky

struct PickyConversationReadPositionStoreTests {
    /// Reading positions must survive an app restart and drop sessions the
    /// daemon no longer knows.
    @Test func userDefaultsStorePersistsAcrossInstancesAndPrunesUnknownSessions() throws {
        let suiteName = "PickyConversationReadPositionStoreTests.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let store = PickyUserDefaultsConversationReadPositionStore(defaults: defaults)
        store.setLastReadMessageID("message-3", for: "session-1")
        store.setLastReadMessageID("message-9", for: "session-2")
        store.setLastReadMessageID("message-4", for: "session-1")

        let reloaded = PickyUserDefaultsConversationReadPositionStore(defaults: defaults)
        #expect(reloaded.lastReadMessageID(for: "session-1") == "message-4")
        #expect(reloaded.lastReadMessageID(for: "session-2") == "message-9")
        #expect(reloaded.lastReadMessageID(for: "session-unknown") == nil)

        reloaded.prune(knownSessionIDs: ["session-2"])
        #expect(reloaded.lastReadMessageID(for: "session-1") == nil)
        #expect(reloaded.lastReadMessageID(for: "session-2") == "message-9")
    }
}
