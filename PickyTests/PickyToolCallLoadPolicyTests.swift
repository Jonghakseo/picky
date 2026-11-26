//
//  PickyToolCallLoadPolicyTests.swift
//  PickyTests
//
//  When the tool call panel reads a call's original and what it says meanwhile.
//

import Testing
@testable import Picky

struct PickyToolCallLoadPolicyTests {
    private typealias Policy = PickyToolCallLoadPolicy

    @Test func returningToAFinishedCallWhoseResultWasPendingReadsItAgainInsteadOfSpinning() {
        // The panel's retry count starts over when it shows the call again.
        #expect(Policy.action(state: .pending, isRunning: false, hasOriginal: true, pendingRetries: 0) == .retryAfterPause)
        #expect(Policy.note(state: .pending, isRunning: false, hasOriginal: true, pendingRetries: 0) == .loading)
    }

    @Test func pendingReadsStopAtTheLimitAndOfferRetry() {
        let limit = Policy.pendingRetryLimit
        #expect(Policy.action(state: .pending, isRunning: false, hasOriginal: true, pendingRetries: limit) == .none)
        #expect(Policy.note(state: .pending, isRunning: false, hasOriginal: true, pendingRetries: limit) == .storedPreview(retryable: true))
    }

    @Test func aRunningCallWaitsForItsResultWithoutRetrying() {
        #expect(Policy.action(state: .pending, isRunning: true, hasOriginal: true, pendingRetries: 0) == .none)
        #expect(Policy.note(state: .pending, isRunning: true, hasOriginal: true, pendingRetries: 0) == .none)
    }

    @Test func aNewUnreadDetailModelIsRead() {
        #expect(Policy.action(state: .idle, isRunning: false, hasOriginal: true, pendingRetries: 2) == .load)
    }

    @Test func aCommandFromTheComposerShowsItsPreviewAsFinal() {
        let id = "user-bash-6F1C"
        #expect(!Policy.hasOriginal(toolCallID: id))
        #expect(Policy.hasOriginal(toolCallID: "toolu_01"))
        for state: PickyToolHistoryDetailModel.State in [.idle, .pending, .unsupported, .unavailable] {
            #expect(Policy.action(state: state, isRunning: false, hasOriginal: false, pendingRetries: 0) == .none)
            #expect(Policy.note(state: state, isRunning: false, hasOriginal: false, pendingRetries: 0) == .none)
            #expect(Policy.isSettled(state: state, hasOriginal: false))
        }
    }

    @Test func aChangedConversationOffersNoRetry() {
        #expect(Policy.note(state: .sourceChanged, isRunning: false, hasOriginal: true, pendingRetries: 0) == .storedPreview(retryable: false))
    }
}
