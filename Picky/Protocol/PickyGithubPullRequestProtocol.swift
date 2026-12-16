//
//  PickyGithubPullRequestProtocol.swift
//  Picky
//
//  Wire models for the pull requests the Host follows (docs/github-connector-plan.md 5 and "구현 기록" 11.3). A client that
//  names `github` in `registerAppCapabilities` gets `githubPullRequestsUpdated` (the whole picture first, then the sessions
//  that changed), lists the sessions it shows with `githubTrackSessions`, and sends the popover's buttons as commands.
//  The Host answers each command with an `ack` (or an `error`), and `githubAction` also with `githubActionResult`.
//
//  The TypeScript side is agentd/src/host/github/protocol.ts. Fixtures: contracts/github-protocol/*.json.
//

import Foundation

/// A string enum whose unknown spellings decode as one fallback case, so a newer Host's value cannot make the whole picture fail.
nonisolated protocol PickyGithubLossyEnum: RawRepresentable, Decodable where RawValue == String {
    static var fallback: Self { get }
}

nonisolated extension PickyGithubLossyEnum {
    init(from decoder: Decoder) throws {
        self = Self(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? Self.fallback
    }
}

nonisolated enum PickyGithubPullRequestState: String, PickyGithubLossyEnum, Equatable, Sendable {
    case open, closed, merged
    static var fallback: Self { .open }
}

nonisolated enum PickyGithubReviewDecision: String, PickyGithubLossyEnum, Equatable, Sendable {
    case approved, changesRequested, reviewRequired
    /// The wire's `"none"`: the repository asks for no review decision.
    case undecided = "none"
    static var fallback: Self { .undecided }
}

nonisolated enum PickyGithubReviewVerdict: String, PickyGithubLossyEnum, Equatable, Sendable {
    case approved, changesRequested, commented, dismissed
    static var fallback: Self { .commented }
}

nonisolated enum PickyGithubCIState: String, PickyGithubLossyEnum, Equatable, Sendable {
    case passing, failing, running
    /// The wire's `"none"`: the PR has no CI.
    case absent = "none"
    static var fallback: Self { .absent }
}

nonisolated enum PickyGithubMergeStateStatus: String, PickyGithubLossyEnum, Equatable, Sendable {
    case behind = "BEHIND", blocked = "BLOCKED", clean = "CLEAN", dirty = "DIRTY", draft = "DRAFT"
    case hasHooks = "HAS_HOOKS", unknown = "UNKNOWN", unstable = "UNSTABLE"
    static var fallback: Self { .unknown }
}

nonisolated enum PickyGithubMergeMethod: String, Codable, Equatable, Sendable, CaseIterable {
    case merge, squash, rebase
}

nonisolated enum PickyGithubOrigin: String, PickyGithubLossyEnum, Equatable, Sendable {
    case auto, manual
    static var fallback: Self { .auto }
}

nonisolated enum PickyGithubActionKind: String, Codable, Equatable, Sendable {
    case merge, enableAutoMerge, disableAutoMerge, updateBranch, addReviewer
}

nonisolated struct PickyGithubReviewer: Decodable, Equatable, Sendable {
    let login: String
    /// The reviewer's latest review.
    let verdict: PickyGithubReviewVerdict
    /// Written on a commit that is not the head now: the popover offers "다시 요청".
    let reviewedBeforeHead: Bool
    /// A GitHub App or bot account: listed, but not counted among the people expected to approve.
    let isBot: Bool

    init(login: String, verdict: PickyGithubReviewVerdict, reviewedBeforeHead: Bool, isBot: Bool = false) {
        self.login = login
        self.verdict = verdict
        self.reviewedBeforeHead = reviewedBeforeHead
        self.isBot = isBot
    }

    private enum CodingKeys: String, CodingKey { case login, verdict, reviewedBeforeHead, isBot }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        login = try container.decode(String.self, forKey: .login)
        verdict = try container.decode(PickyGithubReviewVerdict.self, forKey: .verdict)
        reviewedBeforeHead = try container.decode(Bool.self, forKey: .reviewedBeforeHead)
        // A Host from before the field reads every reviewer as a person.
        isBot = try container.decodeIfPresent(Bool.self, forKey: .isBot) ?? false
    }
}

