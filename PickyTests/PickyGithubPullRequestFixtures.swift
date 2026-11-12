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

    static func reviewer(_ login: String, _ verdict: PickyGithubReviewVerdict, stale: Bool = false, bot: Bool = false) -> PickyGithubReviewer {
        .init(login: login, verdict: verdict, reviewedBeforeHead: stale, isBot: bot)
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

    /// The Host's response styles as the app lists them: the two built-ins (unedited, or `act` edited) and a custom one, in the language
    /// the app shows. The default is `defaultID`.
    static func styles(language: PickyGithubStyleLanguage = .ko, defaultID: String = "ask", actEdited: Bool = false) -> [PickyGithubResponseStyle] {
        let ko = language == .ko
        let boundary = ko
            ? "PR을 병합하거나 닫지 말고, force push나 기준 브랜치 변경도 하지 마세요. 리뷰 대화를 해결 처리하지 마세요. 설계 결정이 필요하거나 이 PR 밖의 작업을 요구하면 코드를 바꾸지 말고 사용자에게 물어보세요."
            : "Never merge the pull request, close it, force-push, or change its base branch. Do not resolve review threads. If a review needs a design decision or asks for work outside this pull request, ask the user instead of changing code."
        let ask = ko
            ? "리뷰와 코멘트를 읽은 뒤, 코드를 고치기 전에 ask_user_question으로 어떻게 대응할지 사용자에게 물어보세요. "
            : "Read it, then ask the user how to respond with ask_user_question before you change any code. "
        let act = ko
            ? "이 PR의 리뷰와 CI 범위 안에서 처리하세요. 요청받은 내용을 고치고, 커밋하고, push하고, 고친 대화에는 답글을 남기고, 변경을 요청했거나 코멘트를 남긴 리뷰어에게만 리뷰를 다시 요청하세요. 이미 승인한 리뷰어에게는 다시 요청하지 마세요. "
            : "Handle it inside this pull request's review and CI scope: fix what is asked, commit, push, reply on the threads you fixed, and re-request review only from reviewers who requested changes or left comments. Never re-request review from a reviewer who already approved. "
        let actEditedText = ko
            ? "이 PR의 리뷰와 CI 범위 안에서 처리하세요. 고친 뒤 테스트를 돌리고 push하세요. 병합은 하지 마세요."
            : "Handle it inside this pull request's review and CI scope. Run the tests after you fix it, then push. Do not merge."
        let ci = ko
            ? "실패한 CI 작업의 로그를 gh로 읽고, 원인을 고쳐 커밋하고 push하세요. 리뷰와 코멘트에는 답하지 말고 그 때문에 코드를 바꾸지도 마세요. "
            : "Read the failing CI job's log with gh, fix the cause, commit, and push. Do not answer reviews or comments, and do not change code because of them. "
        return [
            PickyGithubResponseStyle(id: "ask", name: ko ? "물어보고 대응" : "Ask first", instruction: ask + boundary, builtIn: .ask, isDefault: defaultID == "ask"),
            PickyGithubResponseStyle(
                id: "act", name: ko ? "알아서 대응" : "Act on its own", instruction: actEdited ? actEditedText : act + boundary, builtIn: .act,
                isDefault: defaultID == "act", edited: actEdited ? true : nil
            ),
            PickyGithubResponseStyle(id: "style-ci", name: ko ? "CI만 고치기" : "Fix CI only", instruction: ci + boundary, builtIn: nil, isDefault: defaultID == "style-ci"),
        ]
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
