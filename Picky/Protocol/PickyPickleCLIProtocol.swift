//
//  PickyPickleCLIProtocol.swift
//  Picky
//
//  Codable app-daemon models for Pickle CLI commands and the Host's completion notice.
//

import Foundation

/// Identity a `picky` CLI invocation claims, issued per runtime session by the
/// owning daemon. The app never interprets it: it only forwards the context to
/// the owner connection, which revalidates it against its live bindings.
/// This is misidentification protection, not authentication.
struct PickyCliCallerContext: Codable, Equatable {
    /// The always-on main agent is not a Pickle and has no session record, so
    /// the daemon reports it under this fixed id.
    static let mainAgentSessionID = "picky"

    let bindingId: String
    let sessionId: String
    let piSessionId: String
    let generation: Int
}

/// The owning daemon's reply to a rename command: the session as it was
/// durably committed, correlated by the originating command id.
///
/// `revision` is read out of the same payload separately because
/// `PickyAgentSession` deliberately does not model the projection revision:
/// the app tracks that per session store, not per decoded summary.
nonisolated struct PickyPickleSessionUpdatedPayload: Decodable, Equatable {
    let commandId: String
    let session: PickyAgentSession
    let revision: Int?

    private enum CodingKeys: String, CodingKey { case commandId, session }
    private struct RevisionProbe: Decodable { let revision: Int? }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        commandId = try container.decode(String.self, forKey: .commandId)
        session = try container.decode(PickyAgentSession.self, forKey: .session)
        revision = try container.decode(RevisionProbe.self, forKey: .session).revision
    }
}

enum PickyPickleCLIAction: String, Codable, Equatable {
    case steer
    case followUp
    case abort
}

/// The Host's notice that a Pickle finished and its macOS channel is on (`pickleCompletionNotice`).
/// The Host decided the channel and de-duplicated the completion; the app decides whether to show the
/// banner, because only it knows whether the Pickle's card is open.
nonisolated struct PickyCompletionNotice: Decodable, Equatable {
    let completionId: String
    let sessionId: String
    let title: String
    let status: PickySessionStatus
    let summary: String?
}