nonisolated struct PickyGithubActivity: Decodable, Equatable, Sendable {
    enum Kind: String, PickyGithubLossyEnum, Equatable, Sendable {
        case review, comment, ci, conflict, approval, ciPassed
        static var fallback: Self { .comment }
    }

    /// What the Pickle is doing with it: nothing yet, asking the user how to respond (the unedited "ask" style), responding (the
    /// unedited "act" style), or `handed`, any other style, named by `styleName`.
    enum Handling: String, PickyGithubLossyEnum, Equatable, Sendable {
        case none, asking, acting, handed
        static var fallback: Self { .none }
    }

    struct Counts: Decodable, Equatable, Sendable {
        let reviews: Int
        let comments: Int
        let ciFailures: Int
        /// Human approvals, full CI passes, and conflicts with the base branch come only while auto-management runs.
        var approvals: Int = 0
        var ciPasses: Int = 0
        var conflicts: Int = 0

        private enum CodingKeys: String, CodingKey { case reviews, comments, ciFailures, approvals, ciPasses, conflicts }

        init(reviews: Int, comments: Int, ciFailures: Int, approvals: Int = 0, ciPasses: Int = 0, conflicts: Int = 0) {
            self.reviews = reviews
            self.comments = comments
            self.ciFailures = ciFailures
            self.approvals = approvals
            self.ciPasses = ciPasses
            self.conflicts = conflicts
        }

        /// A Host from before approvals, passes, and conflicts were counted sends none of them.
        init(from decoder: Decoder) throws {
            let container = try decoder.container(keyedBy: CodingKeys.self)
            reviews = try container.decode(Int.self, forKey: .reviews)
            comments = try container.decode(Int.self, forKey: .comments)
            ciFailures = try container.decode(Int.self, forKey: .ciFailures)
            approvals = try container.decodeIfPresent(Int.self, forKey: .approvals) ?? 0
            ciPasses = try container.decodeIfPresent(Int.self, forKey: .ciPasses) ?? 0
            conflicts = try container.decodeIfPresent(Int.self, forKey: .conflicts) ?? 0
        }
    }

    /// The most important thing that came: a review, then a CI failure, then a conflict, then a comment, then an approval, then a full CI pass.
    let kind: Kind
    /// Who wrote the latest human review or comment, or, for `approval`, who approved last.
    let actor: String?
    let counts: Counts
    /// Who approved, oldest first. Sent only when someone did.
    var approvers: [String]? = nil
    let failingJob: String?
    /// Set when the same CI job failed on more than one head in a row; 5 or more means the Host stopped handing it to the Pickle.
    let ciAttempts: Int?
    let at: Date
    let handling: Handling
    /// The name of the style the hand-off used. Sent only when `handling` is `handed`.
    var styleName: String? = nil
}

nonisolated struct PickyGithubPullRequestSummary: Decodable, Equatable, Identifiable, Sendable {
    struct Threads: Decodable, Equatable, Sendable {
        let unresolved: Int
        let total: Int
    }

    struct CI: Decodable, Equatable, Sendable {
        let state: PickyGithubCIState
        let total: Int
        let passed: Int
        let failing: Int
        let running: Int
    }

    struct AutoMerge: Decodable, Equatable, Sendable {
        let enabledBy: String
    }

    struct Repository: Decodable, Equatable, Sendable {
        let mergeMethods: [PickyGithubMergeMethod]
        let defaultMergeMethod: PickyGithubMergeMethod
        let deleteBranchOnMerge: Bool
        let autoMergeAllowed: Bool
    }

    let repo: String
    let number: Int
    let title: String
    let url: URL
    let state: PickyGithubPullRequestState
    let isDraft: Bool
    let headRef: String
    let baseRef: String
    let headSha: String
    let reviewDecision: PickyGithubReviewDecision
    let reviewers: [PickyGithubReviewer]
    let requestedReviewers: [String]
    let threads: Threads
    let ci: CI
    let mergeStateStatus: PickyGithubMergeStateStatus
    /// Nil when auto-merge is off.
    let autoMerge: AutoMerge?
    let repository: Repository
    /// False only when GitHub said the account cannot write: merge, update branch, and review requests are then hidden.
    let viewerCanWrite: Bool
    let origin: PickyGithubOrigin
    let autoManage: Bool
    /// The response style a hand-off of this PR uses: the one chosen for it, or the default style when it chose none or the chosen one
    /// was deleted. Always a style the Host lists in `githubResponseStylesUpdated`.
    let responseStyleId: String
    /// That style's name, in the language of the app.
    let responseStyleName: String
    /// What the user wants added to every hand-off of this PR. Sent only when there is one.
    var note: String? = nil
    /// The safety net stopped auto-management (more than 30 hand-offs in a day): the popover offers "다시 켜기".
    let autoManagePaused: Bool
    /// After a merge or close: human comments are still taken until this time.
    let followUntil: Date?
    let activity: PickyGithubActivity?
    /// When the PR was last read from GitHub.
    let checkedAt: Date
    /// The active account cannot see this pull request: the values are the last ones read, and the Host reads it no more until the
    /// account changes. Sent only when true.
    var unreadable: Bool? = nil

    var id: String { "\(repo)#\(number)" }

    var isUnreadable: Bool { unreadable == true }
}

