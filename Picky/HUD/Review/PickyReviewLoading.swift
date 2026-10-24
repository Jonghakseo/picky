//
//  PickyReviewLoading.swift
//  Picky
//
//  The reads behind the review window (repository, diffs, commits,
//  branches, files) and the live loader that runs them on a background
//  queue through `PickyReviewGitService`. The window itself reads through
//  `PickyReviewHostLoader`, which asks the Host.
//

import Foundation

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

/// Runs git in the app. Kept only for the field comparison with `PickyReviewHostLoader`; step 3a-3c deletes it.
nonisolated struct PickyReviewLiveLoader: PickyReviewLoading {
    /// Separate from the HUD probe and push/pull queues so a large review load
    /// never delays chip refreshes or a command the user just clicked.
    private static let queue: OperationQueue = {
        let queue = OperationQueue()
        queue.name = "com.jonghakseo.picky.review-git"
        queue.qualityOfService = .userInitiated
        queue.maxConcurrentOperationCount = 2
        return queue
    }()

    private func perform<Value: Sendable>(_ work: @escaping @Sendable () -> Value) async -> Value {
        await withCheckedContinuation { continuation in
            Self.queue.addOperation { continuation.resume(returning: work()) }
        }
    }

    func probe(cwd: String) async -> PickyReviewRepository? {
        await perform { PickyReviewGitService.probe(cwd: cwd) }
    }

    func loadDiff(repository: PickyReviewRepository, scope: PickyReviewScope) async throws -> PickyReviewDiff {
        let result: Result<PickyReviewDiff, PickyReviewLoadError> = await perform {
            do { return .success(try PickyReviewGitService.loadDiff(repository: repository, scope: scope)) } catch let error as PickyReviewLoadError {
                return .failure(error)
            } catch {
                return .failure(.gitFailed(error.localizedDescription))
            }
        }
        return try result.get()
    }

    func listCommits(repository: PickyReviewRepository) async throws -> [PickyReviewCommit] {
        try await listCommits(repository: repository, branch: nil)
    }

    func listCommits(repository: PickyReviewRepository, branch: String?) async throws -> [PickyReviewCommit] {
        let result: Result<[PickyReviewCommit], PickyReviewLoadError> = await perform {
            do { return .success(try PickyReviewGitService.listCommits(repository: repository, branch: branch)) } catch let error as PickyReviewLoadError {
                return .failure(error)
            } catch {
                return .failure(.gitFailed(error.localizedDescription))
            }
        }
        return try result.get()
    }

    func listCommitHashes(repository: PickyReviewRepository, branch: String?) async throws -> [String] {
        let result: Result<[String], PickyReviewLoadError> = await perform {
            do { return .success(try PickyReviewGitService.listCommitHashes(repository: repository, branch: branch)) } catch let error as PickyReviewLoadError {
                return .failure(error)
            } catch {
                return .failure(.gitFailed(error.localizedDescription))
            }
        }
        return try result.get()
    }

    func listBranches(repository: PickyReviewRepository) async -> [PickyReviewBranch] {
        await perform { PickyReviewGitService.listBranches(repository: repository) }
    }

    func workingTreeSummary(repository: PickyReviewRepository) async -> PickyReviewWorkingTreeSummary? {
        await perform { PickyReviewGitService.workingTreeSummary(repository: repository) }
    }

    func listFiles(repository: PickyReviewRepository, revision: PickyReviewRevision) async -> PickyReviewFileListing {
        await perform { PickyReviewGitService.listFiles(repository: repository, revision: revision) }
    }

    func readFile(repository: PickyReviewRepository, path: String, revision: PickyReviewRevision) async -> PickyReviewFileContent {
        await perform { PickyReviewGitService.readFile(repository: repository, path: path, revision: revision) }
    }
}
