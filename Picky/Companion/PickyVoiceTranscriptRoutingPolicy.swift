//
//  PickyVoiceTranscriptRoutingPolicy.swift
//  Picky
//
//  Session-id normalization shared by the voice target paths.
//

import Foundation

enum PickyVoiceTranscriptRoutingPolicy {
    static func normalizedSessionID(_ sessionID: String?) -> String? {
        let trimmed = sessionID?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return trimmed.isEmpty ? nil : trimmed
    }
}
