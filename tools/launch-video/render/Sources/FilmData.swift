// What the Host would send at each moment of film D: the pull request summary, its new activity, the popover's detail, the response
// styles, and the Pickle's session. The data follows the Host's rules (agentd/src/host/github/pr-activity-policy.ts): auto-management
// hands new activity over two minutes after the first event, hands over CI passes and approvals too, and marks a hand-off as
// "acting" until the Pickle has been quiet for a minute. Times are minutes after 4:00 PM.
import AppKit
import SwiftUI
@testable import Picky

/// The moment a state shows: relative times read against the real clock of the render, so every date is placed that far before it.
struct FilmMoment {
    static let renderNow = Date()
    let minutes: Double
    func date(_ at: Double) -> Date { Self.renderNow.addingTimeInterval((at - minutes) * 60) }
}

@MainActor
enum FilmData {
    static let sessionID = "checkout"

    // MARK: Response styles (the Host's built-ins, `BUILT_IN_DEFAULTS` in response-styles.ts)

    static var styles: [PickyGithubResponseStyle] {
        let boundary = tr("PR을 병합하거나 닫지 말고, force push나 기준 브랜치 변경도 하지 마세요. 리뷰 대화를 해결 처리하지 마세요. 설계 결정이 필요하거나 이 PR 밖의 작업을 요구하면 코드를 바꾸지 말고 사용자에게 물어보세요.",
                          "Never merge the pull request, close it, force-push, or change its base branch. Do not resolve review threads. If a review needs a design decision or asks for work outside this pull request, ask the user instead of changing code.")
        let boundaryButMerge = tr("PR을 닫거나 force push나 기준 브랜치 변경을 하지 마세요. 리뷰 대화를 해결 처리하지 마세요. 설계 결정이 필요하거나 이 PR 밖의 작업을 요구하면 코드를 바꾸지 말고 사용자에게 물어보세요.",
                                  "Never close the pull request, force-push, or change its base branch. Do not resolve review threads. If a review needs a design decision or asks for work outside this pull request, ask the user instead of changing code.")
        let mergeRule = tr("승인이 있고, CI가 모두 통과했고, 변경을 요청한 리뷰가 남아 있지 않고, gh로 확인한 병합 상태(mergeStateStatus)가 CLEAN일 때만 저장소의 기본 병합 방식으로 PR을 병합하세요. 그 밖에는 병합하지 마세요.",
                           "Merge the pull request with the repository's default merge method only when it has an approval, every CI check passed, no review still requests changes, and gh reports its merge state (mergeStateStatus) as CLEAN. Otherwise do not merge.")
        let ask = tr("리뷰와 코멘트를 읽은 뒤, 코드를 고치기 전에 ask_user_question으로 어떻게 대응할지 사용자에게 물어보세요. ",
                     "Read it, then ask the user how to respond with ask_user_question before you change any code. ")
        let act = tr("이 PR의 리뷰, CI, 병합 충돌 범위 안에서 처리하세요. 요청받은 내용을 고치고, 커밋하고, push하고, 고친 대화에는 답글을 남기고, 변경을 요청했거나 코멘트를 남긴 리뷰어에게만 리뷰를 다시 요청하세요. 이미 승인한 리뷰어에게는 다시 요청하지 마세요. 기준 브랜치와 충돌하면 기준 브랜치를 이 브랜치에 merge해서 충돌을 풀고 push하세요. ",
                     "Handle it inside this pull request's review, CI, and merge-conflict scope: fix what is asked, commit, push, reply on the threads you fixed, and re-request review only from reviewers who requested changes or left comments. Never re-request review from a reviewer who already approved. If it conflicts with the base branch, merge the base branch into this branch, resolve the conflicts, and push. ")
        return [
            PickyGithubResponseStyle(id: "ask", name: askName, instruction: ask + boundary, builtIn: .ask, isDefault: true),
            PickyGithubResponseStyle(id: "act", name: actName, instruction: act + boundary, builtIn: .act, isDefault: false),
            PickyGithubResponseStyle(id: "actAndMerge", name: tr("알아서 대응하고 병합", "Act and merge"),
                                     instruction: act + mergeRule + " " + boundaryButMerge, builtIn: .actAndMerge, isDefault: false),
        ]
    }
    static var askName: String { tr("물어보고 대응", "Ask first") }
    static var actName: String { tr("알아서 대응", "Act on its own") }

