//
//  PickyGithubPullRequestFixtures.swift
//  PickyTests
//
//  Summaries of followed pull requests with the fields a test does not care about filled in, shared by the presentation, store,
//  and render tests. A test names only what its case turns on.
//

import Foundation
@testable import Picky

enum PickyGithubFixtures {
    static let now = Date(timeIntervalSince1970: 1_800_000_000)

    static func ci(_ state: PickyGithubCIState = .absent, total: Int = 0, passed: Int = 0, failing: Int = 0, running: Int = 0) -> PickyGithubPullRequestSummary.CI {
        .init(state: state, total: total, passed: passed, failing: failing, running: running)
    }

    static func reviewer(_ login: String, _ verdict: PickyGithubReviewVerdict, stale: Bool = false) -> PickyGithubReviewer {
        .init(login: login, verdict: verdict, reviewedBeforeHead: stale)
    }

    static func activity(
        _ kind: PickyGithubActivity.Kind = .review,
        actor: String? = "lee-lead",
        reviews: Int = 1,
        comments: Int = 0,
        ciFailures: Int = 0,
        failingJob: String? = nil,
        ciAttempts: Int? = nil,
        at: Date = PickyGithubFixtures.now.addingTimeInterval(-120),
        handling: PickyGithubActivity.Handling = .none,
        styleName: String? = nil
    ) -> PickyGithubActivity {
        .init(
            kind: kind, actor: actor, counts: .init(reviews: reviews, comments: comments, ciFailures: ciFailures),
            failingJob: failingJob, ciAttempts: ciAttempts, at: at, handling: handling, styleName: styleName
        )
    }

    static func summary(
        repo: String = "creatrip/api",
        number: Int = 812,
        title: String = "결제 캐시 플래그 정리",
        url: URL? = nil,
        state: PickyGithubPullRequestState = .open,
        isDraft: Bool = false,
        headRef: String = "feat/payment-cache-flag",
        baseRef: String = "main",
        headSha: String = "9fceb02d0ae598e95dc970b74767f19372d61af8",
        reviewDecision: PickyGithubReviewDecision = .undecided,
        reviewers: [PickyGithubReviewer] = [],
        requestedReviewers: [String] = [],
        unresolved: Int = 0,
        threadsTotal: Int = 0,
        ci: PickyGithubPullRequestSummary.CI = PickyGithubFixtures.ci(),
        mergeState: PickyGithubMergeStateStatus = .unknown,
        autoMergeBy: String? = nil,
        mergeMethods: [PickyGithubMergeMethod] = [.merge, .squash],
        defaultMergeMethod: PickyGithubMergeMethod = .squash,
        deleteBranchOnMerge: Bool = false,
        autoMergeAllowed: Bool = true,
        viewerCanWrite: Bool = true,
        autoManage: Bool = false,
        responseStyleId: String = "ask",
        responseStyleName: String = "Ask first",
        note: String? = nil,
        autoManagePaused: Bool = false,
        followUntil: Date? = nil,
        activity: PickyGithubActivity? = nil,
        checkedAt: Date = PickyGithubFixtures.now.addingTimeInterval(-60),
        unreadable: Bool = false
    ) -> PickyGithubPullRequestSummary {
        PickyGithubPullRequestSummary(
            repo: repo, number: number, title: title,
            url: url ?? URL(string: "https://github.com/\(repo)/pull/\(number)")!,
            state: state, isDraft: isDraft, headRef: headRef, baseRef: baseRef, headSha: headSha,
            reviewDecision: reviewDecision, reviewers: reviewers, requestedReviewers: requestedReviewers,
            threads: .init(unresolved: unresolved, total: threadsTotal), ci: ci, mergeStateStatus: mergeState,
            autoMerge: autoMergeBy.map { .init(enabledBy: $0) },
            repository: .init(mergeMethods: mergeMethods, defaultMergeMethod: defaultMergeMethod, deleteBranchOnMerge: deleteBranchOnMerge, autoMergeAllowed: autoMergeAllowed),
            viewerCanWrite: viewerCanWrite, origin: .auto, autoManage: autoManage, responseStyleId: responseStyleId, responseStyleName: responseStyleName, note: note,
            autoManagePaused: autoManagePaused, followUntil: followUntil, activity: activity, checkedAt: checkedAt,
            unreadable: unreadable ? true : nil
        )
    }

    static func update(
        revision: Int = 1,
        full: Bool = true,
        watching: Bool = true,
        _ sessions: [(id: String, summaries: [PickyGithubPullRequestSummary], unlinked: [PickyGithubUnlinkedPullRequest])]
    ) -> PickyGithubPullRequestsUpdate {
        PickyGithubPullRequestsUpdate(
            revision: revision, full: full, watching: watching,
            sessions: sessions.map { .init(sessionId: $0.id, pullRequests: $0.summaries, unlinked: $0.unlinked) }
        )
    }

    static func detail(
        sessionID: String,
        for summary: PickyGithubPullRequestSummary,
        threads: [PickyGithubThread] = [],
        moreThreads: Int = 0,
        ciJobs: [PickyGithubCIJob] = [],
        passedCount: Int = 0
    ) -> PickyGithubPullRequestDetail {
        PickyGithubPullRequestDetail(
            commandId: nil, sessionId: sessionID, repo: summary.repo, number: summary.number, threads: threads,
            unresolvedTotal: summary.threads.unresolved, threadsTotal: summary.threads.total, moreThreads: moreThreads,
            ciJobs: ciJobs, passedCount: passedCount, checkedAt: now
        )
    }

    static func thread(_ path: String, line: Int?, author: String, preview: String, replies: Int = 0, outdated: Bool = false) -> PickyGithubThread {
        PickyGithubThread(
            path: path, line: line, author: author, preview: preview, replyCount: replies,
            url: URL(string: "https://github.com/creatrip/api/pull/812#discussion_r1"), isOutdated: outdated
        )
    }
}
