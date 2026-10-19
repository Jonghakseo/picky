//
//  PickyHubPickleCardModel.swift
//  Picky
//
//  What the main conversation shows for a Pickle it handed work to: a live
//  card read from the session projection. Nothing here is invented. Until the
//  projection has the session the card says it cannot tell. The card does not
//  pick a "result": a session's links and files can be inputs as easily as
//  outputs, so the card opens the Pickle itself and lets the user look there.
//

import Foundation

struct PickyHubPickleCardModel: Equatable {
    enum Phase: Equatable {
        /// The session is not in the projection: still loading, or gone from this Mac.
        case unavailable
        case queued
        case running
        case waitingForInput
        case blocked
        case completed
        case failed
        case cancelled

        var isFinished: Bool {
            switch self {
            case .completed, .failed, .cancelled: true
            case .unavailable, .queued, .running, .waitingForInput, .blocked: false
            }
        }

        /// A completion notification can still matter only while the work can still end.
        var canStillComplete: Bool {
            switch self {
            case .queued, .running, .waitingForInput, .blocked: true
            case .unavailable, .completed, .failed, .cancelled: false
            }
        }
    }

    let sessionID: String
    let title: String
    let phase: Phase
    /// The Pickle's own last summary, shown for ended or stuck work only.
    let summary: String?
    let notifiesMacOSOnCompletion: Bool
    /// Whether the Pickle is still on this Mac, so "Open task" can reach it.
    let canOpenTask: Bool

    var allowsNotificationChange: Bool { phase.canStillComplete }

    static func make(
        sessionID: String,
        fallbackTitle: String,
        card: PickySessionCard?
    ) -> PickyHubPickleCardModel {
        guard let card else {
            return PickyHubPickleCardModel(
                sessionID: sessionID,
                title: fallbackTitle,
                phase: .unavailable,
                summary: nil,
                notifiesMacOSOnCompletion: false,
                canOpenTask: false
            )
        }
        let phase = Self.phase(for: card.status)
        let trimmedTitle = card.title.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedSummary = card.lastSummary.trimmingCharacters(in: .whitespacesAndNewlines)
        let showsSummary = phase == .completed || phase == .failed || phase == .blocked
        return PickyHubPickleCardModel(
            sessionID: sessionID,
            title: trimmedTitle.isEmpty ? fallbackTitle : trimmedTitle,
            phase: phase,
            summary: showsSummary && !trimmedSummary.isEmpty ? trimmedSummary : nil,
            notifiesMacOSOnCompletion: card.notifyMacOSOnCompletion == true,
            canOpenTask: true
        )
    }

    private static func phase(for status: PickySessionStatus) -> Phase {
        switch status {
        case .queued: .queued
        case .running: .running
        case .waiting_for_input: .waitingForInput
        case .blocked: .blocked
        case .completed: .completed
        case .failed: .failed
        case .cancelled: .cancelled
        }
    }
}
