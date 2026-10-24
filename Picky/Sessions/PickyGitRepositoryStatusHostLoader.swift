//
//  PickyGitRepositoryStatusHostLoader.swift
//  Picky
//
//  The HUD chip's git summary, answered by the Host instead of by git processes of the app
//  (docs/multi-platform-plan.md, section 7, step 3a-4). The Host's `summary` query answers the same
//  document the app's own `loadSynchronously` computes (contracts/repository/scenarios), so the chip
//  reads it into `PickyGitRepositoryStatus` unchanged.
//
//  A folder the Host says is no repository, or is gone, is a chip-less folder, as before. A Host that
//  does not answer, or answers something unreadable, says nothing about the folder: the cache keeps its
//  last value (`LoadResult.unavailable`) so a dropped connection never blanks a chip, and the next
//  refresh asks again.
//

import Foundation

/// Where the chip's questions go. Set once at startup, read by the cache's loader on any thread.
nonisolated final class PickyGitRepositoryStatusHostSource: @unchecked Sendable {
    static let shared = PickyGitRepositoryStatusHostSource()

    private let lock = NSLock()
    private var current: (any PickyRepositoryQuerying)?

    var queries: (any PickyRepositoryQuerying)? {
        get { lock.lock(); defer { lock.unlock() }; return current }
        set { lock.lock(); defer { lock.unlock() }; current = newValue }
    }
}

nonisolated enum PickyGitRepositoryStatusHostLoader {
    /// A backstop for a Host that stops answering. The Host ends each of the summary's git commands at its own 30 second limit.
    static let timeLimit: Duration = .seconds(60)

    static func load(cwd: String?, queries: any PickyRepositoryQuerying) async -> PickyGitRepositoryStatusRefreshCache.LoadResult {
        let folder = cwd?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        // The Host reads a relative folder against its own, which is never what a Pickle's folder means.
        guard folder.hasPrefix("/") else { return .status(nil) }
        let raw: PickyRepositoryRawAnswer
        do {
            raw = try await queries.answer(cwd: folder, query: .summary, fingerprintOnly: false, timeout: timeLimit)
        } catch {
            return .unavailable
        }
        guard let answer = try? JSONDecoder().decode(PickyRepositoryAnswer<PickyRepositorySummaryDocument>.self, from: PickyReviewHostDocuments.data(of: raw)) else {
            return .unavailable
        }
        switch answer {
        case .document(let document):
            return .status(PickyGitRepositoryStatus(document: document))
        case .failure(let code):
            return code == "notGitRepository" || code == "folderMissing" ? .status(nil) : .unavailable
        }
    }
}

extension PickyGitRepositoryStatus {
    nonisolated init(document: PickyRepositorySummaryDocument) {
        self.init(
            repositoryName: document.repositoryName,
            branchName: document.branchName,
            hasUncommittedChanges: document.hasUncommittedChanges,
            insertions: document.insertions,
            deletions: document.deletions,
            branchDiff: document.branchDiff.map { DiffStat(insertions: $0.insertions, deletions: $0.deletions) },
            aheadCount: document.aheadCount,
            behindCount: document.behindCount,
            remoteWebURL: document.remoteWebURL.flatMap { URL(string: $0) },
            branchWebURL: document.branchWebURL.flatMap { URL(string: $0) }
        )
    }
}
