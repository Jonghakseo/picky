//
//  PickyGithubPullRequestPresentation.swift
//  Picky
//
//  What the PR chip and its popover show for the Host's summary of one followed pull request (docs/github-connector-plan.md
//  5.5 and 5.6). Pure: every decision (which glyphs, which box, which buttons, which line explains why it cannot merge) is a
//  value, so a test or a render can check any state without a view. The views only draw these values.
//
//  The words come from `L10n` here, so one place owns the copy for a state. Tests compare the values that decide (cases,
//  flags, counts), not the sentences.
//

import Foundation

// MARK: - Chip

/// The chip on the context line: number in the PR's state color, then the review and CI glyphs of an open pull request.
struct PickyGithubChipPresentation: Equatable {
    enum State: Equatable { case open, draft, merged, closed }
    enum Review: Equatable {
        case none, waiting, approved, changesRequested

        var labelKey: String? {
            switch self {
            case .none: nil
            case .waiting: "hud.github.pr.review.waiting"
            case .approved: "hud.github.pr.review.approved"
            case .changesRequested: "hud.github.pr.review.changesRequested"
            }
        }
    }

    enum CI: Equatable {
        case none, passing, failing, running

        var labelKey: String? {
            switch self {
            case .none: nil
            case .passing: "hud.github.pr.ci.passing"
            case .failing: "hud.github.pr.ci.failing"
            case .running: "hud.github.pr.ci.running"
            }
        }
    }

    /// "1/2": of the people asked to review, how many approve. Set while the review is `.waiting` and at least two people are
    /// in it, so "승인됨" means everyone approved even when the repository's rule needs fewer approvals than were asked for.
    struct Approvals: Equatable {
        let approved: Int
        let total: Int
    }

    let number: Int
    let state: State
    let review: Review
    var approvals: Approvals? = nil
    /// Unresolved review threads; shown after the review glyph when above zero.
    let unresolvedThreads: Int
    let ci: CI
    /// New activity the user has not handled yet: a human review or comment, a CI failure, and while auto-management runs a bot's review too.
    let hasUnreadActivity: Bool

    /// Review and CI belong to an open pull request; a merged or closed one keeps its result only.
    var showsProgress: Bool { state == .open || state == .draft }

    /// The state word the chip adds after the number. An open pull request needs none.
    var stateWordKey: String? {
        switch state {
        case .open: nil
        case .draft: "hud.context.pr.state.draft"
        case .merged: "hud.context.pr.state.merged"
        case .closed: "hud.context.pr.state.closed"
        }
    }

    /// `activitySeen`: the user opened the popover while this activity was there, so the dot is off for it.
    static func make(_ summary: PickyGithubPullRequestSummary, watching: Bool, activitySeen: Bool = false) -> PickyGithubChipPresentation {
        let state = displayState(of: summary)
        // What an account that cannot see the pull request last read of it is not drawn as if it were current.
        let isOpenish = (state == .open || state == .draft) && !summary.isUnreadable
        return PickyGithubChipPresentation(
            number: summary.number,
            state: state,
            review: isOpenish ? review(of: summary) : .none,
            approvals: isOpenish ? approvals(of: summary) : nil,
            unresolvedThreads: isOpenish ? summary.threads.unresolved : 0,
            ci: isOpenish ? ci(of: summary.ci.state) : .none,
            // The Host stops producing new activity while the card's switch is off; a leftover one is not shown either.
            hasUnreadActivity: watching && !summary.isUnreadable && !activitySeen && summary.activity != nil
        )
    }

    /// The chip for a pull request only the Host's branch lookup knows (no summary yet): the number and the state.
    static func make(fallback status: PickyGitHubPullRequestStatus) -> PickyGithubChipPresentation {
        let state: State
        switch status.state {
        case .open: state = .open
        case .draft: state = .draft
        case .merged: state = .merged
        case .closed: state = .closed
        }
        return PickyGithubChipPresentation(number: status.number, state: state, review: .none, unresolvedThreads: 0, ci: .none, hasUnreadActivity: false)
    }

    static func displayState(of summary: PickyGithubPullRequestSummary) -> State {
        switch summary.state {
        case .merged: .merged
        case .closed: .closed
        case .open: summary.isDraft ? .draft : .open
        }
    }

    /// The decision GitHub reports, else what the reviewers' latest reviews say; waiting only when someone is asked. Changes
    /// requested comes first; otherwise someone asked who has not approved yet keeps it waiting, whatever GitHub's rule needs.
    static func review(of summary: PickyGithubPullRequestSummary) -> Review {
        let decided = githubReview(of: summary)
        if decided != .changesRequested, approvals(of: summary) != nil { return .waiting }
        return decided
    }

    /// Everyone asked or who reviewed (bots aside), and those whose latest review approves and who are not asked again. Nil
    /// with fewer than two people, or once all of them approve.
    static func approvals(of summary: PickyGithubPullRequestSummary) -> Approvals? {
        let requested = Set(summary.requestedReviewers)
        var people = requested
        var approved = Set<String>()
        for reviewer in summary.reviewers where !reviewer.isBot {
            people.insert(reviewer.login)
            if reviewer.verdict == .approved, !requested.contains(reviewer.login) { approved.insert(reviewer.login) }
        }
        guard people.count >= 2, approved.count < people.count else { return nil }
        return Approvals(approved: approved.count, total: people.count)
    }

