//
//  PickyGitHubPullRequestStatusTests.swift
//  PickyTests
//

import Foundation
import Testing
@testable import Picky

struct PickyGitHubPullRequestStatusTests {
    @Test func cacheKeyIncludesRepositoryIdentity() {
        let first = PickyGitHubPullRequestStatus.cacheKey(
            cwd: "/tmp/worktree",
            repositoryURL: URL(string: "https://github.com/acme/product"),
            branch: "fix/shared-name"
        )
        let second = PickyGitHubPullRequestStatus.cacheKey(
            cwd: "/tmp/worktree",
            repositoryURL: URL(string: "https://github.com/other/product"),
            branch: "fix/shared-name"
        )

        #expect(first != nil)
        #expect(second != nil)
        #expect(first != second)
    }

    @Test func cachedEntryIsStaleAfterTtl() {
        let now = Date(timeIntervalSince1970: 1_700_000_000)
        let fresh = PickyGitHubPullRequestStatus.CachedEntry(status: nil, fetchedAt: now.addingTimeInterval(-60))
        let stale = PickyGitHubPullRequestStatus.CachedEntry(status: nil, fetchedAt: now.addingTimeInterval(-301))

        #expect(fresh.isStale(now: now) == false)
        #expect(stale.isStale(now: now) == true)
    }
}
