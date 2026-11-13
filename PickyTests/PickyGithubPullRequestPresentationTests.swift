//
//  PickyGithubPullRequestPresentationTests.swift
//  PickyTests
//
//  The decisions behind the PR chip and its popover (docs/github-connector-plan.md 5.5, 5.6): which glyphs the chip shows, when
//  the blue dot is lit, which box says what came and what the user can do about it, which buttons the merge area offers, and
//  what is hidden without write permission. They are plain values, so each case is checked without drawing anything. Copy is
//  not compared; the cases, flags, and counts that decide are.
//

import Foundation
import Testing
@testable import Picky

private typealias F = PickyGithubFixtures

@MainActor
struct PickyGithubPullRequestPresentationTests {
    private func popover(
        _ summary: PickyGithubPullRequestSummary,
        detail: PickyGithubPullRequestDetail? = nil,
        action: PickyGithubActionState = .idle,
        requestedAgain: Set<String> = [],
        laterAt: Date? = nil,
        handOffFailure: String? = nil,
        watching: Bool = true,
        styles: [PickyGithubResponseStyle] = []
    ) -> PickyGithubPopoverPresentation {
        PickyGithubPopoverPresentation.make(summary, inputs: .init(
            detail: detail, action: action, requestedAgain: requestedAgain, laterActivityAt: laterAt, handOffFailure: handOffFailure,
            watching: watching, styles: styles, now: F.now
        ))
    }

    // MARK: Chip

    @Test func theChipShowsReviewThreadsAndCIOfAnOpenPullRequest() {
        let chip = PickyGithubChipPresentation.make(
            F.summary(reviewDecision: .changesRequested, unresolved: 4, ci: F.ci(.failing, total: 12, passed: 10, failing: 1, running: 1)),
            watching: true
        )
        #expect(chip.state == .open && chip.review == .changesRequested && chip.ci == .failing && chip.unresolvedThreads == 4)
        #expect(chip.showsProgress && chip.stateWordKey == nil)
    }

    @Test func anApprovedPullRequestStillShowsItsUnresolvedThreads() {
        let chip = PickyGithubChipPresentation.make(
            F.summary(reviewDecision: .approved, unresolved: 1, ci: F.ci(.passing, total: 9, passed: 9)), watching: true
        )
        #expect(chip.review == .approved && chip.unresolvedThreads == 1 && chip.ci == .passing)
    }

    @Test func aRepositoryWithNoReviewRuleReadsTheReviewersLatestReviews() {
        let approved = F.summary(reviewDecision: .undecided, reviewers: [F.reviewer("kim", .approved)])
        let changes = F.summary(reviewDecision: .undecided, reviewers: [F.reviewer("kim", .approved), F.reviewer("lee", .changesRequested)])
        let waiting = F.summary(reviewDecision: .undecided, requestedReviewers: ["park"])
        let none = F.summary(reviewDecision: .undecided)
        #expect(PickyGithubChipPresentation.make(approved, watching: true).review == .approved)
        #expect(PickyGithubChipPresentation.make(changes, watching: true).review == .changesRequested)
        #expect(PickyGithubChipPresentation.make(waiting, watching: true).review == .waiting)
        #expect(PickyGithubChipPresentation.make(none, watching: true).review == .none)
    }

    @Test func approvalStaysWaitingWithACountUntilEveryoneAskedApproves() {
        typealias Approvals = PickyGithubChipPresentation.Approvals
        func chip(_ summary: PickyGithubPullRequestSummary) -> PickyGithubChipPresentation { .make(summary, watching: true) }
        // The reported case: the repository's rule needs one approval, so GitHub says approved while the second person is asked.
        let oneOfTwo = chip(F.summary(reviewDecision: .approved, reviewers: [F.reviewer("kim", .approved)], requestedReviewers: ["park"]))
        #expect(oneOfTwo.review == .waiting && oneOfTwo.approvals == Approvals(approved: 1, total: 2))
        let noneYet = chip(F.summary(reviewDecision: .reviewRequired, requestedReviewers: ["kim", "park"]))
        #expect(noneYet.review == .waiting && noneYet.approvals == Approvals(approved: 0, total: 2))
        // Asked again after approving: that approval no longer counts.
        let askedAgain = chip(F.summary(reviewDecision: .approved, reviewers: [F.reviewer("kim", .approved), F.reviewer("park", .approved)], requestedReviewers: ["park"]))
        #expect(askedAgain.review == .waiting && askedAgain.approvals == Approvals(approved: 1, total: 2))
        // A person who only commented is still to approve; a bot's review is not.
        let commented = chip(F.summary(reviewDecision: .approved, reviewers: [F.reviewer("kim", .approved), F.reviewer("park", .commented)]))
        #expect(commented.review == .waiting && commented.approvals == Approvals(approved: 1, total: 2))
        let withBot = chip(F.summary(reviewDecision: .approved, reviewers: [F.reviewer("kim", .approved), F.reviewer("copilot-pull-request-reviewer", .commented, bot: true)]))
        #expect(withBot.review == .approved && withBot.approvals == nil)
        // Everyone approved, or one reviewer: the plain verdict, no count.
        let both = chip(F.summary(reviewDecision: .approved, reviewers: [F.reviewer("kim", .approved), F.reviewer("park", .approved)]))
        #expect(both.review == .approved && both.approvals == nil)
        let single = chip(F.summary(reviewDecision: .reviewRequired, requestedReviewers: ["kim"]))
        #expect(single.review == .waiting && single.approvals == nil)
        // Changes requested comes before the count.
        let changes = chip(F.summary(reviewDecision: .changesRequested, reviewers: [F.reviewer("kim", .approved), F.reviewer("park", .changesRequested)]))
        #expect(changes.review == .changesRequested)
        // The popover's reviews row reads the same count.
        let sheet = popover(F.summary(reviewDecision: .approved, reviewers: [F.reviewer("kim", .approved)], requestedReviewers: ["park"]))
        #expect(sheet.reviewState == .waiting && sheet.reviewApprovals == Approvals(approved: 1, total: 2))
    }

