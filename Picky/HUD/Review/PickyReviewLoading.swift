//
//  PickyReviewLoading.swift
//  Picky
//
//  The reads behind the review window (repository, diffs, commits,
//  branches, files). The Host answers them (`PickyReviewHostLoader`); the app
//  runs no git of its own (step 3a-3c of docs/multi-platform-plan.md).
//

import Foundation

nonisolated enum PickyReviewLoadError: Error, Equatable, Sendable {
    case notGitRepository
    case noBranchBase
    case gitFailed(String)
    /// The Host's answer would pass its size limit (`resultTooLarge`).
    case resultTooLarge
    /// The Host did not answer: the connection dropped, the time limit passed, or it refused the command.
    case hostUnavailable
}

/// Blocking reads behind the review window, injectable for tests.
protocol PickyReviewLoading: Sendable {
    /// Nil when the folder does not exist. Throws only when the read itself failed (the Host did not answer).
    func probe(cwd: String) async throws -> PickyReviewRepository?
    func loadDiff(repository: PickyReviewRepository, scope: PickyReviewScope) async throws -> PickyReviewDiff
    func listCommits(repository: PickyReviewRepository) async throws -> [PickyReviewCommit]
    /// Commits on a local branch other than the checked-out one; nil is `HEAD`.
    func listCommits(repository: PickyReviewRepository, branch: String?) async throws -> [PickyReviewCommit]
    /// Only the hashes of `listCommits`; the change check polls this, so it must stay cheap.
    func listCommitHashes(repository: PickyReviewRepository, branch: String?) async throws -> [String]
    func listBranches(repository: PickyReviewRepository) async -> [PickyReviewBranch]
    func workingTreeSummary(repository: PickyReviewRepository) async -> PickyReviewWorkingTreeSummary?
    func listFiles(repository: PickyReviewRepository, revision: PickyReviewRevision) async -> PickyReviewFileListing
    func readFile(repository: PickyReviewRepository, path: String, revision: PickyReviewRevision) async -> PickyReviewFileContent
    /// Whether a refresh would show something else than `shown`. Polled every 10 seconds while the window is key.
    nonisolated func hasChanges(since shown: PickyReviewShownContent, cwd: String) async -> Bool
    /// The window finished one load sequence (open, refresh, scope change); a loader that keeps timings writes them now.
    func loadSequenceFinished()
    /// The window closed and dropped what it showed; a loader that remembers answers for the change check forgets them now.
    func releaseRememberedAnswers()
}

extension PickyReviewLoading {
    func listCommits(repository: PickyReviewRepository, branch: String?) async throws -> [PickyReviewCommit] {
        branch == nil ? try await listCommits(repository: repository) : []
    }

    func listCommitHashes(repository: PickyReviewRepository, branch: String?) async throws -> [String] {
        try await listCommits(repository: repository, branch: branch).map(\.hash)
    }

    func listBranches(repository: PickyReviewRepository) async -> [PickyReviewBranch] { [] }

    func workingTreeSummary(repository: PickyReviewRepository) async -> PickyReviewWorkingTreeSummary? { nil }

    /// Reads everything again and compares values. A loader that can compare cheaper overrides it.
    nonisolated func hasChanges(since shown: PickyReviewShownContent, cwd: String) async -> Bool {
        await PickyReviewChangeCheck.differs(shown, cwd: cwd, loader: self)
    }

    func loadSequenceFinished() {}

    func releaseRememberedAnswers() {}
}


/// Answers for a window opened before the app has a connection to the Host (tests, previews): nothing can be read, and the
/// window says so instead of showing an empty folder.
nonisolated struct PickyReviewUnavailableLoader: PickyReviewLoading {
    func probe(cwd: String) async throws -> PickyReviewRepository? { throw PickyReviewLoadError.hostUnavailable }

    func loadDiff(repository: PickyReviewRepository, scope: PickyReviewScope) async throws -> PickyReviewDiff {
        throw PickyReviewLoadError.hostUnavailable
    }

    func listCommits(repository: PickyReviewRepository) async throws -> [PickyReviewCommit] { throw PickyReviewLoadError.hostUnavailable }

    func listFiles(repository: PickyReviewRepository, revision: PickyReviewRevision) async -> PickyReviewFileListing {
        PickyReviewFileListing(paths: [], isTruncated: false)
    }

    func readFile(repository: PickyReviewRepository, path: String, revision: PickyReviewRevision) async -> PickyReviewFileContent {
        .unreadable
    }
}