    private static func githubReview(of summary: PickyGithubPullRequestSummary) -> Review {
        switch summary.reviewDecision {
        case .approved: return .approved
        case .changesRequested: return .changesRequested
        case .reviewRequired: return .waiting
        case .undecided:
            if summary.reviewers.contains(where: { $0.verdict == .changesRequested }) { return .changesRequested }
            if summary.reviewers.contains(where: { $0.verdict == .approved }) { return .approved }
            return summary.requestedReviewers.isEmpty ? .none : .waiting
        }
    }

    private static func ci(of state: PickyGithubCIState) -> CI {
        switch state {
        case .passing: .passing
        case .failing: .failing
        case .running: .running
        case .absent: .none
        }
    }

    // MARK: Words

    var reviewLabel: String? { Self.reviewLabel(review, approvals: approvals) }

    /// "1/2 승인" while people are still to approve, else the review's own word.
    static func reviewLabel(_ review: Review, approvals: Approvals?) -> String? {
        if review == .waiting, let approvals {
            return L10n.t("hud.github.pr.review.approvalCount", Int64(approvals.approved), Int64(approvals.total))
        }
        return review.labelKey.map { L10n.t($0) }
    }

    /// The same count read aloud: "2명 중 1명 승인" instead of "1 slash 2".
    private var reviewAccessibilityLabel: String? {
        if review == .waiting, let approvals {
            return L10n.t("hud.github.pr.review.approvalCount.accessibility", Int64(approvals.approved), Int64(approvals.total))
        }
        return reviewLabel
    }

    var ciLabel: String? { ci.labelKey.map { L10n.t($0) } }

    /// "PR #812 · 변경 요청 · 해결 안 된 대화 4개 · CI 실패 · 새 활동": every glyph in words, so no state is color alone.
    func accessibilityLabel(title: String) -> String {
        var parts = [L10n.t("hud.github.pr.chip.accessibility", String(number), title)]
        if let word = stateWordKey { parts.append(L10n.t(word)) }
        if showsProgress {
            if let reviewAccessibilityLabel { parts.append(reviewAccessibilityLabel) }
            if unresolvedThreads > 0 { parts.append(L10n.t("hud.github.pr.threads.chip", Int64(unresolvedThreads))) }
            if let ciLabel { parts.append(ciLabel) }
        }
        if hasUnreadActivity { parts.append(L10n.t("hud.github.pr.activity.new")) }
        return parts.joined(separator: ", ")
    }
}

// MARK: - Which summary a session shows

enum PickyGithubPullRequestSelection {
    /// A session usually follows one pull request. With more, the one still open comes first, then the newest number.
    static func primary(of summaries: [PickyGithubPullRequestSummary]) -> PickyGithubPullRequestSummary? {
        summaries.min { lhs, rhs in
            let lhsOpen = lhs.state == .open, rhsOpen = rhs.state == .open
            if lhsOpen != rhsOpen { return lhsOpen }
            return lhs.number > rhs.number
        }
    }

    /// "orbitlab/picky" of a PR URL, lowercased, for matching the branch lookup's PR to an unlinked one.
    static func repository(of url: URL) -> String? {
        let parts = url.pathComponents.filter { $0 != "/" }
        guard parts.count >= 2 else { return nil }
        return "\(parts[0])/\(parts[1])".lowercased()
    }

    /// Whether the user unlinked this pull request from the session (the branch lookup would otherwise bring the chip back).
    static func isUnlinked(_ status: PickyGitHubPullRequestStatus, in unlinked: [PickyGithubUnlinkedPullRequest]) -> Bool {
        guard let repo = repository(of: status.url) else { return false }
        return unlinked.contains { $0.number == status.number && $0.repo.lowercased() == repo }
    }
}

// MARK: - Links

/// Which addresses from GitHub's answers the app may open. They come from the Host, which already filters them; this is the
/// second check at the point where the browser is called. A scheme other than https, a link with credentials in it, and for a
/// GitHub page any other host are refused.
nonisolated enum PickyGithubLinkPolicy {
    enum Kind {
        /// A pull request or a review thread: github.com or one of its own subdomains.
        case githubPage
        /// A CI job. An external CI service reports its own page, so any https host is fine.
        case ciJob
    }

    static func allows(_ url: URL, as kind: Kind) -> Bool {
        guard url.scheme?.lowercased() == "https", url.user == nil, url.password == nil,
              let host = url.host?.lowercased(), !host.isEmpty else { return false }
        switch kind {
        case .ciJob: return true
        case .githubPage: return host == "github.com" || host.hasSuffix(".github.com")
        }
    }

    /// For the log: the scheme and host of a refused link, never the path or query.
    static func describe(_ url: URL) -> String {
        "scheme=\(url.scheme ?? "-") host=\(url.host ?? "-")"
    }
}

// MARK: - Popover

struct PickyGithubPopoverPresentation: Equatable {
    // MARK: Pieces

    struct Header: Equatable {
        let number: Int
        let title: String
        let state: PickyGithubChipPresentation.State
        /// "orbitlab/api · feat/payment-cache-flag → main"
        let branchLine: String
    }