nonisolated struct PickyGithubUnlinkedPullRequest: Decodable, Equatable, Identifiable, Sendable {
    let repo: String
    let number: Int
    let url: URL
    let title: String?

    var id: String { "\(repo)#\(number)" }
}

nonisolated struct PickyGithubSessionPullRequests: Decodable, Equatable, Sendable {
    let sessionId: String
    /// Usually one. Empty when the session follows none (the entry then tells a client to drop what it had).
    let pullRequests: [PickyGithubPullRequestSummary]
    /// What the user unlinked from this session: the context details list them with "다시 연결".
    let unlinked: [PickyGithubUnlinkedPullRequest]
}

/// `githubPullRequestsUpdated`. `full` replaces everything the client knew (the first event after registering); otherwise each
/// entry replaces its session's. `watching` repeats the card's switch: off, the summaries carry no new activity.
nonisolated struct PickyGithubPullRequestsUpdate: Decodable, Equatable, Sendable {
    let revision: Int
    let full: Bool
    let watching: Bool
    let sessions: [PickyGithubSessionPullRequests]
}

nonisolated struct PickyGithubThread: Decodable, Equatable, Sendable {
    let path: String?
    let line: Int?
    let author: String
    /// The first line of the thread's first comment.
    let preview: String
    let replyCount: Int
    /// Opens the thread on GitHub.
    let url: URL?
    let isOutdated: Bool

    /// `path:line`, or `path` alone; nil for a thread with no file.
    var location: String? {
        guard let path, !path.isEmpty else { return nil }
        guard let line else { return path }
        return "\(path):\(line)"
    }
}

nonisolated struct PickyGithubCIJob: Decodable, Equatable, Sendable {
    enum State: String, PickyGithubLossyEnum, Equatable, Sendable {
        case failing, running
        static var fallback: Self { .running }
    }

    let name: String
    let state: State
    /// The job's run page.
    let url: URL?
}

/// `githubPullRequestDetail`: what the popover's lists need and the summary does not carry.
nonisolated struct PickyGithubPullRequestDetail: Decodable, Equatable, Sendable {
    let commandId: String?
    let sessionId: String
    let repo: String
    let number: Int
    /// At most 3 unresolved threads.
    let threads: [PickyGithubThread]
    let unresolvedTotal: Int
    let threadsTotal: Int
    /// How many unresolved threads are not in `threads`: "3개 더 보기".
    let moreThreads: Int
    /// Jobs that fail or run; the ones that passed are only counted.
    let ciJobs: [PickyGithubCIJob]
    let passedCount: Int
    let checkedAt: Date
}

/// `githubActionResult`. On failure `message` is `gh`'s own reason (or the Host's refusal).
nonisolated struct PickyGithubActionResult: Decodable, Equatable, Sendable {
    let commandId: String
    let sessionId: String
    let repo: String
    let number: Int
    let kind: PickyGithubActionKind
    let ok: Bool
    let message: String?
}

nonisolated extension PickyGithubEventDecoding {
    /// The pull request events, or nil when `type` is anything else.
    static func decodePullRequestEventIfGithub(type: String, from decoder: Decoder) throws -> PickyEvent? {
        switch type {
        case "githubPullRequestsUpdated": return .githubPullRequestsUpdated(try PickyGithubPullRequestsUpdate(from: decoder))
        case "githubPullRequestDetail": return .githubPullRequestDetail(try PickyGithubPullRequestDetail(from: decoder))
        case "githubActionResult": return .githubActionResult(try PickyGithubActionResult(from: decoder))
        default: return nil
        }
    }
}

