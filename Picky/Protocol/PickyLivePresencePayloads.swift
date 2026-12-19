import Foundation

// Payloads of live-only presence events (`PickyEvent.sessionReplyWritingUpdated`,
// `.sessionToolCallPreparingUpdated`, `.sessionAutoRetryUpdated`). They are never persisted.

nonisolated struct PickySessionReplyWritingUpdatedPayload: Decodable, Equatable {
    let sessionId: String
    let writing: Bool
}

nonisolated struct PickySessionToolCallPreparingUpdatedPayload: Decodable, Equatable {
    let sessionId: String
    let preparing: Bool
}

/// Why a Pickle's model request is being retried: the attempt and the
/// provider's status code and message for the failed attempt.
struct PickyAutoRetryStatus: Decodable, nonisolated Equatable, Hashable {
    let attempt: Int
    let maxAttempts: Int
    let errorCode: String?
    let errorMessage: String
    /// The request waits for this Mac to get back online and is sent again
    /// then; not a counted retry, so `attempt` and `maxAttempts` are 0.
    let waitingForNetwork: Bool?
    /// When Pi sends the request again, so the line can count down to it.
    /// Absent from daemons that predate it and for a network wait.
    let retryAt: Date?
}

nonisolated struct PickySessionAutoRetryUpdatedPayload: Decodable, Equatable {
    let sessionId: String
    let retry: PickyAutoRetryStatus?
}
