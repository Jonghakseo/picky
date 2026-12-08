//
//  PickyGitHubPullRequestStatus.swift
//  Picky
//
//  The GitHub pull request associated with the current branch, for the HUD's PR badge.
//
//  The Host runs `gh` and picks the pull request (`PickyGitHubPullRequestHostLoader`, step 3a-6 of docs/multi-platform-plan.md).
//  This file keeps the badge's model, its cache, and the prefetch slots. The selection rules live in the Host
//  (agentd/src/domain/repository/pull-request.ts) and are recorded in contracts/repository/pull-requests.json.
//

import Foundation

struct PickyGitHubPullRequestStatus: Equatable {
    enum State: String, Equatable {
        case draft
        case open
        case merged
        case closed
    }

    struct RepositoryIdentity: Equatable {
        let host: String
        let owner: String
        let name: String

        var cacheComponent: String {
            "\(host)/\(owner)/\(name)".lowercased()
        }

        init?(url: URL?) {
            guard let url,
                  let host = url.host?.lowercased(),
                  !host.isEmpty else { return nil }
            let components = url.pathComponents.filter { $0 != "/" }
            guard components.count >= 2 else { return nil }
            let owner = components[0]
            var name = components[1]
            if name.lowercased().hasSuffix(".git") { name.removeLast(4) }
            guard !owner.isEmpty, !name.isEmpty else { return nil }
            self.host = host
            self.owner = owner
            self.name = name
        }
    }

    let number: Int
    let title: String
    let url: URL
    let state: State

    nonisolated init(number: Int, title: String, url: URL, state: State) {
        self.number = number
        self.title = title
        self.url = url
        self.state = state
    }

    /// The pull request a Host summary describes, as the context line's link list and artifact filter know it.
    init(summary: PickyGithubPullRequestSummary) {
        let state: State
        switch summary.state {
        case .merged: state = .merged
        case .closed: state = .closed
        case .open: state = summary.isDraft ? .draft : .open
        }
        self.init(number: summary.number, title: summary.title, url: summary.url, state: state)
    }

    static let staleAfter: TimeInterval = 300

    struct CachedEntry: Equatable {
        let status: PickyGitHubPullRequestStatus?
        let fetchedAt: Date

        func isStale(now: Date = Date(), ttl: TimeInterval = PickyGitHubPullRequestStatus.staleAfter) -> Bool {
            now.timeIntervalSince(fetchedAt) > ttl
        }
    }

    private static let cacheLock = NSLock()
    private static var cache: [String: CachedEntry] = [:]
    private static var inFlightPrefetchKeys: Set<String> = []
    /// Dedup for the cwd-only prefetch entry point. The repo/branch slot map cannot
    /// guard that entry point because resolving both values already requires running
    /// the chip's repository lookup (`PickyGitRepositoryStatus.load`).
    /// Without this cwd-level dedup, every `upsert(card)` would burn a fresh
    /// git+gh pipeline even when an identical prefetch is already in flight.
    private static var inFlightCwdPrefetchKeys: Set<String> = []

    static func cached(cwd: String?, repositoryURL: URL?, branch: String?) -> CachedEntry? {
        guard let key = cacheKey(cwd: cwd, repositoryURL: repositoryURL, branch: branch) else { return nil }
        cacheLock.lock()
        defer { cacheLock.unlock() }
        return cache[key]
    }

    /// Asks the Host (`PickyGitRepositoryStatus.useHost`) for the branch's pull request and keeps the answer in the cache. Without a
    /// connection (tests, previews, the moments before it is wired) there is no badge and nothing is cached.
    static func load(
        cwd: String?,
        repositoryURL: URL?,
        branch: String?,
        artifactURLs: [URL],
        queries: (any PickyRepositoryQuerying)? = PickyGitRepositoryStatusHostSource.shared.queries
    ) async -> LoadResult {
        guard let queries else { return .unavailable }
        let key = cacheKey(cwd: cwd, repositoryURL: repositoryURL, branch: branch)
        let result = await PickyGitHubPullRequestHostLoader.load(
            cwd: cwd,
            repositoryURL: repositoryURL,
            branch: branch,
            artifactURLs: artifactURLs,
            queries: queries
        )
        if case .status(let status) = result { updateCache(status, for: key) }
        return result
    }