extension PickyCommandEnvelope {
    /// The sessions this client shows; the Host follows the pull request of each and keeps the answers for them up to date.
    /// `language` is the app's UI language: the Host keeps the last one, and the unedited built-in styles use it.
    static func githubTrackSessions(_ sessionIds: [String], language: PickyGithubStyleLanguage? = nil, visibleSessionID: String? = nil, id: String = PickyGithubCommandID.makePullRequest()) -> PickyCommandEnvelope {
        var command = PickyCommandEnvelope(id: id, type: .githubTrackSessions, sessionId: visibleSessionID)
        command.sessionIds = sessionIds
        command.language = language
        return command
    }

    /// "이 PR 자동관리", its response style, and the PR's own note. Fields left nil stay as they were; an empty `note` clears it.
    /// `on` nil keeps the switch and a pause the safety net made: a style or note change is sent that way. Only an explicit `true`
    /// turns it on again and ends that pause.
    static func githubSetAutoManage(
        sessionId: String, repo: String, number: Int, on: Bool? = nil, styleId: String? = nil, note: String? = nil,
        id: String = PickyGithubCommandID.makePullRequest()
    ) -> PickyCommandEnvelope {
        var command = pullRequest(.githubSetAutoManage, sessionId: sessionId, repo: repo, number: number, id: id)
        command.on = on
        command.styleId = styleId
        command.note = note
        return command
    }

    /// "PR과의 연결 끊기".
    static func githubUnlink(sessionId: String, repo: String, number: Int, id: String = PickyGithubCommandID.makePullRequest()) -> PickyCommandEnvelope {
        pullRequest(.githubUnlink, sessionId: sessionId, repo: repo, number: number, id: id)
    }

    /// "다시 연결".
    static func githubRelink(sessionId: String, repo: String, number: Int, id: String = PickyGithubCommandID.makePullRequest()) -> PickyCommandEnvelope {
        pullRequest(.githubRelink, sessionId: sessionId, repo: repo, number: number, id: id)
    }

    /// "피클에게 맡기기". `instruction` is a one-off text ("직접 써서 맡기기…"): it is sent instead of a style's and the PR's note is
    /// not added. Otherwise `styleId` names the style; with neither, the PR's chosen style or the default one is used. Not both.
    static func githubHandOff(
        sessionId: String, repo: String, number: Int, styleId: String? = nil, instruction: String? = nil,
        id: String = PickyGithubCommandID.makePullRequest()
    ) -> PickyCommandEnvelope {
        var command = pullRequest(.githubHandOff, sessionId: sessionId, repo: repo, number: number, id: id)
        command.styleId = styleId
        command.instruction = instruction
        return command
    }

    /// The user opened the PR on GitHub from the popover: the new activity is cleared.
    static func githubDismissActivity(sessionId: String, repo: String, number: Int, id: String = PickyGithubCommandID.makePullRequest()) -> PickyCommandEnvelope {
        pullRequest(.githubDismissActivity, sessionId: sessionId, repo: repo, number: number, id: id)
    }

    /// The popover opened (`open`) or closed.
    static func githubPullRequestDetail(sessionId: String, repo: String, number: Int, open: Bool, id: String = PickyGithubCommandID.makePullRequest()) -> PickyCommandEnvelope {
        var command = pullRequest(.githubPullRequestDetail, sessionId: sessionId, repo: repo, number: number, id: id)
        command.open = open
        return command
    }

    /// A button of the popover. Only the fields its `kind` uses are sent.
    static func githubAction(
        sessionId: String, repo: String, number: Int, kind: PickyGithubActionKind,
        method: PickyGithubMergeMethod? = nil, headSha: String? = nil, deleteBranch: Bool? = nil, rebase: Bool? = nil, login: String? = nil,
        id: String = PickyGithubCommandID.makePullRequest()
    ) -> PickyCommandEnvelope {
        var command = pullRequest(.githubAction, sessionId: sessionId, repo: repo, number: number, id: id)
        command.kind = PickyCommandKind(kind)
        command.method = method
        command.headSha = headSha
        command.deleteBranch = deleteBranch
        command.rebase = rebase
        command.login = login
        return command
    }

    private static func pullRequest(_ type: PickyCommandType, sessionId: String, repo: String, number: Int, id: String) -> PickyCommandEnvelope {
        var command = PickyCommandEnvelope(id: id, type: type, sessionId: sessionId)
        command.repo = repo
        command.number = number
        return command
    }
}