    // MARK: Pull request

    /// What GitHub says about the pull request at one point of the story.
    enum PR {
        /// Just opened: a review is requested of moki-park, CI runs (lint and typecheck already passed).
        case opened
        /// `e2e (checkout)` failed; the other five passed.
        case ciFailed
        /// The Pickle pushed a fix: CI runs again on the new head.
        case rerun
        /// Every job passed on the new head.
        case ciPassed
        /// moki-park asked for changes with one line comment.
        case changesRequested
        /// The Pickle pushed, replied on the thread, and asked moki-park again. The thread stays unresolved (the styles tell the
        /// Pickle never to resolve threads) and GitHub keeps the changes-requested decision until moki-park reviews again.
        case reReview
        /// moki-park resolved the thread and approved; CI passed on the last head.
        case approved
    }

    static func summary(_ pr: PR, at moment: FilmMoment, autoManage: Bool, styleID: String, activity: PickyGithubActivity?) -> PickyGithubPullRequestSummary {
        let F = PickyGithubFixtures.self
        let reviewer = FilmCopy.reviewer
        var decision = PickyGithubReviewDecision.reviewRequired
        var reviewers: [PickyGithubReviewer] = []
        var requested: [String] = []
        var unresolved = 0, threadsTotal = 0
        var ci = F.ci(.running, total: 6, passed: 2, running: 4)
        var merge = PickyGithubMergeStateStatus.blocked
        var head = "3f9c2a71d0b84e6a95c1e2d7f04b8a6c1d93e5f2"
        switch pr {
        case .opened:
            requested = [reviewer]
        case .ciFailed:
            requested = [reviewer]
            ci = F.ci(.failing, total: 6, passed: 5, failing: 1)
        case .rerun:
            requested = [reviewer]
            ci = F.ci(.running, total: 6, passed: 1, running: 5)
            head = "8b21e4c9f7a03d5b6e18c2a94f0d7b3e5a6c1f08"
        case .ciPassed:
            requested = [reviewer]
            ci = F.ci(.passing, total: 6, passed: 6)
            head = "8b21e4c9f7a03d5b6e18c2a94f0d7b3e5a6c1f08"
        case .changesRequested:
            decision = .changesRequested
            reviewers = [F.reviewer(reviewer, .changesRequested)]
            unresolved = 1; threadsTotal = 1
            ci = F.ci(.passing, total: 6, passed: 6)
            head = "8b21e4c9f7a03d5b6e18c2a94f0d7b3e5a6c1f08"
        case .reReview:
            decision = .changesRequested
            reviewers = [F.reviewer(reviewer, .changesRequested, stale: true)]
            requested = [reviewer]
            unresolved = 1; threadsTotal = 1
            head = "c07d5e3a9b14f86e2d0a7c51b9e3f4d68a2b0e19"
        case .approved:
            decision = .approved
            reviewers = [F.reviewer(reviewer, .approved)]
            threadsTotal = 1
            ci = F.ci(.passing, total: 6, passed: 6)
            merge = .clean
            head = "c07d5e3a9b14f86e2d0a7c51b9e3f4d68a2b0e19"
        }
        let style = styles.first { $0.id == styleID } ?? styles[0]
        return F.summary(
            repo: FilmCopy.repo, number: FilmCopy.number, title: FilmCopy.prTitle, headRef: FilmCopy.headRef, baseRef: FilmCopy.baseRef,
            headSha: head, reviewDecision: decision, reviewers: reviewers, requestedReviewers: requested,
            unresolved: unresolved, threadsTotal: threadsTotal, ci: ci, mergeState: merge,
            mergeMethods: [.squash, .merge], defaultMergeMethod: .squash, deleteBranchOnMerge: true,
            // The repository does not allow auto-merge, so the merge line offers no "자동 병합 켜기" beside the auto-management row.
            autoMergeAllowed: false,
            autoManage: autoManage, responseStyleId: style.id, responseStyleName: style.name,
            activity: activity, checkedAt: moment.date(moment.minutes - 0.4)
        )
    }