    static func prefetchIfNeeded(
        cwd: String?,
        repositoryURL: URL?,
        branch: String?,
        artifactURLs: [URL]
    ) {
        guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return }
        guard let queries = PickyGitRepositoryStatusHostSource.shared.queries else { return }
        guard let key = cacheKey(cwd: cwd, repositoryURL: repositoryURL, branch: branch) else { return }
        guard claimPrefetchSlot(for: key) else { return }

        Task {
            _ = await load(cwd: cwd, repositoryURL: repositoryURL, branch: branch, artifactURLs: artifactURLs, queries: queries)
            releasePrefetchSlot(for: key)
        }
    }

    /// Prefetch the PR by first resolving the current repository and branch from `cwd`.
    /// Used by the session list so that a never-visited session can paint the PR badge
    /// from cache on the very first HUD render after the session loads.
    static func prefetchIfNeeded(cwd: String?, artifactURLs: [URL]) {
        guard PickyRuntimeEnvironment.allowsUserEnvironmentEffects else { return }
        guard let queries = PickyGitRepositoryStatusHostSource.shared.queries else { return }
        let trimmedCwd = cwd?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        guard !trimmedCwd.isEmpty else { return }
        let cwdKey = URL(fileURLWithPath: trimmedCwd).standardizedFileURL.path
        guard claimCwdPrefetchSlot(for: cwdKey) else { return }

        // The repository and branch come from the chip's own loader (the Host answers it), then the Host answers the PR.
        Task {
            defer { releaseCwdPrefetchSlot(for: cwdKey) }
            let git: PickyGitRepositoryStatus
            if let cachedGit = PickyGitRepositoryStatus.cached(cwd: trimmedCwd) {
                git = cachedGit
            } else if let loadedGit = await PickyGitRepositoryStatus.load(cwd: trimmedCwd) {
                git = loadedGit
            } else {
                return
            }
            guard let key = cacheKey(cwd: trimmedCwd, repositoryURL: git.remoteWebURL, branch: git.branchName),
                  claimPrefetchSlot(for: key) else { return }
            _ = await load(
                cwd: trimmedCwd,
                repositoryURL: git.remoteWebURL,
                branch: git.branchName,
                artifactURLs: artifactURLs,
                queries: queries
            )
            releasePrefetchSlot(for: key)
        }
    }

    static func invalidateCache(cwd: String?, repositoryURL: URL?, branch: String?) {
        guard let key = cacheKey(cwd: cwd, repositoryURL: repositoryURL, branch: branch) else { return }
        cacheLock.lock()
        defer { cacheLock.unlock() }
        cache.removeValue(forKey: key)
    }

    private static func updateCache(_ status: PickyGitHubPullRequestStatus?, for key: String?) {
        guard let key else { return }
        cacheLock.lock()
        defer { cacheLock.unlock() }
        cache[key] = CachedEntry(status: status, fetchedAt: Date())
    }

    static func cacheKey(cwd: String?, repositoryURL: URL?, branch: String?) -> String? {
        let trimmedCwd = cwd?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let trimmedBranch = branch?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        guard !trimmedCwd.isEmpty,
              !trimmedBranch.isEmpty,
              let repository = RepositoryIdentity(url: repositoryURL) else { return nil }
        let normalizedCwd = URL(fileURLWithPath: trimmedCwd).standardizedFileURL.path
        return "\(normalizedCwd)#\(repository.cacheComponent)#\(trimmedBranch)"
    }

    private static func claimPrefetchSlot(for key: String) -> Bool {
        cacheLock.lock()
        defer { cacheLock.unlock() }
        if cache[key] != nil || inFlightPrefetchKeys.contains(key) {
            return false
        }
        inFlightPrefetchKeys.insert(key)
        return true
    }

    private static func releasePrefetchSlot(for key: String) {
        cacheLock.lock()
        defer { cacheLock.unlock() }
        inFlightPrefetchKeys.remove(key)
    }

    private static func claimCwdPrefetchSlot(for cwdKey: String) -> Bool {
        cacheLock.lock()
        defer { cacheLock.unlock() }
        if inFlightCwdPrefetchKeys.contains(cwdKey) {
            return false
        }
        inFlightCwdPrefetchKeys.insert(cwdKey)
        return true
    }

    private static func releaseCwdPrefetchSlot(for cwdKey: String) {
        cacheLock.lock()
        defer { cacheLock.unlock() }
        inFlightCwdPrefetchKeys.remove(cwdKey)
    }
}
