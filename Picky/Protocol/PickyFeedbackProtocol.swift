//
//  PickyFeedbackProtocol.swift
//  Picky
//
//  `picky feedback`: the daemon asks the app that registered `feedback` to
//  store a report in its feedback outbox (`feedbackSubmissionRequested`), and
//  the app answers with `completeFeedbackSubmission` carrying the outbox job id
//  or an error. Schema: agentd/src/features/feedback/schema.ts.
//

import Foundation

enum PickyFeedbackDiagnosticsRequest: String, Decodable, Equatable {
    case off
    case logsOnly
    case full

    var bundleScope: PickyDiagnosticsBundleScope? {
        switch self {
        case .off: nil
        case .logsOnly: .logsOnly
        case .full: .full
        }
    }
}

nonisolated struct PickyFeedbackSubmissionRequest: Decodable, Equatable {
    let requestId: String
    let category: PickyFeedbackCategory
    let message: String
    let diagnostics: PickyFeedbackDiagnosticsRequest
    /// Absolute paths, resolved by the CLI against its own working directory.
    let attachmentPaths: [String]
    let caller: String?
}