    /// What the popover's own read answers: the unresolved threads and the jobs that fail or still run.
    static func detail(_ pr: PR, summary: PickyGithubPullRequestSummary) -> PickyGithubPullRequestDetail {
        let jobs = FilmCopy.jobs
        var threads: [PickyGithubThread] = []
        var ciJobs: [PickyGithubCIJob] = []
        switch pr {
        case .opened, .reReview:
            ciJobs = jobs.dropFirst(2).map { PickyGithubCIJob(name: $0, state: .running, url: nil) }
        case .rerun:
            ciJobs = jobs.dropFirst(1).map { PickyGithubCIJob(name: $0, state: .running, url: nil) }
        case .ciFailed:
            ciJobs = [PickyGithubCIJob(name: FilmCopy.failingJob, state: .failing, url: nil)]
        case .ciPassed, .changesRequested, .approved:
            break
        }
        if summary.threads.unresolved > 0 {
            threads = [PickyGithubThread(
                path: FilmCopy.threadPath, line: FilmCopy.threadLine, author: FilmCopy.reviewer, preview: FilmCopy.reviewComment,
                replyCount: pr == .reReview ? 1 : 0,
                url: URL(string: "https://github.com/\(FilmCopy.repo)/pull/\(FilmCopy.number)#discussion_r1"), isOutdated: false)]
        }
        return PickyGithubPullRequestDetail(
            commandId: nil, sessionId: sessionID, repo: summary.repo, number: summary.number, threads: threads,
            unresolvedTotal: summary.threads.unresolved, threadsTotal: summary.threads.total, moreThreads: 0,
            ciJobs: ciJobs, passedCount: summary.ci.passed, checkedAt: summary.checkedAt)
    }

    /// The new activity the Host attaches to the summary.
    static func activity(_ kind: PickyGithubActivity.Kind, actor: String?, counts: PickyGithubActivity.Counts, approvers: [String]? = nil,
                         failingJob: String? = nil, at: Date, handling: PickyGithubActivity.Handling) -> PickyGithubActivity {
        PickyGithubActivity(kind: kind, actor: actor, counts: counts, approvers: approvers, failingJob: failingJob, ciAttempts: nil,
                            at: at, handling: handling)
    }

    /// The store the context line's chip and the dock row read. `seen`: the user opened the popover while this activity was there.
    static func store(_ summary: PickyGithubPullRequestSummary, seen: Bool) -> PickyGithubPullRequestStore {
        let store = PickyGithubPullRequestStore(environment: .inert)
        store.apply(PickyGithubFixtures.update([(id: sessionID, summaries: [summary], unlinked: [])]))
        if seen {
            store.popoverOpened(sessionID: sessionID, summary: summary)
            store.popoverClosed(sessionID: sessionID)
        }
        return store
    }

    // MARK: Conversation

    static func message(_ id: String, _ kind: PickySessionMessageKind, _ at: Double, _ moment: FilmMoment, _ text: String?,
                        activity: PickyActivitySummary? = nil) -> PickySessionMessage {
        PickySessionMessage(id: id, kind: kind, createdAt: moment.date(at), originatedBy: nil, text: text,
                            question: nil, cancelledAt: nil, activitySnapshot: activity, errorContext: nil, errorMessage: nil)
    }

    /// The user message a Host hand-off delivers: its text is the model's instruction, the conversation draws `githubActivity`.
    static func handOff(_ id: String, _ at: Double, _ moment: FilmMoment, text: String, reference: PickyGithubActivityReference) -> PickySessionMessage {
        var message = message(id, .userText, at, moment, text)
        message.githubActivity = reference
        return message
    }

    static var prURL: String { "https://github.com/\(FilmCopy.repo)/pull/\(FilmCopy.number)" }

    /// The Pickle's conversation up to `step`, with the times it happened.
    enum Talk: Int, Comparable {
        case prOpened, ciHanded, ciWorking, ciFixed, reviewHanded, reviewWorking, reviewDone
        static func < (a: Talk, b: Talk) -> Bool { a.rawValue < b.rawValue }
    }