    @Test func aFinishedOrDraftPullRequestShowsItsStateWord() {
        let merged = PickyGithubChipPresentation.make(F.summary(state: .merged, reviewDecision: .approved, ci: F.ci(.passing, total: 3, passed: 3)), watching: true)
        let closed = PickyGithubChipPresentation.make(F.summary(state: .closed), watching: true)
        let draft = PickyGithubChipPresentation.make(F.summary(isDraft: true, ci: F.ci(.passing, total: 3, passed: 3)), watching: true)
        // Review and CI belong to a pull request that is still going; a finished one keeps its result only.
        #expect(merged.state == .merged && !merged.showsProgress && merged.review == .none && merged.ci == .none && merged.stateWordKey != nil)
        #expect(closed.state == .closed && !closed.showsProgress)
        #expect(draft.state == .draft && draft.showsProgress && draft.ci == .passing && draft.stateWordKey != nil)
    }

    @Test func theBlueDotNeedsNewActivityAndTheCardsSwitchOn() {
        let waiting = F.summary(activity: F.activity())
        #expect(PickyGithubChipPresentation.make(waiting, watching: true).hasUnreadActivity)
        #expect(!PickyGithubChipPresentation.make(waiting, watching: false).hasUnreadActivity)
        #expect(!PickyGithubChipPresentation.make(F.summary(), watching: true).hasUnreadActivity)
    }

    @Test func theChipForAPullRequestOnlyTheBranchLookupKnowsHasNoGlyphs() {
        let status = PickyGitHubPullRequestStatus(number: 7, title: "Fix", url: URL(string: "https://github.com/a/b/pull/7")!, state: .open)
        let chip = PickyGithubChipPresentation.make(fallback: status)
        #expect(chip.number == 7 && chip.review == .none && chip.ci == .none && chip.unresolvedThreads == 0 && !chip.hasUnreadActivity)
    }

    // MARK: Dock mark

    @Test func theDockMarkShowsOnlyWhileAnOpenPullRequestIsHandedOverByItself() {
        typealias Badge = PickyHUDDockGithubBadgeState
        #expect(Badge.resolve([F.summary(autoManage: true)], watching: true) == .managing)
        #expect(Badge.resolve([F.summary(isDraft: true, autoManage: true)], watching: true) == .managing)
        // Off, finished, unseen by the account, or with the card's switch off: nothing is handed over, so no mark.
        #expect(Badge.resolve([F.summary()], watching: true) == nil)
        #expect(Badge.resolve([F.summary(state: .merged, autoManage: true)], watching: true) == nil)
        #expect(Badge.resolve([F.summary(state: .closed, autoManage: true)], watching: true) == nil)
        #expect(Badge.resolve([F.summary(autoManage: true, unreadable: true)], watching: true) == nil)
        #expect(Badge.resolve([F.summary(autoManage: true)], watching: false) == nil)
        #expect(Badge.resolve([], watching: true) == nil)
    }

    @Test func theDockMarkIsPausedOnlyWhenNoAutoManagedPullRequestStillHandsOver() {
        typealias Badge = PickyHUDDockGithubBadgeState
        let paused = F.summary(number: 1, autoManage: true, autoManagePaused: true)
        #expect(Badge.resolve([paused], watching: true) == .paused)
        #expect(Badge.resolve([paused, F.summary(number: 2, autoManage: true)], watching: true) == .managing)
        #expect(Badge.resolve([paused, F.summary(number: 2)], watching: true) == .paused)
    }

    // MARK: Which pull request a session shows

    @Test func anOpenPullRequestComesBeforeAFinishedOneAndTheNewestFirst() {
        let merged = F.summary(number: 900, state: .merged)
        let older = F.summary(number: 10)
        let newer = F.summary(number: 20)
        #expect(PickyGithubPullRequestSelection.primary(of: [merged, older, newer])?.number == 20)
        #expect(PickyGithubPullRequestSelection.primary(of: [merged])?.number == 900)
        #expect(PickyGithubPullRequestSelection.primary(of: []) == nil)
    }

    @Test func theBranchLookupsPullRequestStaysHiddenOnceTheUserUnlinkedIt() {
        let status = PickyGitHubPullRequestStatus(number: 812, title: "t", url: URL(string: "https://github.com/Creatrip/Picky/pull/812")!, state: .open)
        let unlinked = [PickyGithubUnlinkedPullRequest(repo: "creatrip/picky", number: 812, url: status.url, title: nil)]
        #expect(PickyGithubPullRequestSelection.isUnlinked(status, in: unlinked))
        // A new pull request on the same branch has another number and is not hidden.
        let other = PickyGitHubPullRequestStatus(number: 813, title: "t", url: URL(string: "https://github.com/creatrip/picky/pull/813")!, state: .open)
        #expect(!PickyGithubPullRequestSelection.isUnlinked(other, in: unlinked))
        #expect(!PickyGithubPullRequestSelection.isUnlinked(status, in: []))
    }

