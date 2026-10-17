//
//  PickyHubPickleCardModel.swift
//  Picky
//
//  What the main conversation shows for a Pickle it handed work to: a live
//  card read from the session projection. Nothing here is invented. Until the
//  projection has the session the card says it cannot tell, and a result is
//  offered only when the session reports one.
//

import Foundation
import UniformTypeIdentifiers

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

    /// The one thing "Open result" opens. Chosen from what the session reports.
    enum ResultTarget: Equatable {
        case file(title: String, url: URL)
        case link(title: String, url: URL)
        /// The Pickle's latest reply, in the report viewer.
        case report
    }

    let sessionID: String
    let title: String
    let phase: Phase
    /// The Pickle's own last summary, shown for ended or stuck work only.
    let summary: String?
    /// Present only for completed work.
    let result: ResultTarget?
    let notifiesMacOSOnCompletion: Bool
    /// Whether the Pickle is still on this Mac, so "Open task" can reach it.
    let canOpenTask: Bool

    var allowsNotificationChange: Bool { phase.canStillComplete }

    static func make(
        sessionID: String,
        fallbackTitle: String,
        card: PickySessionCard?,
        fileManager: FileManager = .default
    ) -> PickyHubPickleCardModel {
        guard let card else {
            return PickyHubPickleCardModel(
                sessionID: sessionID,
                title: fallbackTitle,
                phase: .unavailable,
                summary: nil,
                result: nil,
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
            result: phase == .completed ? resultTarget(for: card, fileManager: fileManager) : nil,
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

    /// A file that is still on disk wins, then a web link, then the reply itself.
    /// A path that is gone offers nothing rather than a dead button.
    private static func resultTarget(for card: PickySessionCard, fileManager: FileManager) -> ResultTarget? {
        for artifact in PickySessionArtifactsPresentation.fileArtifacts(from: card.artifacts) {
            if case let .revealPath(url) = PickyArtifactTrayPresentation.primaryAction(for: artifact, fileManager: fileManager) {
                return .file(title: PickyArtifactTrayPresentation.title(for: artifact), url: url)
            }
        }
        for artifact in card.linkBadgeArtifacts {
            if let url = artifact.url, PickyHubPickleResultPolicy.isWebURL(url) {
                return .link(title: PickyArtifactTrayPresentation.title(for: artifact), url: url)
            }
        }
        return card.hasLatestAgentResponseReport ? .report : nil
    }
}

/// How "Open result" may touch the system. A Pickle can write any file, so an
/// artifact is opened in its default app only when that is a document. Programs,
/// scripts and bundles are shown in Finder instead of being launched.
enum PickyHubPickleResultPolicy {
    static func isWebURL(_ url: URL) -> Bool {
        guard let scheme = url.scheme?.lowercased() else { return false }
        return scheme == "http" || scheme == "https"
    }

    static func opensInDefaultApp(_ url: URL) -> Bool {
        let keys: Set<URLResourceKey> = [.isDirectoryKey, .isPackageKey, .isExecutableKey, .contentTypeKey]
        guard let values = try? url.resourceValues(forKeys: keys) else { return false }
        if values.isDirectory == true || values.isPackage == true || values.isExecutable == true { return false }
        guard let type = values.contentType else { return true }
        let launchable: [UTType] = [.executable, .script, .application, .applicationBundle, .package]
        return !launchable.contains { type.conforms(to: $0) }
    }
}
