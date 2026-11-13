//
//  PickyAsyncControlFailureCopy.swift
//  Picky
//
//  What the HUD says when archiving or stopping a Pickle's background work fails.
//  The daemon's reason is internal English ("Unknown async provider owner"), so the
//  sentence comes from the typed outcome, never from parsing that text. The original
//  stays in `details` for a bug report.
//

import Foundation

struct PickyAsyncControlFailureCopy: Equatable {
    enum Action: Equatable {
        /// `stoppedFirst` is the "stop then archive" choice; only then can "archive without stopping" help.
        case archive(stoppedFirst: Bool)
        case stop
    }

    let messageKey: String
    /// The original error text, for "Copy Error Details". nil when there is none.
    let details: String?

    var message: String { L10n.t(messageKey) }

    init(_ error: Error, action: Action) {
        messageKey = Self.messageKey(for: error, action: action)
        let raw = error.localizedDescription.trimmingCharacters(in: .whitespacesAndNewlines)
        details = raw.isEmpty ? nil : raw
    }

    static func messageKey(for error: Error, action: Action) -> String {
        guard let control = error as? PickyAsyncControlError else { return "hud.asyncTasks.failure.generic" }
        switch control {
        case .outcome(let outcome, _): return messageKey(for: outcome, action: action)
        case .unsupported, .missingRuntime: return messageKey(for: .unsupported, action: action)
        case .pending: return "hud.asyncTasks.failure.pending"
        case .archiveChoiceRequired, .requestConflict, .invalidResponse: return "hud.asyncTasks.failure.generic"
        }
    }

    /// Also the reason line of the background work shelf, whose failed request may be a stop or an archive.
    static func messageKey(for outcome: PickyAsyncOperationOutcome, action: Action) -> String {
        switch outcome {
        case .blocked_cleanup:
            switch action {
            case .archive(stoppedFirst: true): return "hud.asyncTasks.archiveError.cleanup"
            case .stop: return "hud.asyncTasks.failure.cleanup"
            // Archiving without a stop cleans nothing up; this outcome then means an unexpected failure.
            case .archive(stoppedFirst: false): return "hud.asyncTasks.failure.generic"
            }
        case .blocked_delivery: return "hud.asyncTasks.failure.delivery"
        case .stale: return "hud.asyncTasks.failure.stale"
        case .rejected: return "hud.asyncTasks.failure.rejected"
        case .unsupported:
            if case .archive = action { return "hud.asyncTasks.archiveError.coverage" }
            return "hud.asyncTasks.failure.unsupported"
        case .accepted, .settled: return "hud.asyncTasks.failure.generic"
        }
    }
}