    // MARK: New activity box

    @Test func withAutoManagementOffTheUserChoosesWhetherToHandItOver() {
        let summary = F.summary(autoManage: false, activity: F.activity(reviews: 2, comments: 3))
        let presentation = popover(summary)
        #expect(presentation.event?.mode == .manual)
        #expect(presentation.canHandOff)
    }

    @Test func withAutoManagementOnThePickleIsToldAndTheBoxShowsWhatItDoes() {
        func mode(_ handling: PickyGithubActivity.Handling, autoManage: Bool = true, paused: Bool = false) -> PickyGithubPopoverPresentation.Event.Mode? {
            popover(F.summary(autoManage: autoManage, autoManagePaused: paused, activity: F.activity(handling: handling))).event?.mode
        }
        #expect(mode(.none) == .queued)
        #expect(mode(.asking) == .asking)
        #expect(mode(.acting) == .acting)
        // Any other style than the two built-ins as written is named, so the box says nothing that is not true of it.
        let handed = popover(F.summary(autoManage: true, activity: F.activity(handling: .handed, styleName: "CI만 고치기"))).event
        #expect(handed?.mode == .handed(styleName: "CI만 고치기") && handed?.offersHandOff == false)
        // Paused by the safety net: the user decides again.
        #expect(mode(.none, paused: true) == .manual)
        #expect(popover(F.summary(autoManage: true, activity: F.activity(handling: .asking))).canHandOff == false)
    }