    /// The box that says what came: manual hand-off, queued, or what the Pickle is doing.
    struct Event: Equatable {
        enum Mode: Equatable {
            /// Auto-management is off (or stopped): the user chooses 나중에 or 피클에게 맡기기.
            case manual
            /// Auto-management is on and the Host will pass it on shortly.
            case queued
            case asking
            case acting
            /// Any other response style than the two built-ins as written: named, since "asking" and "acting" would not be true of it.
            case handed(styleName: String)
            /// The user chose 나중에: one line stays, with the hand-off button (the chip's dot stays too, plan 5.3).
            case collapsed
        }

        let title: String
        let detail: String
        let mode: Mode
        /// The Host could not pass it to the Pickle: its words, in the box that offers the button.
        let handOffFailure: HandOffFailure?

        /// Whether the box offers "피클에게 맡기기" as its primary button.
        var offersHandOff: Bool { mode == .manual || mode == .collapsed }
    }

    struct HandOffFailure: Equatable {
        let title: String
        let detail: String
    }

    struct ReviewerRow: Equatable, Identifiable {
        enum Request: Equatable {
            case none
            /// Reviewed before the head moved, and the account may write: "다시 요청".
            case canRequestAgain
            /// A review is asked of this person now.
            case requested
            /// The user just asked again in this popover.
            case requestedNow
            /// A request is on its way.
            case sending
        }

        let login: String
        let verdict: PickyGithubReviewVerdict?
        let request: Request
        /// "리뷰 뒤에 새 커밋이 있어요".
        let notesNewCommits: Bool
        var id: String { login }
    }

    struct ThreadRow: Equatable, Identifiable {
        let id: Int
        let location: String?
        let author: String
        let preview: String
        let replyCount: Int
        let isOutdated: Bool
        let url: URL?
    }

    struct ThreadsSection: Equatable {
        let unresolved: Int
        let total: Int
        let rows: [ThreadRow]
        let moreCount: Int
        /// Rows drawn as placeholders while the popover's own read has not answered: as many as the list will show.
        let placeholderCount: Int
    }

    struct CIRow: Equatable, Identifiable {
        enum Kind: Equatable { case failing, running, passed }
        let kind: Kind
        let title: String
        let url: URL?
        var id: String { "\(kind)-\(title)" }

        /// One spoken line for the row: what the job did, then its name ("CI 실패, lint"). A passed row is already a sentence.
        var accessibilityLabel: String {
            switch kind {
            case .failing: L10n.t("hud.github.pr.ci.row.accessibility", L10n.t("hud.github.pr.ci.failing"), title)
            case .running: L10n.t("hud.github.pr.ci.row.accessibility", L10n.t("hud.github.pr.ci.running"), title)
            case .passed: title
            }
        }

        /// A row with a page says what pressing it does: GitHub's own page opens "on GitHub", an external CI service's is "a link".
        var accessibilityHint: String? {
            guard let url else { return nil }
            return L10n.t(PickyGithubLinkPolicy.allows(url, as: .githubPage) ? "hud.github.pr.footer.openOnGitHub" : "hud.github.pr.ci.row.openLink")
        }
    }

    struct CISection: Equatable {
        let state: PickyGithubChipPresentation.CI
        let summary: String
        let rows: [CIRow]
        /// Job rows drawn as placeholders until the popover's read lists the jobs that fail or run.
        let placeholderCount: Int
    }

    /// The one-line rows of the checklist (reviews, threads, CI). Each opens to its list.
    enum ChecklistRow: Hashable { case reviews, threads, ci }

    enum MergeTone: Equatable { case ready, blocked, behind, waiting }

    struct MergeLine: Equatable {
        let text: String
        let tone: MergeTone
    }

    struct MergeMethods: Equatable {
        /// What the button runs.
        let selected: PickyGithubMergeMethod
        /// Every method the repository allows, in the menu.
        let allowed: [PickyGithubMergeMethod]
        let deleteBranchDefault: Bool
    }

    /// The buttons of the merge area. Which one is primary follows the plan (5.5): merge when it can merge, update when behind,
    /// and none when it cannot.
    enum MergeArea: Equatable {
        case none
        case merge(MergeMethods, isPrimary: Bool)
        /// Merge is out of reach (required reviews or CI are missing); auto-merge may be offered.
        case blocked(MergeMethods, offersAutoMerge: Bool)
        case autoMergeOn(by: String, canDisable: Bool)
        /// The base moved: updating is the primary action, merge sits disabled beside it. While the activity box offers its own
        /// primary button, updating steps down too.
        case updateBranch(MergeMethods, isPrimary: Bool)
    }

    struct Failure: Equatable {
        let kind: PickyGithubActionKind
        let title: String
        let detail: String
    }

    /// A result that is not a failure but has something to say.
    struct ActionNotice: Equatable {
        let title: String
        let detail: String
    }

    enum FollowLock: Equatable {
        /// The card's "PR 지켜보기" switch is off.
        case watchingOff
        /// Merged or closed: only human comments are taken until `until`.
        case finished(until: Date?, merged: Bool)
    }

