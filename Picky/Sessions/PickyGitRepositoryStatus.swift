//
//  PickyGitRepositoryStatus.swift
//  Picky
//
//  Lightweight git metadata used by the Pickle HUD cards. The Host answers it (`PickyGitRepositoryStatusHostLoader`); the app
//  runs no git of its own (step 3a-3c of docs/multi-platform-plan.md).
//

import Foundation

struct PickyGitRepositoryStatus: Equatable {
    /// The chip's loader asks the Host once the app has wired its connection (`useHost`). Without one (tests, previews, the
    /// moments before the connection is wired) it knows nothing, so there is no chip and nothing is cached.
    private static let refreshCache = PickyGitRepositoryStatusRefreshCache(resultLoader: { cwd in
        guard let queries = PickyGitRepositoryStatusHostSource.shared.queries else { return .unavailable }
        return await PickyGitRepositoryStatusHostLoader.load(cwd: cwd, queries: queries)
    })

    /// Sends the chip's reads and the push and pull buttons to the Host (step 3a-4). Nil leaves them with nobody to ask.
    static func useHost(_ connection: (any PickyRepositoryQuerying & PickyRepositoryRemoteRunning)?) {
        PickyGitRepositoryStatusHostSource.shared.queries = connection
        PickyGitRepositoryStatusHostSource.shared.remote = connection
    }

    /// Line counts for one diff range. `insertions`/`deletions` on the status
    /// itself stay the uncommitted pair every existing caller already reads.
    struct DiffStat: Equatable {
        let insertions: Int
        let deletions: Int

        var isEmpty: Bool { insertions == 0 && deletions == 0 }
    }

    let repositoryName: String
    let branchName: String
    let hasUncommittedChanges: Bool
    let insertions: Int
    let deletions: Int
    /// Everything this branch changed since it forked off the default branch,
    /// working tree included. `nil` when no origin remote or base ref resolves,
    /// which is the only honest answer for a detached or remote-less checkout.
    let branchDiff: DiffStat?
    let aheadCount: Int
    let behindCount: Int
    let remoteWebURL: URL?
    let branchWebURL: URL?

    var repositoryDisplayName: String {
        repositoryName
    }

    var branchDisplayName: String {
        hasUncommittedChanges ? "\(branchName)*" : branchName
    }

    var hasVisibleMetrics: Bool {
        insertions > 0 || deletions > 0 || aheadCount > 0 || behindCount > 0
    }

    static func cached(cwd: String?) -> PickyGitRepositoryStatus? {
        refreshCache.cached(cwd: cwd)
    }

    static func load(cwd: String?, maximumAge: TimeInterval = 0) async -> PickyGitRepositoryStatus? {
        await refreshCache.load(cwd: cwd, maximumAge: maximumAge)
    }

    struct GitCommandOutcome: Equatable {
        let exitCode: Int32
        let combinedOutput: String
        var isSuccess: Bool { exitCode == 0 }
    }

    /// A push or pull the user asked for. The Host runs it. Without a connection to the Host (tests, previews) git does not run,
    /// which reads as a failure.
    static func runRemote(_ action: PickyRepositoryRemoteAction, cwd: String) async -> PickyGitRemoteRunResult {
        guard let remote = PickyGitRepositoryStatusHostSource.shared.remote else {
            return .finished(GitCommandOutcome(exitCode: -1, combinedOutput: ""))
        }
        return await PickyGitRepositoryStatusHostLoader.runRemote(action: action, cwd: cwd, remote: remote)
    }

    /// Warm the cache for `cwd` so the HUD can render git context on the very first card paint.
    /// No-ops when the cache already has a value or an identical generation is in flight.
    static func prefetchIfNeeded(cwd: String?) {
        guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return }
        refreshCache.prefetchIfNeeded(cwd: cwd)
    }

    static func invalidateCache(cwd: String?) {
        refreshCache.invalidate(cwd: cwd)
    }
}