    @Test func anApprovalAndAFullCIPassSayWhoApprovedAndThatCIPassed() {
        let both = PickyGithubActivity(
            kind: .approval, actor: "dave", counts: .init(reviews: 0, comments: 0, ciFailures: 0, approvals: 2, ciPasses: 1),
            approvers: ["dave", "erin"], failingJob: nil, ciAttempts: nil, at: PickyGithubFixtures.now.addingTimeInterval(-120), handling: .none
        )
        let passed = PickyGithubActivity(
            kind: .ciPassed, actor: nil, counts: .init(reviews: 0, comments: 0, ciFailures: 0, ciPasses: 1),
            failingJob: nil, ciAttempts: nil, at: PickyGithubFixtures.now.addingTimeInterval(-120), handling: .none
        )
        LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            let event = popover(F.summary(autoManage: true, activity: both)).event
            #expect(event?.title == "@dave 님이 승인했어요")
            #expect(event?.detail.hasPrefix("승인 @dave, @erin · CI 통과 · ") == true)
            #expect(popover(F.summary(autoManage: true, activity: passed)).event?.title == "CI가 모두 통과했어요")
        }
    }

    @Test func aConflictWithTheBaseBranchIsSaidAsSuch() {
        let conflict = PickyGithubActivity(
            kind: .conflict, actor: nil, counts: .init(reviews: 0, comments: 0, ciFailures: 0, conflicts: 1),
            failingJob: nil, ciAttempts: nil, at: PickyGithubFixtures.now.addingTimeInterval(-120), handling: .acting
        )
        LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            let event = popover(F.summary(autoManage: true, activity: conflict)).event
            #expect(event?.title == "기준 브랜치와 충돌이 생겼어요")
            #expect(event?.detail.hasPrefix("병합 충돌 · ") == true)
        }
    }

    @Test func afterFiveFailedFixesTheHostStopsAndTheUserDecides() {
        let stopped = F.summary(autoManage: true, activity: F.activity(.ci, actor: nil, reviews: 0, ciFailures: 1, failingJob: "lint", ciAttempts: 5))
        let trying = F.summary(autoManage: true, activity: F.activity(.ci, actor: nil, reviews: 0, ciFailures: 1, failingJob: "lint", ciAttempts: 3))
        #expect(popover(stopped).event?.mode == .manual)
        #expect(popover(trying).event?.mode == .queued)
    }

    @Test func aFinishedPullRequestIsNeverToldToThePickleOnItsOwn() {
        // Merging or closing ends auto-management on the Host: "곧 알려요" would promise a hand-off that never comes.
        for state in [PickyGithubPullRequestState.merged, .closed] {
            let summary = F.summary(state: state, autoManage: true, activity: F.activity(.comment, reviews: 0, comments: 1, handling: .none))
            #expect(popover(summary).event?.mode == .manual)
            #expect(popover(summary).canHandOff)
        }
    }

    @Test func theBoxIsHiddenWhileTheCardsSwitchIsOffAndShrinksToOneLineAfterLater() {
        let activity = F.activity(.review, actor: "lee-lead", reviews: 2, comments: 5)
        let summary = F.summary(activity: activity)
        #expect(popover(summary, watching: false).event == nil)
        // 나중에 keeps one line and the hand-off button: the blue dot stays until the user hands it over or opens GitHub.
        let later = popover(summary, laterAt: activity.at)
        #expect(later.event?.mode == .collapsed && later.canHandOff)
        #expect(later.event?.title.contains("@lee-lead") == true)
        #expect(later.event?.detail == "")
        #expect(PickyGithubChipPresentation.make(summary, watching: true).hasUnreadActivity)
        // Another activity arrives after the user chose 나중에 for the earlier one: the whole box is back.
        let newer = F.summary(activity: F.activity(at: activity.at.addingTimeInterval(300)))
        #expect(popover(newer, laterAt: activity.at).event?.mode == .manual)
        // Once the Pickle is told or working, the usual box shows whatever was chosen before.
        let queued = F.summary(autoManage: true, activity: activity)
        #expect(popover(queued, laterAt: activity.at).event?.mode == .queued)
    }

    @Test func aRefusedHandOffShowsTheHostsWordsInTheBoxThatOffersIt() {
        let summary = F.summary(activity: F.activity())
        let refused = popover(summary, handOffFailure: "The Pickle could not be reached: timed out.")
        #expect(refused.event?.handOffFailure?.detail == "The Pickle could not be reached: timed out.")
        // No reason (the command never left the app) still says something the user can act on.
        let silent = popover(summary, handOffFailure: " ")
        #expect(silent.event?.handOffFailure?.detail == L10n.t("hud.github.pr.failed.handOff.unknown"))
        #expect(popover(summary).event?.handOffFailure == nil)
        // The collapsed line keeps its button, and so its failure.
        #expect(popover(summary, laterAt: summary.activity?.at, handOffFailure: "x").event?.handOffFailure != nil)
    }

    @Test func aRefusedHandOffWithNoActivityLeftGetsABoxOfItsOwn() {
        let quiet = F.summary()
        let refused = popover(quiet, handOffFailure: "The Pickle could not be reached.")
        #expect(refused.event == nil)
        #expect(refused.standaloneHandOffFailure?.detail == "The Pickle could not be reached.")
        // With an activity box the failure stays in it, not twice on the screen.
        let boxed = popover(F.summary(activity: F.activity()), handOffFailure: "x")
        #expect(boxed.event?.handOffFailure != nil && boxed.standaloneHandOffFailure == nil)
        #expect(popover(quiet).standaloneHandOffFailure == nil)
    }

    @Test func aMergeThatLeftTheRemoteBranchStandingSaysSoNextToTheHeader() {
        let merged = F.summary(state: .merged)
        let notice = popover(merged, action: .notice(.merge, message: "The head branch is in a fork.")).actionNotice
        #expect(notice?.detail == "The head branch is in a fork.")
        #expect(popover(merged).actionNotice == nil)
        #expect(popover(merged, action: .failed(.merge, message: "x")).actionNotice == nil)
    }

    @Test func aPullRequestTheAccountCannotSeeShowsOneLineAndNoStaleSections() {
        let summary = F.summary(
            reviewDecision: .changesRequested, unresolved: 2, threadsTotal: 3, ci: F.ci(.failing, total: 3, passed: 2, failing: 1),
            mergeState: .clean, autoManage: true, activity: F.activity(), unreadable: true
        )
        let presentation = popover(summary)
        #expect(presentation.unreadableNotice != nil)
        #expect(!presentation.showsPullRequestSections && presentation.event == nil && !presentation.canHandOff)
        #expect(presentation.mergeArea == .none && presentation.threads == nil && presentation.ci == nil && presentation.reviewers.isEmpty)
        #expect(!presentation.showsFollow)
        // The chip keeps the number and the state, and none of the old glyphs or the new-activity dot.
        let chip = PickyGithubChipPresentation.make(summary, watching: true)
        #expect(chip.review == .none && chip.ci == .none && chip.unresolvedThreads == 0 && !chip.hasUnreadActivity)
        #expect(popover(F.summary()).unreadableNotice == nil && popover(F.summary()).showsFollow)
    }

    @Test func theScrollingMiddleGetsWhatTheScreenLeavesAfterTheFixedPartsAndFallsBackToAConstant() {
        let fixed: CGFloat = 330
        #expect(PickyGithubPopoverLayout.scrollMaxHeight(visibleHeight: nil, fixedHeight: fixed) == PickyGithubPopoverLayout.fallbackScrollMaxHeight)
        #expect(PickyGithubPopoverLayout.scrollMaxHeight(visibleHeight: 0, fixedHeight: fixed) == PickyGithubPopoverLayout.fallbackScrollMaxHeight)
        let laptop = PickyGithubPopoverLayout.scrollMaxHeight(visibleHeight: 800, fixedHeight: fixed)
        #expect(laptop == 800 - fixed - PickyGithubPopoverLayout.screenMargin)
        // Taller fixed parts (a larger font, an activity box) take from the scrolling part, never from the screen's margin.
        #expect(PickyGithubPopoverLayout.scrollMaxHeight(visibleHeight: 800, fixedHeight: fixed + 100) == laptop - 100)
        #expect(PickyGithubPopoverLayout.scrollMaxHeight(visibleHeight: 1_400, fixedHeight: fixed) > laptop)
        #expect(PickyGithubPopoverLayout.scrollMaxHeight(visibleHeight: 300, fixedHeight: fixed) == PickyGithubPopoverLayout.minimumScrollHeight)
    }

    // MARK: Merge area

    @Test func aCleanPullRequestOffersMergeAsThePrimaryButtonWithTheRepositorysMethod() {
        let summary = F.summary(mergeState: .clean, mergeMethods: [.merge, .squash, .rebase], defaultMergeMethod: .squash, deleteBranchOnMerge: true)
        guard case .merge(let methods, let isPrimary) = popover(summary).mergeArea else { Issue.record("expected merge"); return }
        #expect(isPrimary)
        #expect(methods.selected == .squash)
        #expect(methods.allowed == [.merge, .squash, .rebase])
        #expect(methods.deleteBranchDefault)
    }

    @Test func aDefaultMethodTheRepositoryNoLongerAllowsFallsBackToTheFirstAllowedOne() {
        let summary = F.summary(mergeState: .clean, mergeMethods: [.rebase], defaultMergeMethod: .squash)
        guard case .merge(let methods, _) = popover(summary).mergeArea else { Issue.record("expected merge"); return }
        #expect(methods.selected == .rebase && methods.allowed == [.rebase])
    }

    @Test func aFailedMergeStepsTheMergeButtonDownToSecondary() {
        let summary = F.summary(mergeState: .clean)
        let presentation = popover(summary, action: .failed(.merge, message: "Head branch was modified."))
        guard case .merge(_, let isPrimary) = presentation.mergeArea else { Issue.record("expected merge"); return }
        #expect(!isPrimary)
        #expect(presentation.failure?.kind == .merge)
        // A failed review request leaves the merge button as it was.
        guard case .merge(_, let stillPrimary) = popover(summary, action: .failed(.addReviewer, message: nil)).mergeArea else { Issue.record("expected merge"); return }
        #expect(stillPrimary)
    }

    @Test func whenTheBaseMovedUpdatingIsThePrimaryAction() {
        guard case .updateBranch(_, let isPrimary) = popover(F.summary(mergeState: .behind)).mergeArea else { Issue.record("expected updateBranch"); return }
        #expect(isPrimary)
    }

    @Test func whileTheActivityBoxOffersTheHandOffTheMergeAndUpdateButtonsStepDown() {
        func primary(_ summary: PickyGithubPullRequestSummary, laterAt: Date? = nil) -> Bool? {
            switch popover(summary, laterAt: laterAt).mergeArea {
            case .merge(_, let isPrimary), .updateBranch(_, let isPrimary): isPrimary
            default: nil
            }
        }
        let activity = F.activity()
        // One primary per state: the box's "Pickle에게 맡기기" is it, whether the box is open or collapsed to one line.
        #expect(primary(F.summary(mergeState: .clean, activity: activity)) == false)
        #expect(primary(F.summary(mergeState: .clean, activity: activity), laterAt: activity.at) == false)
        #expect(primary(F.summary(mergeState: .behind, activity: activity)) == false)
        // The box with nothing to press (the Pickle is on it) leaves the merge button primary.
        #expect(primary(F.summary(mergeState: .clean, activity: F.activity(handling: .asking))) == true)
        #expect(primary(F.summary(mergeState: .clean)) == true)
    }

    @Test func autoMergeIsOfferedOnlyWhereTheRepositoryAllowsItAndRequiredConditionsAreMissing() {
        guard case .blocked(_, let allowed) = popover(F.summary(mergeState: .blocked, autoMergeAllowed: true)).mergeArea,
              case .blocked(_, let notAllowed) = popover(F.summary(mergeState: .blocked, autoMergeAllowed: false)).mergeArea,
              case .blocked(_, let conflicted) = popover(F.summary(mergeState: .dirty, autoMergeAllowed: true)).mergeArea else {
            Issue.record("expected blocked"); return
        }
        #expect(allowed && !notAllowed && !conflicted)
        // Nothing is offered when every required condition is already met.
        guard case .merge = popover(F.summary(mergeState: .clean, autoMergeAllowed: true)).mergeArea else { Issue.record("expected merge"); return }
    }

    @Test func anEnabledAutoMergeSaysWhoTurnedItOnAndCanBeTurnedOff() {
        let presentation = popover(F.summary(mergeState: .blocked, autoMergeBy: "Jonghakseo"))
        #expect(presentation.mergeArea == .autoMergeOn(by: "Jonghakseo", canDisable: true))
    }

    @Test func withoutWritePermissionNoMergeButtonIsOffered() {
        for state in [PickyGithubMergeStateStatus.clean, .behind, .blocked, .dirty] {
            #expect(popover(F.summary(mergeState: state, viewerCanWrite: false)).mergeArea == .none)
        }
        #expect(popover(F.summary(mergeState: .blocked, autoMergeBy: "octocat", viewerCanWrite: false)).mergeArea == .none)
        // Re-requesting a review is a write too.
        let stale = F.summary(reviewers: [F.reviewer("kim", .approved, stale: true)], viewerCanWrite: false)
        #expect(popover(stale).reviewers.first?.request == PickyGithubPopoverPresentation.ReviewerRow.Request.none)
    }

    @Test func whenGithubCannotSayTheMergeStateNoLineAndNoButtonAreShown() {
        let presentation = popover(F.summary(mergeState: .unknown))
        #expect(presentation.mergeLine == nil && presentation.mergeArea == .none)
    }

    @Test func theMergeLineNamesWhatBlocksIt() {
        func tone(_ summary: PickyGithubPullRequestSummary) -> PickyGithubPopoverPresentation.MergeTone? { PickyGithubPopoverPresentation.mergeLine(summary)?.tone }
        let failing = F.ci(.failing, total: 3, passed: 2, failing: 1)
        #expect(tone(F.summary(mergeState: .clean)) == .ready)
        #expect(tone(F.summary(mergeState: .behind)) == .behind)
        #expect(tone(F.summary(reviewDecision: .changesRequested, ci: failing, mergeState: .blocked)) == .blocked)
        #expect(tone(F.summary(reviewDecision: .reviewRequired, ci: F.ci(.running, total: 3, passed: 2, running: 1), mergeState: .blocked)) == .waiting)
        // The sentence tells the three blocked cases apart.
        let both = PickyGithubPopoverPresentation.mergeLine(F.summary(reviewDecision: .changesRequested, ci: failing, mergeState: .blocked))?.text
        let changesOnly = PickyGithubPopoverPresentation.mergeLine(F.summary(reviewDecision: .changesRequested, mergeState: .blocked))?.text
        let ciOnly = PickyGithubPopoverPresentation.mergeLine(F.summary(ci: failing, mergeState: .blocked))?.text
        #expect(Set([both, changesOnly, ciOnly]).count == 3)
        #expect(tone(F.summary(mergeState: .unknown)) == nil)
    }

    @Test func aMergedPullRequestHasNoReviewCIOrMergeSections() {
        let presentation = popover(F.summary(state: .merged, reviewDecision: .approved, ci: F.ci(.passing, total: 3, passed: 3), mergeState: .clean))
        #expect(!presentation.showsPullRequestSections)
        #expect(presentation.mergeArea == .none && presentation.mergeLine == nil && presentation.ci == nil && presentation.reviewers.isEmpty)
    }

    // MARK: Action state

    @Test func whileAnActionRunsThePopoverSaysSoAndAFailureShowsGhsMessage() {
        let summary = F.summary(mergeState: .clean)
        #expect(popover(summary, action: .working(.merge, login: nil)).working != nil)
        #expect(popover(summary).working == nil)
        let failed = popover(summary, action: .failed(.merge, message: "Pull request is not mergeable: the base branch policy prohibits the merge."))
        #expect(failed.failure?.detail == "Pull request is not mergeable: the base branch policy prohibits the merge.")
    }

    @Test func aCIRowIsOneSpokenLineWithItsStateAndNameAndSaysWhenItOpensAPage() {
        let summary = F.summary(unresolved: 0, ci: F.ci(.failing, total: 3, passed: 1, failing: 1, running: 1))
        let detail = F.detail(sessionID: "s", for: summary, ciJobs: [
            PickyGithubCIJob(name: "lint", state: .failing, url: URL(string: "https://github.com/creatrip/api/actions/runs/1")),
            PickyGithubCIJob(name: "e2e", state: .running, url: nil),
        ], passedCount: 1)
        let rows = popover(summary, detail: detail).ci?.rows ?? []
        #expect(rows.map(\.kind) == [.failing, .running, .passed])
        #expect(rows[0].accessibilityLabel.contains("lint") && rows[0].accessibilityLabel.contains(L10n.t("hud.github.pr.ci.failing")))
        #expect(rows[1].accessibilityLabel.contains("e2e") && rows[1].accessibilityLabel.contains(L10n.t("hud.github.pr.ci.running")))
        #expect(rows[0].accessibilityHint == L10n.t("hud.github.pr.footer.openOnGitHub") && rows[1].accessibilityHint == nil)
        // An external CI service's page is "a link", not GitHub.
        let external = PickyGithubPopoverPresentation.CIRow(kind: .failing, title: "build", url: URL(string: "https://ci.example.com/build/9"))
        #expect(external.accessibilityHint == L10n.t("hud.github.pr.ci.row.openLink"))
        #expect(rows[2].accessibilityLabel == rows[2].title)
    }

    @Test func aMovedHeadGetsTheTextTheUserCanActOnAndAMissingReasonSaysSo() {
        let moved = PickyGithubPopoverPresentation.failureDetail("Head branch was modified. Review the changes and try the merge again.")
        #expect(moved == L10n.t("hud.github.pr.failed.headMoved"))
        #expect(PickyGithubPopoverPresentation.failureDetail(nil) == L10n.t("hud.github.pr.failed.unknown"))
        #expect(PickyGithubPopoverPresentation.failureDetail("  ") == L10n.t("hud.github.pr.failed.unknown"))
    }

    // MARK: Reviews

    @Test func aReviewerWhoReviewedBeforeTheHeadMovedCanBeAskedAgainUntilAskedOrAsking() {
        let summary = F.summary(
            reviewers: [F.reviewer("kim", .approved, stale: true), F.reviewer("lee", .changesRequested, stale: true), F.reviewer("choi", .commented)],
            requestedReviewers: ["park"]
        )
        let rows = popover(summary, requestedAgain: ["lee"]).reviewers
        #expect(rows.map(\.login) == ["kim", "lee", "choi", "park"])
        #expect(rows.map(\.request) == [.canRequestAgain, .requestedNow, .none, .requested])
        #expect(rows[0].notesNewCommits && !rows[2].notesNewCommits)
        // While the request runs, only that reviewer's row waits.
        let sending = popover(summary, action: .working(.addReviewer, login: "kim")).reviewers
        #expect(sending.map(\.request) == [.sending, .canRequestAgain, .none, .requested])
    }

    @Test func aReviewerAlreadyAskedAgainIsNotOfferedTheButton() {
        let summary = F.summary(reviewers: [F.reviewer("kim", .approved, stale: true)], requestedReviewers: ["kim"])
        #expect(popover(summary).reviewers.map(\.request) == [.requested])
    }

    // MARK: Threads and CI

    @Test func threadRowsComeFromTheDetailAndMoreIsCountedFromIt() {
        let summary = F.summary(unresolved: 5, threadsTotal: 9, ci: F.ci(.failing, total: 12, passed: 10, failing: 1, running: 1))
        // Before the Host answers there is a count and no rows.
        let before = popover(summary)
        #expect(before.threads?.unresolved == 5 && before.threads?.total == 9 && before.threads?.rows.isEmpty == true && before.threads?.moreCount == 0)
        // Placeholders stand where the rows will be: as many threads as the list shows (3 at most), and the failing and running jobs.
        #expect(before.threads?.placeholderCount == 3)
        #expect(before.ci?.placeholderCount == 2)

        let detail = F.detail(
            sessionID: "s", for: summary,
            threads: [
                F.thread("src/a.ts", line: 4, author: "lee", preview: "p1", replies: 1),
                F.thread("src/b.ts", line: nil, author: "lee", preview: "p2", outdated: true),
            ],
            moreThreads: 3,
            ciJobs: [PickyGithubCIJob(name: "lint", state: .failing, url: URL(string: "https://github.com/x/y/actions/runs/1")), PickyGithubCIJob(name: "e2e", state: .running, url: nil)],
            passedCount: 10
        )
        let after = popover(summary, detail: detail)
        #expect(after.threads?.rows.map(\.location) == ["src/a.ts:4", "src/b.ts"])
        #expect(after.threads?.rows.map(\.isOutdated) == [false, true])
        #expect(after.threads?.moreCount == 3)
        #expect(after.ci?.rows.map(\.kind) == [.failing, .running, .passed])
        #expect(after.ci?.rows.first?.url != nil)
        #expect(after.ci?.state == .failing)
        #expect(after.threads?.placeholderCount == 0 && after.ci?.placeholderCount == 0)
    }

    @Test func theChecklistOpensOnlyWhatSomeoneHasToFix() {
        let failing = F.summary(reviewDecision: .changesRequested, unresolved: 2, threadsTotal: 2, ci: F.ci(.failing, total: 3, passed: 2, failing: 1))
        #expect(popover(failing).defaultExpandedRows == [.threads, .ci])
        // Waiting for a review with CI still running: every row is one line.
        let waiting = F.summary(reviewDecision: .reviewRequired, requestedReviewers: ["park-qa"], ci: F.ci(.running, total: 3, passed: 2, running: 1))
        #expect(popover(waiting).defaultExpandedRows.isEmpty)
    }

    @Test func aThreadOrJobLinkThatIsNotAPlainWebAddressIsNotShownAsALink() {
        let summary = F.summary(unresolved: 2, threadsTotal: 2, ci: F.ci(.failing, total: 3, passed: 1, failing: 2, running: 0))
        let odd = PickyGithubThread(path: "a.ts", line: 1, author: "lee", preview: "p", replyCount: 0, url: URL(string: "javascript:alert(1)"), isOutdated: false)
        let detail = F.detail(
            sessionID: "s", for: summary,
            threads: [odd, F.thread("b.ts", line: 2, author: "lee", preview: "q")],
            ciJobs: [
                PickyGithubCIJob(name: "external", state: .failing, url: URL(string: "https://ci.example.com/build/9")),
                PickyGithubCIJob(name: "plain-http", state: .failing, url: URL(string: "http://ci.example.com/build/9")),
                PickyGithubCIJob(name: "file", state: .failing, url: URL(string: "file:///etc/passwd")),
            ]
        )
        let shown = popover(summary, detail: detail)
        #expect(shown.threads?.rows.map { $0.url?.absoluteString } == [nil, "https://github.com/creatrip/api/pull/812#discussion_r1"])
        #expect(shown.ci?.rows.prefix(3).map { $0.url?.absoluteString } == ["https://ci.example.com/build/9", nil, nil])
    }

    @Test func aMergeQuestionStandsOnlyWhileTheCommitItShowedIsStillTheHead() {
        let opened = "9fceb02d0ae598e95dc970b74767f19372d61af8"
        #expect(PickyGithubPopoverPresentation.mergeQuestion(pinnedHead: opened, currentHead: opened) == .ask)
        #expect(PickyGithubPopoverPresentation.mergeQuestion(pinnedHead: opened, currentHead: "0123456789abcdef0123456789abcdef01234567") == .newCommits)
    }

    @Test func noThreadSectionWithoutUnresolvedThreadsAndNoCISectionWithoutCI() {
        let presentation = popover(F.summary(unresolved: 0, threadsTotal: 4))
        #expect(presentation.threads == nil && presentation.ci == nil)
    }

    // MARK: Auto-management

    @Test func theAutoSwitchLocksWhenTheCardsSwitchIsOffOrThePullRequestIsFinished() {
        #expect(popover(F.summary(autoManage: true), watching: false).follow.lock == .watchingOff)
        #expect(popover(F.summary(), watching: true).follow.lock == nil)
        let until = F.now.addingTimeInterval(14 * 86_400)
        #expect(popover(F.summary(state: .merged, followUntil: until)).follow.lock == .finished(until: until, merged: true))
        #expect(popover(F.summary(state: .closed)).follow.lock == .finished(until: nil, merged: false))
    }

    @Test func theStylesAreListedWithTheDefaultMarkedAndThePullRequestsOwnChosen() {
        let styles = [
            PickyGithubResponseStyle(id: "ask", name: "물어보고 대응", instruction: "리뷰를 읽고\n물어보세요.", builtIn: .ask, isDefault: true),
            PickyGithubResponseStyle(id: "style-ci", name: "CI만 고치기", instruction: "CI를 고치세요.", builtIn: nil, isDefault: false),
        ]
        let presentation = popover(F.summary(autoManage: true, responseStyleId: "style-ci", responseStyleName: "CI만 고치기"), styles: styles)
        #expect(presentation.styleChoices.map(\.id) == ["ask", "style-ci"])
        #expect(presentation.styleChoices.map(\.isDefault) == [true, false])
        #expect(presentation.chosenStyle.id == "style-ci" && presentation.chosenStyle.instruction == "CI를 고치세요.")
        // The one-line preview under the picker never breaks the line.
        #expect(presentation.styleChoices[0].preview == "리뷰를 읽고 물어보세요.")
    }

    @Test func beforeTheHostSendsItsListThePullRequestsOwnStyleStillHasAName() {
        let presentation = popover(F.summary(responseStyleId: "act", responseStyleName: "알아서 대응"))
        #expect(presentation.styleChoices.count == 1)
        #expect(presentation.chosenStyle.id == "act" && presentation.chosenStyle.name == "알아서 대응" && presentation.chosenStyle.preview.isEmpty)
    }

    @Test func theNoteOfThePullRequestIsWhatTheFieldStartsWith() {
        #expect(popover(F.summary(autoManage: true, note: "e2e도 돌려줘")).follow.note == "e2e도 돌려줘")
        #expect(popover(F.summary(autoManage: true)).follow.note.isEmpty)
    }

    /// The note rides on every hand-off of the PR, by hand too: it is offered while the PR is open and following is on, whatever the
    /// auto switch says. The style picker is only for auto-management. A merged or closed PR, and a card switch that is off, offer neither.
    @Test func theNoteIsOfferedWheneverThePullRequestIsOpenAndFollowedButTheStylePickerOnlyWhileAutoManagementRuns() {
        let off = popover(F.summary(autoManage: false, note: "e2e도 돌려줘")).follow
        #expect(off.offersNote && !off.offersStyle && off.note == "e2e도 돌려줘")
        let on = popover(F.summary(autoManage: true)).follow
        #expect(on.offersNote && on.offersStyle)
        #expect(!popover(F.summary(state: .merged)).follow.offersNote)
        #expect(!popover(F.summary(state: .closed, autoManage: true)).follow.offersStyle)
        #expect(!popover(F.summary(autoManage: true), watching: false).follow.offersNote)
    }

    @Test func aRefusalOfTheSectionsLastChangeBecomesItsFailureLine() {
        #expect(popover(F.summary(autoManage: true)).follow.failure == nil)
        let refused = PickyGithubPopoverPresentation.make(F.summary(autoManage: true), inputs: .init(autoManageFailure: "  There is no response style gone.\n"))
        #expect(refused.follow.failure == .init(detail: "There is no response style gone."))
        // Empty means the Host gave no words: the line is still there.
        #expect(PickyGithubPopoverPresentation.make(F.summary(), inputs: .init(autoManageFailure: "")).follow.failure == .init(detail: ""))
    }

    @Test func thePauseShowsOnlyWhereAutoManagementWasOn() {
        #expect(popover(F.summary(autoManage: true, autoManagePaused: true)).follow.isPaused)
        #expect(!popover(F.summary(autoManage: false, autoManagePaused: true)).follow.isPaused)
    }

    // MARK: Hub card rows

    @Test func aPullRequestTheAccountCannotSeeSaysSoOnItsHubRowAndANewActivityIsSpokenToo() {
        let hidden = PickyHubGithubFollowedRow.status(F.summary(reviewDecision: .approved, activity: F.activity(), unreadable: true), hasUnreadActivity: false)
        #expect(hidden.symbol == "eye.slash" && hidden.tone == .warning)
        #expect(hidden != PickyHubGithubFollowedRow.status(F.summary(reviewDecision: .approved), hasUnreadActivity: false))

        let summary = F.summary(activity: F.activity())
        let unread = PickyHubGithubFollowedRow.make(.init(sessionID: "s", summary: summary, hasUnreadActivity: true), pickleTitle: "결제 Pickle")
        let quiet = PickyHubGithubFollowedRow.make(.init(sessionID: "s", summary: summary, hasUnreadActivity: false), pickleTitle: "결제 Pickle")
        #expect(unread.accessibilityLabel.hasSuffix(L10n.t("hud.github.pr.activity.new")))
        #expect(!quiet.accessibilityLabel.contains(L10n.t("hud.github.pr.activity.new")))
    }

    @Test func aFollowedRowSaysWhatNeedsTheUserFirst() {
        func text(_ summary: PickyGithubPullRequestSummary, unread: Bool = false) -> PickyHubGithubFollowedRow.Status {
            PickyHubGithubFollowedRow.status(summary, hasUnreadActivity: unread)
        }
        let failing = F.ci(.failing, total: 3, passed: 2, failing: 1)
        #expect(text(F.summary(state: .merged)).symbol == "arrow.triangle.merge")
        // New activity outranks the steady state.
        #expect(text(F.summary(reviewDecision: .approved, activity: F.activity(.review, reviews: 2)), unread: true).symbol == "text.bubble")
        #expect(text(F.summary(activity: F.activity(.ci, ciFailures: 1)), unread: true).tone == .warning)
        #expect(text(F.summary(ci: failing)).tone == .warning)
        #expect(text(F.summary(reviewDecision: .changesRequested)).tone == .warning)
        #expect(text(F.summary(reviewDecision: .approved)).tone == .success)
        #expect(text(F.summary(isDraft: true)).symbol == "pencil.circle")
        // Without the card's switch no activity is claimed, whatever the summary still carries.
        #expect(text(F.summary(reviewDecision: .approved, activity: F.activity()), unread: false).tone == .success)
    }
}