    struct Follow: Equatable {
        let isOn: Bool
        let lock: FollowLock?
        /// The safety net stopped it: "다시 켜기".
        let isPaused: Bool
        /// What the user wants added to every hand-off of this PR; empty when nothing. It is shown and editable whenever the PR is open and
        /// following is on (`lock == nil`), whatever the switch says: it rides on manual hand-offs too.
        let note: String
        /// The Host refused the last change of this section: the one line the section shows. Nil when nothing failed; the Host's own words
        /// are in `detail` (empty when it gave none).
        let failure: Failure?

        struct Failure: Equatable {
            let detail: String
        }

        /// Whether the section offers the PR's note: the PR is open and the card's following switch is on.
        var offersNote: Bool { lock == nil }
        /// Whether the section offers the response style picker: whenever the PR is open and the card's following switch is on, so the
        /// style can be chosen before the switch sends the first hand-over with it.
        var offersStyle: Bool { lock == nil }
    }

    /// One response style as the popover lists it: in the picker of the auto-management section and in the hand-over menu.
    struct StyleChoice: Equatable, Identifiable {
        let id: String
        let name: String
        /// The instruction in one line, for the preview under the picker. Empty before the Host has sent its list.
        let preview: String
        /// The full instruction: what "직접 써서 맡기기…" starts from.
        let instruction: String
        let isDefault: Bool
        /// The style a hand-over of this PR uses.
        let isChosen: Bool

        /// The name as a menu row shows it: the default style says so.
        var menuTitle: String { isDefault ? L10n.t("hud.github.pr.follow.style.defaultSuffix", name) : name }
    }

    // MARK: Values

    let header: Header
    let event: Event?
    /// One line when the active GitHub account cannot see this pull request: the sections below it are the last values read, so
    /// they are left out.
    let unreadableNotice: String?
    let showsPullRequestSections: Bool
    let reviewState: PickyGithubChipPresentation.Review
    let reviewApprovals: PickyGithubChipPresentation.Approvals?
    let reviewers: [ReviewerRow]
    let threads: ThreadsSection?
    let ci: CISection?
    let mergeLine: MergeLine?
    let mergeArea: MergeArea
    /// The checklist rows that start open: unresolved threads and a failing job.
    let defaultExpandedRows: Set<ChecklistRow>
    /// Set while an action is running: the buttons give way to this text.
    let working: String?
    let failure: Failure?
    /// A merge that went through but left the remote branch standing: said next to the header, since the merge area is gone.
    let actionNotice: ActionNotice?
    /// The Host's refusal of "피클에게 맡기기" when there is no activity box to show it in: a box of its own at the top.
    let standaloneHandOffFailure: HandOffFailure?
    let follow: Follow
    /// Every style the Host lists, the default marked and this PR's own chosen. Before the Host has sent its list, only the PR's.
    let styleChoices: [StyleChoice]
    /// The style a hand-over of this PR uses (an entry of `styleChoices`).
    let chosenStyle: StyleChoice
    /// False for a pull request the account cannot see: auto-management would have nothing to read.
    let showsFollow: Bool
    let canHandOff: Bool
    /// "1분 전 확인".
    let checkedText: String

    // MARK: Make

    /// What the popover has to know besides the summary.
    struct Inputs {
        var detail: PickyGithubPullRequestDetail?
        var action: PickyGithubActionState = .idle
        /// Reviewers the user asked again in this popover.
        var requestedAgain: Set<String> = []
        /// The activity the user chose 나중에 for: the box stays collapsed until another one arrives.
        var laterActivityAt: Date?
        /// The Host's refusal of the last "피클에게 맡기기". Empty when it gave no reason.
        var handOffFailure: String?
        /// The Host's refusal of the last change in the auto-management section. Empty when it gave no reason.
        var autoManageFailure: String?
        var watching = true
        /// The Host's response styles. Empty until it has sent them.
        var styles: [PickyGithubResponseStyle] = []
        var now = Date()
    }

    static func make(_ summary: PickyGithubPullRequestSummary, inputs: Inputs) -> PickyGithubPopoverPresentation {
        let state = PickyGithubChipPresentation.displayState(of: summary)
        let unreadable = summary.isUnreadable
        let isOpenish = (state == .open || state == .draft) && !unreadable
        let chip = PickyGithubChipPresentation.make(summary, watching: inputs.watching)
        let event = event(summary, inputs: inputs)
        let sendingKind: PickyGithubActionKind?
        let sendingLogin: String?
        if case .working(let kind, let login) = inputs.action { (sendingKind, sendingLogin) = (kind, login) } else { (sendingKind, sendingLogin) = (nil, nil) }
        let failure = failure(inputs.action)
        let choices = styleChoices(summary, styles: inputs.styles)
        let reviewers = isOpenish ? reviewerRows(summary, requestedAgain: inputs.requestedAgain, sendingLogin: sendingLogin) : []
        let threads = isOpenish ? threadsSection(summary, detail: inputs.detail) : nil
        let ci = isOpenish ? ciSection(summary, detail: inputs.detail) : nil

        return PickyGithubPopoverPresentation(
            header: Header(
                number: summary.number,
                title: summary.title,
                state: state,
                branchLine: "\(summary.repo) · \(summary.headRef) → \(summary.baseRef)"
            ),
            event: event,
            unreadableNotice: unreadable ? L10n.t("hud.github.pr.unreadable.notice") : nil,
            showsPullRequestSections: isOpenish,
            reviewState: chip.review,
            reviewApprovals: chip.approvals,
            reviewers: reviewers,
            threads: threads,
            ci: ci,
            mergeLine: isOpenish ? mergeLine(summary) : nil,
            mergeArea: isOpenish ? mergeArea(summary, failedKind: failure?.kind, eventOffersHandOff: event?.offersHandOff == true) : .none,
            defaultExpandedRows: defaultExpandedRows(threads: threads, ci: ci),
            working: sendingKind.map { workingText($0) },
            failure: failure,
            actionNotice: actionNotice(inputs.action),
            standaloneHandOffFailure: event == nil && !unreadable ? handOffFailure(inputs.handOffFailure) : nil,
            follow: follow(summary, watching: inputs.watching, merged: state == .merged, failure: inputs.autoManageFailure),
            styleChoices: choices,
            chosenStyle: choices.first { $0.isChosen } ?? choices[0],
            showsFollow: !unreadable,
            canHandOff: event?.offersHandOff == true,
            checkedText: L10n.t("hud.github.pr.footer.checked", PickyHUDDockRelativeTimePresentation.text(for: summary.checkedAt, relativeTo: inputs.now))
        )
    }

