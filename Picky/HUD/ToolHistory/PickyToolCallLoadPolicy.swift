//
//  PickyToolCallLoadPolicy.swift
//  Picky
//
//  When the tool call panel reads a call's original from the Pi session file,
//  and what it says while it does. A call that just finished can be missing
//  from the file for a moment, so a pending read is tried again a few times
//  before the panel settles on the preview. A command typed in the composer
//  never has an original to read.
//

import Foundation

enum PickyToolCallLoadPolicy {
    /// Reads tried again for a finished call whose result was not in the file yet.
    static let pendingRetryLimit = 3

    enum Action: Equatable {
        case none
        /// Start the first read.
        case load
        /// Read again after a short pause.
        case retryAfterPause
    }

    enum Note: Equatable {
        case none
        case loading
        /// The panel shows the session's preview; `retryable` offers reading the original again.
        case storedPreview(retryable: Bool)
    }

    /// Commands run from the composer (`user-bash-…`) are not in the Pi session file;
    /// their preview is all there is.
    static func hasOriginal(toolCallID: String) -> Bool {
        !toolCallID.hasPrefix("user-bash-")
    }

    /// What to do when the panel shows a call, its detail model changes, or a read settles.
    static func action(
        state: PickyToolHistoryDetailModel.State, isRunning: Bool, hasOriginal: Bool, pendingRetries: Int
    ) -> Action {
        guard hasOriginal else { return .none }
        switch state {
        case .idle: return .load
        case .pending where !isRunning && pendingRetries < pendingRetryLimit: return .retryAfterPause
        default: return .none
        }
    }

    /// The line above the call's facts about where its text came from.
    static func note(
        state: PickyToolHistoryDetailModel.State, isRunning: Bool, hasOriginal: Bool, pendingRetries: Int
    ) -> Note {
        guard hasOriginal else { return .none }
        switch state {
        case .idle, .loading: return .loading
        case .pending where isRunning: return .none
        case .pending where pendingRetries < pendingRetryLimit: return .loading
        case .pending, .unavailable, .failed: return .storedPreview(retryable: true)
        // A changed conversation keeps its reads closed; the tool history window reopens it.
        case .unsupported, .sourceChanged: return .storedPreview(retryable: false)
        case .ready: return .none
        }
    }

    /// Whether the text on screen is final, so an empty one may be called "No output".
    static func isSettled(state: PickyToolHistoryDetailModel.State, hasOriginal: Bool) -> Bool {
        guard hasOriginal else { return true }
        switch state {
        case .ready, .unavailable, .unsupported, .failed, .sourceChanged: return true
        case .idle, .loading, .pending: return false
        }
    }
}