    static func messages(_ talk: Talk, _ m: FilmMoment) -> [PickySessionMessage] {
        var list: [PickySessionMessage] = [
            message("u1", .userText, -12, m, FilmCopy.askFix),
            message("act1", .agentActivity, -3.6, m, nil, activity: PickyActivitySummary(edit: 2, bash: 3, read: 6)),
            message("a1", .agentText, -3.5, m, FilmCopy.fixReply),
            message("u2", .userText, 2.5, m, FilmCopy.askPR),
            message("act2", .agentActivity, 4.4, m, nil, activity: PickyActivitySummary(bash: 4)),
            message("a2", .agentText, 4.5, m, FilmCopy.prReply),
        ]
        if talk >= .ciHanded {
            list.append(handOff("h1", 11, m, text: FilmCopy.handOffInstructionCI, reference: PickyGithubActivityReference(
                repo: FilmCopy.repo, number: FilmCopy.number, url: prURL, trigger: .autoManage,
                ciFailed: .init(job: FilmCopy.failingJob))))
        }
        if talk >= .ciFixed {
            list.append(message("act3", .agentActivity, 14.1, m, nil, activity: PickyActivitySummary(edit: 1, bash: 5, read: 4)))
            list.append(message("a3", .agentText, 14.2, m, FilmCopy.ciReply))
        }
        if talk >= .reviewHanded {
            list.append(handOff("h2", 21, m, text: FilmCopy.handOffInstructionReview, reference: PickyGithubActivityReference(
                repo: FilmCopy.repo, number: FilmCopy.number, url: prURL, trigger: .autoManage, reviews: 1, ciPassed: true)))
        }
        if talk >= .reviewDone {
            list.append(message("act4", .agentActivity, 25.9, m, nil, activity: PickyActivitySummary(edit: 2, bash: 6, read: 5)))
            list.append(message("a4", .agentText, 26, m, FilmCopy.reviewReply))
        }
        return list
    }

    /// The Pickle as the card and the dock read it. `tool` is the running tool's command and title, for a Pickle at work.
    static func session(_ talk: Talk, _ m: FilmMoment, running: Bool, tool: (command: String, title: String)?, summary: String) -> PickySessionStore {
        let tools: [PickyToolActivity] = tool.map { tool in
            let args = "{\"command\":\"\(tool.command)\",\"title\":\"\(tool.title)\"}"
            return [PickyToolActivity(toolCallId: "call-bash", name: "bash", status: "running", argsPreview: args, startedAt: m.date(m.minutes - 0.35))]
        } ?? []
        var session = PickyAgentSession(
            id: sessionID, title: FilmCopy.pickleTitle, status: running ? .running : .completed, cwd: FilmCopy.cwd,
            createdAt: m.date(-12.5), updatedAt: m.date(m.minutes - 0.1), lastSummary: summary,
            logs: [], tools: running ? tools : [], artifacts: [],
            changedFiles: [],
            messages: messages(talk, m),
            activitySummary: PickyActivitySummary(edit: 3, bash: 8, read: 10),
            contextUsage: PickyContextUsage(tokens: 38_400, contextWindow: 200_000, percent: 19.2),
            currentAssistantRun: PickyAssistantRunMetadata(model: "claude-opus-5-5", thinkingLevel: .medium))
        session.messageJournalAvailable = true
        var card = PickySessionCard.fromAgentSession(session)
        card.agentCycle = .init(cycleId: "film", runtimeInstanceId: "film", phase: running ? .responding : .idle, outcome: nil, controlGeneration: 1)
        card.asyncWorkSummary = .init(tracking: .ready, activeRootCount: 0, pendingCompletionCount: 0,
                                      uncertainExecutionCount: 0, attentionCount: 0, workRevision: 1, canReleaseRuntime: true)
        card.asyncTasks = []
        card.completionTickets = []
        let store = PickySessionStore(sessionID: card.id)
        store.replace(card: card)
        return store
    }

    static func dockSession(_ m: FilmMoment, running: Bool, summary: String) -> PickyHUDDockSession {
        PickyHUDDockSession(session: PickySessionCard.fromAgentSession(PickyAgentSession(
            id: sessionID, title: FilmCopy.pickleTitle, status: running ? .running : .completed, cwd: FilmCopy.cwd,
            createdAt: m.date(-12.5), updatedAt: m.date(m.minutes - 0.1), lastSummary: summary,
            logs: [], tools: [], artifacts: [], changedFiles: [])))
    }
}