    // MARK: New activity

    /// The activity box. Hidden while the card's switch is off. After the user chose 나중에 for this very activity it is one line that
    /// keeps the hand-off button; the Host's queue and the Pickle's own work are shown as they are.
    static func event(_ summary: PickyGithubPullRequestSummary, inputs: Inputs) -> Event? {
        guard inputs.watching, !summary.isUnreadable, let activity = summary.activity else { return nil }
        let ciStopped = activity.kind == .ci && (activity.ciAttempts ?? 0) >= 5
        let mode: Event.Mode
        switch activity.handling {
        case .asking: mode = .asking
        case .acting: mode = .acting
        case .handed: mode = .handed(styleName: activity.styleName ?? summary.responseStyleName)
        case .none:
            // Only an open pull request is handed over by itself: a merged or closed one only takes human comments, to be read.
            let handedOnItsOwn = summary.state == .open && summary.autoManage && !summary.autoManagePaused && !ciStopped
            mode = handedOnItsOwn ? .queued : (inputs.laterActivityAt == activity.at ? .collapsed : .manual)
        }
        let failure = handOffFailure(inputs.handOffFailure)
        let title = mode == .collapsed ? collapsedLine(activity) : eventTitle(activity, reviewers: summary.reviewers)
        let detail = mode == .collapsed ? "" : eventDetail(activity, now: inputs.now)
        return Event(
            title: title, detail: detail, mode: mode,
            handOffFailure: mode == .manual || mode == .collapsed ? failure : nil
        )
    }

    /// The Host's words for a hand-off it could not make, or the generic line when it gave none.
    private static func handOffFailure(_ reason: String?) -> HandOffFailure? {
        guard let reason else { return nil }
        let text = reason.trimmingCharacters(in: .whitespacesAndNewlines)
        return HandOffFailure(
            title: L10n.t("hud.github.pr.failed.handOff"),
            detail: text.isEmpty ? L10n.t("hud.github.pr.failed.handOff.unknown") : text
        )
    }

    /// "새 활동 · @lee-lead · 리뷰 2개 · 코멘트 5개": what stays after 나중에, on one line.
    private static func collapsedLine(_ activity: PickyGithubActivity) -> String {
        var parts = [L10n.t("hud.github.pr.activity.new")]
        if let actor = activity.actor, !actor.isEmpty { parts.append("@\(actor)") }
        parts.append(contentsOf: countParts(activity))
        return parts.joined(separator: " · ")
    }

    private static func countParts(_ activity: PickyGithubActivity) -> [String] {
        var parts: [String] = []
        if activity.counts.reviews > 0 { parts.append(L10n.t("hud.github.pr.event.count.reviews", Int64(activity.counts.reviews))) }
        if activity.counts.comments > 0 { parts.append(L10n.t("hud.github.pr.event.count.comments", Int64(activity.counts.comments))) }
        if activity.counts.ciFailures > 0 { parts.append(L10n.t("hud.github.pr.event.count.ciFailures", Int64(activity.counts.ciFailures))) }
        if activity.counts.approvals > 0 {
            if let approvers = activity.approvers, !approvers.isEmpty {
                parts.append(L10n.t("hud.githubActivity.approvedBy", approvers.map { "@\($0)" }.joined(separator: ", ")))
            } else {
                parts.append(L10n.t("hud.github.pr.event.count.approvals", Int64(activity.counts.approvals)))
            }
        }
        if activity.counts.ciPasses > 0 { parts.append(L10n.t("hud.githubActivity.ciPassed")) }
        if activity.counts.conflicts > 0 { parts.append(L10n.t("hud.githubActivity.conflict")) }
        return parts
    }

