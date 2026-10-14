//
//  PickyQuickReplyTTSDeduplicatorTests.swift
//  PickyTests
//

import Foundation
import Testing
@testable import Picky

struct PickyQuickReplyTTSDeduplicatorTests {
    private let start = Date(timeIntervalSinceReferenceDate: 1_000)

    private func check(
        _ deduplicator: inout PickyQuickReplyTTSDeduplicator,
        contextID: String = "context",
        kind: PickyQuickReplyKind = .main,
        sessionID: String? = nil,
        text: String = "done",
        at offset: TimeInterval
    ) -> Bool {
        deduplicator.isDuplicate(
            contextID: contextID,
            replyKind: kind,
            sessionID: sessionID,
            text: text,
            now: start.addingTimeInterval(offset)
        )
    }

    @Test func sameReplyWithinWindowIsDuplicateButFirstIsNot() {
        var deduplicator = PickyQuickReplyTTSDeduplicator()
        #expect(check(&deduplicator, at: 0) == false)
        #expect(check(&deduplicator, at: 0.5) == true)
    }

    @Test func sameReplyAfterWindowIsSpokenAgain() {
        var deduplicator = PickyQuickReplyTTSDeduplicator()
        #expect(check(&deduplicator, at: 0) == false)
        #expect(check(&deduplicator, at: 1.5) == false)
    }

    @Test func repeatsKeepRefreshingTheWindow() {
        var deduplicator = PickyQuickReplyTTSDeduplicator()
        #expect(check(&deduplicator, at: 0) == false)
        #expect(check(&deduplicator, at: 0.9) == true)
        #expect(check(&deduplicator, at: 1.8) == true)
    }

    @Test func anyDifferentFieldIsNotDuplicate() {
        var deduplicator = PickyQuickReplyTTSDeduplicator()
        #expect(check(&deduplicator, sessionID: "a", at: 0) == false)
        #expect(check(&deduplicator, sessionID: "b", at: 0.1) == false)
        #expect(check(&deduplicator, kind: .pickleCompletion, sessionID: "b", at: 0.2) == false)
        #expect(check(&deduplicator, contextID: "other", kind: .pickleCompletion, sessionID: "b", at: 0.3) == false)
        #expect(check(&deduplicator, contextID: "other", kind: .pickleCompletion, sessionID: "b", text: "next", at: 0.4) == false)
    }
}
