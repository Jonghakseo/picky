//
//  PickySessionNotificationPolicy.swift
//  Picky
//
//  Notification eligibility and dedupe-key policy for Pickle sessions.
//  Notification copy is localized through an injectable closure so tests and
//  callers can keep the decision rules independent from global locale state.
//

import Foundation

struct PickySessionNotificationPolicy {
    struct Input: Equatable {
        struct PendingRequest: Equatable {
            var id: String
            var title: String?
            var prompt: String?
        }

        var sessionID: String
        var title: String
        var status: PickySessionStatus
        /// Ready to show (`PickySessionCard.displayedSummary`).
        var lastSummary: String = ""
        /// The failure is an expired sign-in, which every Pickle on that account meets at once.
        var expiredSignIn: PickySignInTarget? = nil
        var pendingRequest: PendingRequest?
        var pinned: Bool = false
    }

    struct Notification: Equatable {
        var key: String
        var title: String
        var body: String
        /// Set when other Pickles fail for the same reason at once: one alert speaks for all of them.
        var sharedCause: PickySignInTarget? = nil
    }

    static func notification(
        for input: Input,
        preferences: PickyNotificationPreferences,
        localizer: (String) -> String = { L10n.t($0) }
    ) -> Notification? {
        switch input.status {
        case .completed:
            // Successful completion effects are emitted from the durable child
            // completion envelope and routed once by the app coordinator. A
            // projection update can arrive cold, duplicate, or out of order,
            // so it must never independently create a completion banner.
            return nil
        case .failed:
            guard preferences.notifyOnFailed else { return nil }
            return Notification(
                key: "\(input.sessionID):failed",
                title: localizer("notif.session.failed.title"),
                body: Self.hasSpecificFailureSummary(input.lastSummary) ? input.lastSummary : localizer("notif.session.failed.fallbackBody"),
                sharedCause: input.expiredSignIn
            )
        case .waiting_for_input:
            guard preferences.notifyOnWaitingForInput else { return nil }
            guard let pendingRequest = input.pendingRequest else { return nil }
            return Notification(
                key: "\(input.sessionID):waiting:\(pendingRequest.id)",
                title: localizer("notif.session.waiting.title"),
                body: pendingRequest.prompt ?? pendingRequest.title ?? input.title
            )
        case .queued, .running, .blocked, .cancelled:
            return nil
        }
    }

    /// agentd's English placeholder for a failure the runtime gave no reason for
    /// (`pi-event-normalizer.ts`). It tells the user nothing, so the localized
    /// fallback body replaces it. The daemon keeps the value for logs and the HUD.
    private static let genericFailureSummary = "Agent error"

    private static func hasSpecificFailureSummary(_ summary: String) -> Bool {
        let trimmed = summary.trimmingCharacters(in: .whitespacesAndNewlines)
        return !trimmed.isEmpty && trimmed != genericFailureSummary
    }

    static func terminalDedupKeysToReset(sessionID: String, status: PickySessionStatus) -> Set<String> {
        switch status {
        case .completed, .failed, .cancelled:
            return []
        case .queued, .running, .waiting_for_input, .blocked:
            return ["\(sessionID):failed"]
        }
    }
}