    private static func eventTitle(_ activity: PickyGithubActivity, reviewers: [PickyGithubReviewer]) -> String {
        switch activity.kind {
        case .ci:
            if let attempts = activity.ciAttempts, attempts >= 5 {
                return L10n.t("hud.github.pr.event.title.ciStopped", Int64(attempts))
            }
            return L10n.t("hud.github.pr.event.title.ci")
        case .review:
            guard let actor = activity.actor else { return L10n.t("hud.github.pr.event.title.review.anonymous") }
            let verdict = reviewers.first { $0.login == actor }?.verdict
            return L10n.t(verdict == .changesRequested ? "hud.github.pr.event.title.changesRequested" : "hud.github.pr.event.title.review", actor)
        case .comment:
            guard let actor = activity.actor else { return L10n.t("hud.github.pr.event.title.comment.anonymous") }
            return L10n.t("hud.github.pr.event.title.comment", actor)
        case .approval:
            guard let actor = activity.actor else { return L10n.t("hud.github.pr.event.title.approval.anonymous") }
            return L10n.t("hud.github.pr.event.title.approval", actor)
        case .ciPassed:
            return L10n.t("hud.github.pr.event.title.ciPassed")
        case .conflict:
            return L10n.t("hud.github.pr.event.title.conflict")
        }
    }

    /// "리뷰 2개 · 코멘트 5개 · lint · 2분 전".
    private static func eventDetail(_ activity: PickyGithubActivity, now: Date) -> String {
        var parts = countParts(activity)
        if let job = activity.failingJob, !job.isEmpty { parts.append(job) }
        parts.append(PickyHUDDockRelativeTimePresentation.text(for: activity.at, relativeTo: now))
        return parts.joined(separator: " · ")
    }

    // MARK: Reviews

    private static func reviewerRows(_ summary: PickyGithubPullRequestSummary, requestedAgain: Set<String>, sendingLogin: String?) -> [ReviewerRow] {
        let canRequest = summary.viewerCanWrite
        var rows: [ReviewerRow] = summary.reviewers.map { reviewer in
            let request: ReviewerRow.Request
            if sendingLogin == reviewer.login {
                request = .sending
            } else if requestedAgain.contains(reviewer.login) {
                request = .requestedNow
            } else if summary.requestedReviewers.contains(reviewer.login) {
                request = .requested
            } else if reviewer.reviewedBeforeHead && canRequest {
                request = .canRequestAgain
            } else {
                request = .none
            }
            return ReviewerRow(login: reviewer.login, verdict: reviewer.verdict, request: request, notesNewCommits: reviewer.reviewedBeforeHead)
        }
        // People asked for a review who have not given one.
        let reviewed = Set(summary.reviewers.map(\.login))
        for login in summary.requestedReviewers where !reviewed.contains(login) {
            rows.append(ReviewerRow(login: login, verdict: nil, request: .requested, notesNewCommits: false))
        }
        return rows
    }

    /// What someone has to fix opens by itself (unresolved threads, a failing job). A row that only reports stays one line, and so do
    /// the reviews: their verdict is already on the row, and "다시 요청" is one click away.
    static func defaultExpandedRows(threads: ThreadsSection?, ci: CISection?) -> Set<ChecklistRow> {
        var rows: Set<ChecklistRow> = []
        if let threads, threads.unresolved > 0 { rows.insert(.threads) }
        if ci?.state == .failing { rows.insert(.ci) }
        return rows
    }

    // MARK: Threads

    private static func threadsSection(_ summary: PickyGithubPullRequestSummary, detail: PickyGithubPullRequestDetail?) -> ThreadsSection? {
        guard summary.threads.unresolved > 0 else { return nil }
        let rows = (detail?.threads ?? []).prefix(3).enumerated().map { index, thread in
            ThreadRow(
                id: index,
                location: thread.location,
                author: thread.author,
                preview: thread.preview,
                replyCount: thread.replyCount,
                isOutdated: thread.isOutdated,
                url: thread.url.flatMap { PickyGithubLinkPolicy.allows($0, as: .githubPage) ? $0 : nil }
            )
        }
        let loadedMore = detail?.moreThreads ?? 0
        let more = detail == nil ? 0 : loadedMore
        return ThreadsSection(
            unresolved: summary.threads.unresolved, total: summary.threads.total, rows: Array(rows), moreCount: more,
            placeholderCount: detail == nil ? min(summary.threads.unresolved, 3) : 0
        )
    }

    // MARK: CI

    private static func ciSection(_ summary: PickyGithubPullRequestSummary, detail: PickyGithubPullRequestDetail?) -> CISection? {
        let ci = summary.ci
        guard ci.state != .absent, ci.total > 0 else { return nil }
        let state = PickyGithubChipPresentation.make(summary, watching: false).ci
        let text: String
        if ci.failing > 0 {
            text = L10n.t("hud.github.pr.ci.summary.failing", Int64(ci.failing), Int64(ci.total))
        } else if ci.running > 0 {
            text = L10n.t("hud.github.pr.ci.summary.running", Int64(ci.running), Int64(ci.total))
        } else {
            text = L10n.t("hud.github.pr.ci.summary.allPassed", Int64(ci.total))
        }
        var rows: [CIRow] = (detail?.ciJobs ?? []).map { job in
            CIRow(kind: job.state == .failing ? .failing : .running, title: job.name, url: job.url.flatMap { PickyGithubLinkPolicy.allows($0, as: .ciJob) ? $0 : nil })
        }
        let passed = detail?.passedCount ?? ci.passed
        if passed > 0 {
            rows.append(CIRow(kind: .passed, title: L10n.t("hud.github.pr.ci.passedRow", Int64(passed)), url: nil))
        }
        return CISection(state: state, summary: text, rows: rows, placeholderCount: detail == nil ? min(ci.failing + ci.running, 3) : 0)
    }

