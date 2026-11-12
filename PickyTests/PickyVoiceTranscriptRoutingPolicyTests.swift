//
//  PickyVoiceTranscriptRoutingPolicyTests.swift
//  PickyTests
//
//  Coverage for the session-id normalization voice targets share.
//

import Testing
@testable import Picky

struct PickyVoiceTranscriptRoutingPolicyTests {
    @Test func normalizesVoiceFollowUpSessionIDs() {
        #expect(PickyVoiceTranscriptRoutingPolicy.normalizedSessionID("  pickle-session\n") == "pickle-session")
        #expect(PickyVoiceTranscriptRoutingPolicy.normalizedSessionID(" \t ") == nil)
        #expect(PickyVoiceTranscriptRoutingPolicy.normalizedSessionID(nil) == nil)
    }
}