    // MARK: Merge

    /// One sentence for `mergeStateStatus`. Nil when GitHub cannot say (`UNKNOWN`).
    static func mergeLine(_ summary: PickyGithubPullRequestSummary) -> MergeLine? {
        switch summary.mergeStateStatus {
        case .clean, .hasHooks, .unstable:
            return MergeLine(text: L10n.t("hud.github.pr.merge.line.ready"), tone: .ready)
        case .behind:
            return MergeLine(text: L10n.t("hud.github.pr.merge.line.behind", summary.baseRef), tone: .behind)
        case .dirty:
            return MergeLine(text: L10n.t("hud.github.pr.merge.line.dirty"), tone: .blocked)
        case .draft:
            return MergeLine(text: L10n.t("hud.github.pr.merge.line.draft"), tone: .blocked)
        case .blocked:
            let changes = PickyGithubChipPresentation.review(of: summary) == .changesRequested
            let failing = summary.ci.failing > 0
            switch (changes, failing) {
            case (true, true): return MergeLine(text: L10n.t("hud.github.pr.merge.line.changesAndCI"), tone: .blocked)
            case (true, false): return MergeLine(text: L10n.t("hud.github.pr.merge.line.changes"), tone: .blocked)
            case (false, true): return MergeLine(text: L10n.t("hud.github.pr.merge.line.ci"), tone: .blocked)
            case (false, false): return MergeLine(text: L10n.t("hud.github.pr.merge.line.waiting"), tone: .waiting)
            }
        case .unknown:
            return nil
        }
    }

    /// The method the button runs: the repository's default when it is allowed, else the first allowed one.
    static func mergeMethods(_ summary: PickyGithubPullRequestSummary) -> MergeMethods {
        let allowed = PickyGithubMergeMethod.allCases.filter { summary.repository.mergeMethods.contains($0) }
        let selected = allowed.contains(summary.repository.defaultMergeMethod)
            ? summary.repository.defaultMergeMethod
            : (allowed.first ?? summary.repository.defaultMergeMethod)
        return MergeMethods(
            selected: selected,
            allowed: allowed.isEmpty ? [selected] : allowed,
            deleteBranchDefault: summary.repository.deleteBranchOnMerge
        )
    }

    /// Which buttons the merge area shows. Nothing without write permission; GitHub's refusal is the answer when it is unknown.
    /// One primary button per state: while the activity box offers "피클에게 맡기기", the merge and update buttons are secondary.
    static func mergeArea(_ summary: PickyGithubPullRequestSummary, failedKind: PickyGithubActionKind?, eventOffersHandOff: Bool = false) -> MergeArea {
        guard summary.viewerCanWrite else { return .none }
        if let autoMerge = summary.autoMerge {
            return .autoMergeOn(by: autoMerge.enabledBy, canDisable: true)
        }
        let methods = mergeMethods(summary)
        switch summary.mergeStateStatus {
        case .clean, .hasHooks, .unstable:
            // A failed merge asks for a second look before the next try: the button steps down to secondary.
            return .merge(methods, isPrimary: failedKind != .merge && !eventOffersHandOff)
        case .behind:
            return .updateBranch(methods, isPrimary: !eventOffersHandOff)
        case .blocked:
            return .blocked(methods, offersAutoMerge: summary.repository.autoMergeAllowed)
        case .dirty, .draft:
            return .blocked(methods, offersAutoMerge: false)
        case .unknown:
            return .none
        }
    }

    // MARK: Action state

    private static func workingText(_ kind: PickyGithubActionKind) -> String {
        switch kind {
        case .merge: L10n.t("hud.github.pr.working.merge")
        case .enableAutoMerge: L10n.t("hud.github.pr.working.enableAutoMerge")
        case .disableAutoMerge: L10n.t("hud.github.pr.working.disableAutoMerge")
        case .updateBranch: L10n.t("hud.github.pr.working.updateBranch")
        case .addReviewer: L10n.t("hud.github.pr.working.addReviewer")
        }
    }

    private static func failure(_ action: PickyGithubActionState) -> Failure? {
        guard case .failed(let kind, let message) = action else { return nil }
        let title: String
        switch kind {
        case .merge: title = L10n.t("hud.github.pr.failed.merge")
        case .enableAutoMerge: title = L10n.t("hud.github.pr.failed.enableAutoMerge")
        case .disableAutoMerge: title = L10n.t("hud.github.pr.failed.disableAutoMerge")
        case .updateBranch: title = L10n.t("hud.github.pr.failed.updateBranch")
        case .addReviewer: title = L10n.t("hud.github.pr.failed.addReviewer")
        }
        return Failure(kind: kind, title: title, detail: failureDetail(message))
    }

    private static func actionNotice(_ action: PickyGithubActionState) -> ActionNotice? {
        guard case .notice(.merge, let message) = action else { return nil }
        return ActionNotice(title: L10n.t("hud.github.pr.notice.branchKept"), detail: message)
    }

    /// `gh`'s own words, except for the one case the plan gives its own text: the head moved after the user confirmed.
    static func failureDetail(_ message: String?) -> String {
        let text = message?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if text.range(of: "head branch was modified", options: .caseInsensitive) != nil {
            return L10n.t("hud.github.pr.failed.headMoved")
        }
        return text.isEmpty ? L10n.t("hud.github.pr.failed.unknown") : text
    }

    // MARK: Auto-management

    /// The styles to pick from. The PR's own is the one `summary` names; a Host that has not sent its list yet leaves only that one,
    /// with no instruction to show.
    static func styleChoices(_ summary: PickyGithubPullRequestSummary, styles: [PickyGithubResponseStyle]) -> [StyleChoice] {
        let listed = styles.map { style in
            StyleChoice(
                id: style.id, name: style.name, preview: oneLine(style.instruction), instruction: style.instruction,
                isDefault: style.isDefault, isChosen: style.id == summary.responseStyleId
            )
        }
        if listed.contains(where: \.isChosen) { return listed }
        // The list has not arrived, or does not hold the style the summary names: the summary's own is shown.
        return [StyleChoice(id: summary.responseStyleId, name: summary.responseStyleName, preview: "", instruction: "", isDefault: false, isChosen: true)] + listed
    }

    /// The text on one line: line breaks and runs of spaces become one space.
    static func oneLine(_ text: String) -> String {
        text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }

    private static func follow(_ summary: PickyGithubPullRequestSummary, watching: Bool, merged: Bool, failure: String?) -> Follow {
        let lock: FollowLock?
        if summary.state != .open {
            lock = .finished(until: summary.followUntil, merged: merged)
        } else if !watching {
            lock = .watchingOff
        } else {
            lock = nil
        }
        return Follow(
            isOn: summary.autoManage, lock: lock, isPaused: summary.autoManage && summary.autoManagePaused, note: summary.note ?? "",
            failure: failure.map { Follow.Failure(detail: $0.trimmingCharacters(in: .whitespacesAndNewlines)) }
        )
    }

    // MARK: Words for the buttons

    static func methodLabel(_ method: PickyGithubMergeMethod) -> String {
        switch method {
        case .merge: L10n.t("hud.github.pr.merge.method.merge")
        case .squash: L10n.t("hud.github.pr.merge.method.squash")
        case .rebase: L10n.t("hud.github.pr.merge.method.rebase")
        }
    }

    static func mergeConfirmTitle(_ method: PickyGithubMergeMethod, base: String) -> String {
        switch method {
        case .merge: L10n.t("hud.github.pr.merge.confirm.title.merge", base)
        case .squash: L10n.t("hud.github.pr.merge.confirm.title.squash", base)
        case .rebase: L10n.t("hud.github.pr.merge.confirm.title.rebase", base)
        }
    }

    /// What a merge or auto-merge confirmation shows, given the commit it was opened on and the pull request's commit now. A box
    /// whose commit is no longer the head must not be answered: the user would be confirming something they did not see.
    enum MergeQuestion: Equatable {
        case ask
        case newCommits
    }

    static func mergeQuestion(pinnedHead: String, currentHead: String) -> MergeQuestion {
        pinnedHead == currentHead ? .ask : .newCommits
    }

    /// The first seven characters of the commit the user confirms.
    static func shortSha(_ sha: String) -> String { String(sha.prefix(7)) }

    static func reviewerStatusLabel(_ verdict: PickyGithubReviewVerdict) -> String {
        switch verdict {
        case .approved: L10n.t("hud.github.pr.review.approved")
        case .changesRequested: L10n.t("hud.github.pr.review.changesRequested")
        case .commented: L10n.t("hud.github.pr.review.commented")
        case .dismissed: L10n.t("hud.github.pr.review.dismissed")
        }
    }
}

// MARK: - Popover size

/// How tall the popover's scrolling middle may be. The header, the new-activity box, and the footer stay put and are measured as
/// they are drawn (a larger font or a longer box makes them taller); the sections between them scroll in what the screen has left.
/// The limit follows the screen the popover is anchored on, and a constant stands in until it is known.
enum PickyGithubPopoverLayout {
    /// Used before the anchor's screen is known.
    static let fallbackScrollMaxHeight: CGFloat = 520
    /// What the screen keeps for itself: the menu bar, the popover's arrow and offset, and the gap to the screen's far edge.
    static let screenMargin: CGFloat = 96
    static let minimumScrollHeight: CGFloat = 120
    /// The fixed parts' height until they have been measured once.
    static let estimatedFixedHeight: CGFloat = 240

    /// `fixedHeight` is everything that does not scroll: the measured parts, the gaps between the three groups, and the padding.
    static func scrollMaxHeight(visibleHeight: CGFloat?, fixedHeight: CGFloat) -> CGFloat {
        guard let visibleHeight, visibleHeight > 0 else { return fallbackScrollMaxHeight }
        return max(minimumScrollHeight, visibleHeight - fixedHeight - screenMargin)
    }
}

// MARK: - Action state of one session's popover

/// What the popover's last button is doing. Only the Host's `githubActionResult` ends it.
enum PickyGithubActionState: Equatable {
    case idle
    /// `login` names the reviewer of an `addReviewer` request.
    case working(PickyGithubActionKind, login: String?)
    case failed(PickyGithubActionKind, message: String?)
    /// The action worked and the Host had something to add: a merge that left the remote branch standing, with its reason.
    case notice(PickyGithubActionKind, message: String)
}
