//
//  PickyGithubPullRequestStoreTests.swift
//  PickyTests
//
//  How the app's store follows the Host's pull request picture and sends the popover's commands: the picture each Pickle shows,
//  what a delta and a full picture replace, the commands each button sends, an action that works, fails, or is refused, and the
//  one place the browser opens.
//

import Combine
import Foundation
import Testing
@testable import Picky

private typealias F = PickyGithubFixtures

@MainActor
struct PickyGithubPullRequestStoreTests {
    private final class Recorder {
        var sent: [PickyCommandEnvelope] = []
        var logs: [String] = []
        var opened: [URL] = []
        var integrationsOpened = 0
        var failSend = false
    }

    private func makeStore(_ recorder: Recorder) -> PickyGithubPullRequestStore {
        PickyGithubPullRequestStore(environment: .init(
            send: { command in
                if recorder.failSend { throw CocoaError(.fileWriteUnknown) }
                recorder.sent.append(command)
            },
            log: { recorder.logs.append($0) },
            openURL: { recorder.opened.append($0) },
            openIntegrations: { recorder.integrationsOpened += 1 }
        ))
    }

    private func unlinked(_ number: Int) -> PickyGithubUnlinkedPullRequest {
        .init(repo: "orbitlab/api", number: number, url: URL(string: "https://github.com/orbitlab/api/pull/\(number)")!, title: "t")
    }

    // MARK: The picture

    @Test func eachPickleShowsItsOwnPullRequestAndWhatItUnlinked() {
        let store = makeStore(Recorder())
        let first = F.summary(number: 812), second = F.summary(number: 790)
        store.apply(F.update([("a", [first], [unlinked(44)]), ("b", [second], [])]))
        #expect(store.model(for: "a").primary == first)
        #expect(store.model(for: "a").unlinked.map(\.number) == [44])
        #expect(store.model(for: "b").primary == second)
        #expect(store.model(for: "nobody").primary == nil)
    }

    @Test func aDeltaReplacesOnlyTheSessionsItNamesAndAFullPictureReplacesAll() {
        let store = makeStore(Recorder())
        store.apply(F.update(revision: 1, [("a", [F.summary(number: 1)], []), ("b", [F.summary(number: 2)], [])]))

        store.apply(F.update(revision: 2, full: false, [("a", [F.summary(number: 3)], [])]))
        #expect(store.model(for: "a").primary?.number == 3)
        #expect(store.model(for: "b").primary?.number == 2)

        // An empty entry tells the client to drop what it had for that session.
        store.apply(F.update(revision: 3, full: false, [("a", [], [unlinked(3)])]))
        #expect(store.model(for: "a").primary == nil && store.model(for: "a").unlinked.map(\.number) == [3])

        // A full picture that does not name a session means it follows nothing now.
        store.apply(F.update(revision: 4, full: true, [("c", [F.summary(number: 9)], [])]))
        #expect(store.model(for: "b").primary == nil)
        #expect(store.model(for: "c").primary?.number == 9)
    }

    @Test func anOlderPictureDoesNotReplaceANewerOneAndARestartedHostCountsAgain() {
        let store = makeStore(Recorder())
        store.apply(F.update(revision: 5, [("a", [F.summary(number: 5)], [])]))
        store.apply(F.update(revision: 4, full: false, [("a", [F.summary(number: 4)], [])]))
        #expect(store.model(for: "a").primary?.number == 5)

        store.disconnected()
        store.apply(F.update(revision: 1, [("a", [F.summary(number: 1)], [])]))
        #expect(store.model(for: "a").primary?.number == 1)
    }

    @Test func theCardsSwitchTurnsTheUnreadDotOffEverywhere() {
        let store = makeStore(Recorder())
        store.apply(F.update(watching: true, [("a", [F.summary(activity: F.activity())], [])]))
        #expect(store.model(for: "a").hasUnreadActivity)
        store.apply(F.update(revision: 2, full: false, watching: false, []))
        #expect(!store.model(for: "a").hasUnreadActivity)
        // A Pickle seen only after the switch went off starts with it off.
        #expect(!store.model(for: "later").hasUnreadActivity)
    }

    @Test func openingThePopoverTurnsTheDotOffUntilAnotherActivityArrives() {
        let store = makeStore(Recorder())
        let first = F.summary(activity: F.activity())
        store.apply(F.update(revision: 1, [("a", [first], [])]))
        store.popoverOpened(sessionID: "a", summary: first)
        store.popoverClosed(sessionID: "a")
        #expect(!store.model(for: "a").hasUnreadActivity)
        #expect(!PickyGithubChipPresentation.make(first, watching: true, activitySeen: store.model(for: "a").isActivitySeen(first)).hasUnreadActivity)

        let next = F.summary(activity: F.activity(.comment, at: F.now))
        store.apply(F.update(revision: 2, [("a", [next], [])]))
        #expect(store.model(for: "a").hasUnreadActivity)

        // One that arrives while the popover is open is seen as it comes.
        store.popoverOpened(sessionID: "a", summary: next)
        let third = F.summary(activity: F.activity(.comment, at: F.now.addingTimeInterval(60)))
        store.apply(F.update(revision: 3, [("a", [third], [])]))
        #expect(!store.model(for: "a").hasUnreadActivity)
    }

    @Test func theDetailIsKeptOnlyForThePullRequestTheSessionShows() {
        let store = makeStore(Recorder())
        let summary = F.summary(unresolved: 2, threadsTotal: 2)
        store.apply(F.update([("a", [summary], [])]))
        let detail = F.detail(sessionID: "a", for: summary, threads: [F.thread("x.ts", line: 1, author: "lee", preview: "p")])
        store.apply(detail)
        #expect(store.model(for: "a").detail == detail)

        store.apply(F.detail(sessionID: "a", for: F.summary(number: 999)))
        #expect(store.model(for: "a").detail == detail)

        // The pull request left the Pickle: its detail goes with it.
        store.apply(F.update(revision: 2, full: false, [("a", [], [unlinked(812)])]))
        #expect(store.model(for: "a").detail == nil)
    }

    // MARK: Telling the Host which Pickles are shown

    @Test func theShownSessionsAreSentOnceInOrderAndAgainAfterAReconnect() async {
        let recorder = Recorder()
        let store = makeStore(recorder)
        store.track(sessionIDs: ["b", "a", "b"])
        store.track(sessionIDs: ["a", "b"])
        await store.settleForTesting()
        #expect(recorder.sent.map(\.type) == [.githubTrackSessions])
        #expect(recorder.sent.first?.sessionIds == ["a", "b"])

        store.track(sessionIDs: ["a"])
        store.connected()
        await store.settleForTesting()
        #expect(recorder.sent.compactMap(\.sessionIds) == [["a", "b"], ["a"], ["a"]])
    }

    @Test func showingOrRevisitingAVisibleCardChecksItsBadgeWithoutReadingActivity() async {
        let recorder = Recorder()
        let store = makeStore(recorder)
        let panels = PickyHUDActualPanelVisibilityStore()
        panels.onConversationShown = { store.refreshBadge(sessionID: $0) }
        store.track(sessionIDs: ["a", "b"])
        store.apply(F.update([("a", [F.summary(activity: F.activity())], [])]))
        panels.setOpenedSession("a", for: 1)
        panels.revisitVisibleConversations() // ordered out
        panels.setVisible(true, for: 1)
        panels.setVisible(false, for: 1)
        panels.setVisible(true, for: 1)
        panels.revisitVisibleConversations()
        panels.setOpenedSession("b", for: 1) // no PR
        panels.setOpenedSession("a", for: 1)
        await store.settleForTesting()
        #expect(recorder.sent.compactMap(\.sessionId) == ["a", "a", "a", "a"])
        #expect(recorder.sent.allSatisfy { $0.type == .githubTrackSessions && $0.sessionIds == ["a", "b"] })
        #expect(store.model(for: "a").hasUnreadActivity)
    }

    @Test func anOpenPopoverTellsTheHostToReadItFastAndClosingStopsIt() async {
        let recorder = Recorder()
        let store = makeStore(recorder)
        let summary = F.summary()
        store.popoverOpened(sessionID: "a", summary: summary)
        store.popoverClosed(sessionID: "a")
        store.popoverClosed(sessionID: "a") // closing twice says nothing more
        await store.settleForTesting()
        #expect(recorder.sent.map(\.type) == [.githubPullRequestDetail, .githubPullRequestDetail])
        #expect(recorder.sent.map(\.open) == [true, false])
        #expect(recorder.sent.allSatisfy { $0.repo == "orbitlab/api" && $0.number == 812 && $0.sessionId == "a" })
    }

    // MARK: Buttons

    @Test func handingOverAutoManageAndRelinkSendTheirCommandsForThatPullRequest() async {
        let recorder = Recorder()
        let store = makeStore(recorder)
        let summary = F.summary(activity: F.activity())
        store.handOff(sessionID: "a", summary: summary)
        store.setAutoManage(sessionID: "a", summary: summary, on: true)
        store.setAutoManage(sessionID: "a", summary: summary, on: false)
        store.relink(sessionID: "a", repo: "orbitlab/api", number: 44)
        await store.settleForTesting()
        #expect(recorder.sent.map(\.type) == [.githubHandOff, .githubSetAutoManage, .githubSetAutoManage, .githubRelink])
        #expect(recorder.sent[1].on == true && recorder.sent[1].styleId == nil && recorder.sent[1].note == nil)
        #expect(recorder.sent[2].on == false)
        #expect(recorder.sent[3].number == 44)
    }

    /// A style or a note changes on its own: the switch is not part of the message, so a PR the safety net paused stays paused and its
    /// day's count is kept. Only the switch, or "다시 시작", says `on`. The note goes whatever the switch says.
    @Test func aStyleOrNoteChangeSendsNoSwitchSoItNeverRestartsAPausedPullRequest() async {
        let recorder = Recorder()
        let store = makeStore(recorder)
        let summary = F.summary(activity: F.activity())
        store.setAutoManage(sessionID: "a", summary: summary, styleID: "act")
        store.setAutoManage(sessionID: "a", summary: summary, note: "e2e too")
        store.setAutoManage(sessionID: "a", summary: summary, note: "")
        store.setAutoManage(sessionID: "a", summary: summary, on: true)
        await store.settleForTesting()
        #expect(recorder.sent.map(\.on) == [nil, nil, nil, true])
        #expect(recorder.sent[0].styleId == "act" && recorder.sent[0].note == nil)
        #expect(recorder.sent[1].styleId == nil && recorder.sent[1].note == "e2e too")
        // An empty note is sent as such: it clears the note.
        #expect(recorder.sent[2].note == "")
    }

    @Test func aRefusedAutoManageChangeIsKeptForThePopoverUntilTheNextTryOrTheNextOpening() async {
        let recorder = Recorder()
        let store = makeStore(recorder)
        let summary = F.summary(activity: F.activity())
        store.apply(F.update([("a", [summary], [])]))

        store.setAutoManage(sessionID: "a", summary: summary, styleID: "gone")
        await store.settleForTesting()
        #expect(store.handleError(commandID: recorder.sent[0].id, message: "There is no response style gone.") == true)
        #expect(store.model(for: "a").autoManageFailure == "There is no response style gone.")
        // The section shows one line for it, the Host's words beside it.
        let shown = PickyGithubPopoverPresentation.make(summary, inputs: store.model(for: "a").popoverInputs)
        #expect(shown.follow.failure == .init(detail: "There is no response style gone."))

        // The next try starts clean, and the Host taking it leaves nothing to show.
        store.setAutoManage(sessionID: "a", summary: summary, styleID: "act")
        #expect(store.model(for: "a").autoManageFailure == nil)
        await store.settleForTesting()
        store.settle(commandID: recorder.sent[1].id)
        #expect(store.handleError(commandID: recorder.sent[1].id, message: "late") == true)
        #expect(store.model(for: "a").autoManageFailure == nil)

        // Opening the popover again forgets an old refusal.
        store.setAutoManage(sessionID: "a", summary: summary, note: "x")
        await store.settleForTesting()
        _ = store.handleError(commandID: recorder.sent[2].id, message: "no")
        store.popoverOpened(sessionID: "a", summary: summary)
        #expect(store.model(for: "a").autoManageFailure == nil)
    }

    @Test func aHandOffNamesTheStyleOrCarriesAOneOffInstructionAndNeverBoth() async {
        let recorder = Recorder()
        let store = makeStore(recorder)
        let summary = F.summary(activity: F.activity())
        store.handOff(sessionID: "a", summary: summary)
        store.handOff(sessionID: "a", summary: summary, styleID: "style-ci")
        store.handOff(sessionID: "a", summary: summary, styleID: "style-ci", instruction: "이번만 e2e까지 돌려 줘")
        await store.settleForTesting()
        // Neither: the Host uses the PR's own style, or the default one.
        #expect(recorder.sent[0].styleId == nil && recorder.sent[0].instruction == nil)
        #expect(recorder.sent[1].styleId == "style-ci" && recorder.sent[1].instruction == nil)
        // The user's own words replace any style: the Host refuses a message that names both.
        #expect(recorder.sent[2].styleId == nil && recorder.sent[2].instruction == "이번만 e2e까지 돌려 줘")
    }

    @Test func theStyleEditorOfThePopoverOpensIntegrationsWithThatStyleWaiting() {
        let recorder = Recorder()
        let store = makeStore(recorder)
        store.editStyle(styleID: "act")
        #expect(recorder.integrationsOpened == 1)
        #expect(store.styles.takeEditorRequest() == .style(id: "act"))
    }

    @Test func aRefusedHandOffKeepsTheHostsWordsUntilTheNextTryAndAnAckClearsTheWait() async {
        let recorder = Recorder()
        let store = makeStore(recorder)
        let summary = F.summary(activity: F.activity())
        store.apply(F.update([("a", [summary], [])]))

        store.handOff(sessionID: "a", summary: summary)
        await store.settleForTesting()
        let refused = recorder.sent[0].id
        #expect(store.handleError(commandID: refused, message: "The Pickle could not be reached: timed out.") == true)
        #expect(store.model(for: "a").handOffFailure == "The Pickle could not be reached: timed out.")
        // The model feeds the popover: its box shows the Host's words.
        #expect(PickyGithubPopoverPresentation.make(summary, inputs: store.model(for: "a").popoverInputs).event?.handOffFailure?.detail == "The Pickle could not be reached: timed out.")

        // Another try starts clean; the Host taking it means nothing is left to show.
        store.handOff(sessionID: "a", summary: summary)
        #expect(store.model(for: "a").handOffFailure == nil)
        await store.settleForTesting()
        store.settle(commandID: recorder.sent[1].id)
        #expect(store.handleError(commandID: recorder.sent[1].id, message: "late") == true)
        #expect(store.model(for: "a").handOffFailure == nil)
    }

    @Test func aHandOffThatCouldNotBeSentFailsWithoutAReason() async {
        let recorder = Recorder()
        recorder.failSend = true
        let store = makeStore(recorder)
        let summary = F.summary(activity: F.activity())
        store.handOff(sessionID: "a", summary: summary)
        await store.settleForTesting()
        for _ in 0..<100 where store.model(for: "a").handOffFailure == nil {
            try? await Task.sleep(for: .milliseconds(10))
        }
        #expect(store.model(for: "a").handOffFailure == "")
    }

    @Test func aRefusedRelinkIsKeptForThatPullRequestsRowUntilItIsLinkedOrTriedAgain() async {
        let recorder = Recorder()
        let store = makeStore(recorder)
        store.apply(F.update([("a", [], [unlinked(44), unlinked(45)])]))

        store.relink(sessionID: "a", repo: "orbitlab/api", number: 44)
        await store.settleForTesting()
        #expect(store.handleError(commandID: recorder.sent[0].id, message: "GitHub is not connected.") == true)
        #expect(store.model(for: "a").relinkFailures == ["orbitlab/api#44": "GitHub is not connected."])

        store.relink(sessionID: "a", repo: "orbitlab/api", number: 44)
        #expect(store.model(for: "a").relinkFailures.isEmpty)
        await store.settleForTesting()
        #expect(store.handleError(commandID: recorder.sent[1].id, message: "again") == true)
        // The Host linked it after all: the row is gone from the unlinked list, and its failure goes with it.
        store.apply(F.update(revision: 2, full: false, [("a", [F.summary(repo: "orbitlab/api", number: 44)], [unlinked(45)])]))
        #expect(store.model(for: "a").relinkFailures.isEmpty)
    }

    @Test func aRefusedUndoFromTheToastComesBackAsAToastWithTheHostsReasonAndNotAsARowNote() async {
        let recorder = Recorder()
        let store = makeStore(recorder)
        store.apply(F.update([("a", [], [unlinked(44)])]))
        var notices: [PickyGithubPullRequestStore.RelinkFailureNotice] = []
        let subscription = store.relinkFailureNotices.sink { notices.append($0) }

        store.relink(sessionID: "a", repo: "orbitlab/api", number: 44, reportsInToast: true)
        await store.settleForTesting()
        #expect(store.handleError(commandID: recorder.sent[0].id, message: "GitHub is not connected.") == true)
        #expect(notices == [.init(sessionID: "a", number: 44, reason: "GitHub is not connected.")])
        #expect(store.model(for: "a").relinkFailures.isEmpty)

        // The details row's own button keeps saying it under the row, with no toast.
        store.relink(sessionID: "a", repo: "orbitlab/api", number: 44)
        await store.settleForTesting()
        #expect(store.handleError(commandID: recorder.sent[1].id, message: "again") == true)
        #expect(notices.count == 1)
        #expect(store.model(for: "a").relinkFailures == ["orbitlab/api#44": "again"])
        subscription.cancel()
    }

    @Test func aReviewerAskedAgainStopsShowingAsAskedOnceTheRequestOrTheOldReviewIsGone() async {
        let recorder = Recorder()
        let store = makeStore(recorder)
        let stale = F.summary(reviewers: [F.reviewer("kim", .approved, stale: true), F.reviewer("lee", .changesRequested, stale: true)], requestedReviewers: ["kim", "lee"])
        store.apply(F.update([("a", [stale], [])]))
        for login in ["kim", "lee"] {
            store.run(sessionID: "a", summary: stale, kind: .addReviewer, login: login)
            await store.settleForTesting()
            store.apply(PickyGithubActionResult(commandId: recorder.sent.last!.id, sessionId: "a", repo: stale.repo, number: 812, kind: .addReviewer, ok: true, message: nil))
        }
        #expect(store.model(for: "a").requestedAgain == ["kim", "lee"])

        // The same picture again keeps both; kim reviewed the new head, lee's request was taken back.
        store.apply(F.update(revision: 2, full: false, [("a", [stale], [])]))
        #expect(store.model(for: "a").requestedAgain == ["kim", "lee"])
        let moved = F.summary(reviewers: [F.reviewer("kim", .approved), F.reviewer("lee", .changesRequested, stale: true)], requestedReviewers: ["kim"])
        store.apply(F.update(revision: 3, full: false, [("a", [moved], [])]))
        #expect(store.model(for: "a").requestedAgain == [])
    }

    @Test func unlinkingSendsTheCommandAnnouncesTheUndoAndClosesAnOpenPopover() async {
        let recorder = Recorder()
        let store = makeStore(recorder)
        var notices: [PickyGithubPullRequestStore.UnlinkNotice] = []
        let subscription = store.unlinkNotices.sink { notices.append($0) }
        let summary = F.summary()
        store.popoverOpened(sessionID: "a", summary: summary)
        store.unlink(sessionID: "a", summary: summary)
        await store.settleForTesting()
        #expect(recorder.sent.map(\.type) == [.githubPullRequestDetail, .githubPullRequestDetail, .githubUnlink])
        #expect(recorder.sent[1].open == false)
        #expect(notices == [.init(sessionID: "a", repo: "orbitlab/api", number: 812)])
        subscription.cancel()
    }

    @Test func openingOnGithubClearsNewActivityOnlyWhenThereIsSome() async {
        let recorder = Recorder()
        let store = makeStore(recorder)
        let withActivity = F.summary(activity: F.activity())
        let quiet = F.summary(number: 7)
        store.openOnGitHub(sessionID: "a", summary: withActivity)
        store.openOnGitHub(sessionID: "a", summary: quiet)
        store.open(URL(string: "https://github.com/orbitlab/api/pull/812#discussion_r1")!)
        await store.settleForTesting()
        #expect(recorder.sent.map(\.type) == [.githubDismissActivity])
        #expect(recorder.opened.map(\.absoluteString) == [
            "https://github.com/orbitlab/api/pull/812", "https://github.com/orbitlab/api/pull/7",
            "https://github.com/orbitlab/api/pull/812#discussion_r1",
        ])
    }

    @Test func onlyAnHttpsPageFromGithubOpensAndACIJobMayBeOnAnotherHost() async {
        let recorder = Recorder()
        let store = makeStore(recorder)
        for refused in ["javascript:alert(1)", "http://github.com/orbitlab/api", "https://github.com.evil.example/orbitlab/api", "https://github.com@evil.example/x", "file:///etc/passwd", "https://ci.example.com/build/9"] {
            store.open(URL(string: refused)!)
        }
        store.open(URL(string: "https://gist.github.com/orbitlab/1")!)
        for refused in ["file:///etc/passwd", "http://ci.example.com/build/9", "https://github.com@evil.example/x", "ftp://ci.example.com/1"] {
            store.open(URL(string: refused)!, as: .ciJob)
        }
        store.open(URL(string: "https://ci.example.com/build/9")!, as: .ciJob)
        #expect(recorder.opened.map(\.absoluteString) == ["https://gist.github.com/orbitlab/1", "https://ci.example.com/build/9"])

        // A pull request whose address is not GitHub's opens nothing, and its new activity stays for the user to see.
        let odd = F.summary(url: URL(string: "https://evil.example/orbitlab/api/pull/812")!, activity: F.activity())
        store.openOnGitHub(sessionID: "a", summary: odd)
        await store.settleForTesting()
        #expect(recorder.sent.isEmpty)
        #expect(recorder.opened.count == 2)
    }

    @Test func aMergeSendsTheCommitTheUserConfirmedEvenWhenTheSummaryMovedOn() async throws {
        let recorder = Recorder()
        let store = makeStore(recorder)
        let confirmed = F.summary(headSha: "1111111111111111111111111111111111111111", mergeState: .clean)
        let moved = F.summary(headSha: "2222222222222222222222222222222222222222", mergeState: .clean)
        store.apply(F.update([("a", [moved], [])]))

        store.run(sessionID: "a", summary: moved, kind: .merge, method: .squash, headSha: confirmed.headSha, deleteBranch: false)
        await store.settleForTesting()
        let merge = try #require(recorder.sent.first)
        #expect(merge.headSha == confirmed.headSha)

        let id = merge.id
        store.apply(PickyGithubActionResult(commandId: id, sessionId: "a", repo: moved.repo, number: 812, kind: .merge, ok: false, message: nil))
        store.run(sessionID: "a", summary: moved, kind: .enableAutoMerge, method: .squash, headSha: confirmed.headSha)
        await store.settleForTesting()
        #expect(recorder.sent.last?.kind == .enableAutoMerge && recorder.sent.last?.headSha == confirmed.headSha)
    }

    @Test func aFullPictureForgetsAPickleThatFollowsNothingUnlessItIsShownOrBusy() {
        let store = makeStore(Recorder())
        store.apply(F.update(revision: 1, [("gone", [F.summary(number: 1)], []), ("shown", [F.summary(number: 2)], []), ("kept", [F.summary(number: 3)], [])]))
        store.track(sessionIDs: ["shown"])
        store.popoverOpened(sessionID: "kept", summary: F.summary(number: 3))
        let gone = store.model(for: "gone"), shown = store.model(for: "shown"), kept = store.model(for: "kept")

        store.apply(F.update(revision: 2, full: true, [("other", [F.summary(number: 9)], [])]))
        // What the Host no longer names is empty everywhere; only the unshown, idle one's model is released.
        #expect(store.model(for: "gone") !== gone)
        #expect(store.model(for: "shown") === shown && store.model(for: "kept") === kept)
        #expect(store.model(for: "other").primary?.number == 9)
    }

    @Test func theIntegrationsLinkOpensTheCard() {
        let recorder = Recorder()
        makeStore(recorder).openIntegrations()
        #expect(recorder.integrationsOpened == 1)
    }

    // MARK: Actions

    @Test func aMergePinsTheCommitTheUserSawAndWaitsForTheHostsAnswer() async throws {
        let recorder = Recorder()
        let store = makeStore(recorder)
        let summary = F.summary(mergeState: .clean)
        store.apply(F.update([("a", [summary], [])]))
        store.run(sessionID: "a", summary: summary, kind: .merge, method: .squash, deleteBranch: true)
        await store.settleForTesting()

        let command = try #require(recorder.sent.first)
        #expect(command.type == .githubAction && command.kind == .merge && command.method == .squash)
        #expect(command.headSha == summary.headSha && command.deleteBranch == true)
        #expect(store.model(for: "a").action == .working(.merge, login: nil))

        // A second press while the first is running sends nothing.
        store.run(sessionID: "a", summary: summary, kind: .merge, method: .squash, deleteBranch: true)
        await store.settleForTesting()
        #expect(recorder.sent.count == 1)

        store.apply(PickyGithubActionResult(commandId: command.id, sessionId: "a", repo: summary.repo, number: 812, kind: .merge, ok: true, message: nil))
        #expect(store.model(for: "a").action == .idle)
    }

    @Test func aFailedActionKeepsGhsMessageForThePopoverAndAReopenClearsIt() async {
        let recorder = Recorder()
        let store = makeStore(recorder)
        let summary = F.summary(mergeState: .clean)
        store.apply(F.update([("a", [summary], [])]))
        store.run(sessionID: "a", summary: summary, kind: .merge, method: .merge)
        await store.settleForTesting()
        let id = recorder.sent[0].id
        store.apply(PickyGithubActionResult(commandId: id, sessionId: "a", repo: summary.repo, number: 812, kind: .merge, ok: false, message: "Pull request is not mergeable"))
        #expect(store.model(for: "a").action == .failed(.merge, message: "Pull request is not mergeable"))

        store.popoverOpened(sessionID: "a", summary: summary)
        #expect(store.model(for: "a").action == .idle)
    }

    @Test func aMergeThatWorkedButLeftTheRemoteBranchKeepsTheHostsReasonUntilTheNextReopen() async {
        let recorder = Recorder()
        let store = makeStore(recorder)
        let summary = F.summary(mergeState: .clean)
        store.apply(F.update([("a", [summary], [])]))
        store.run(sessionID: "a", summary: summary, kind: .merge, method: .squash, deleteBranch: true)
        await store.settleForTesting()
        let id = recorder.sent[0].id
        store.apply(PickyGithubActionResult(commandId: id, sessionId: "a", repo: summary.repo, number: 812, kind: .merge, ok: true, message: "The head branch is in a fork."))
        #expect(store.model(for: "a").action == .notice(.merge, message: "The head branch is in a fork."))

        store.popoverOpened(sessionID: "a", summary: summary)
        #expect(store.model(for: "a").action == .idle)
    }

    @Test func aReviewRequestThatWorkedIsRememberedOnTheRow() async {
        let recorder = Recorder()
        let store = makeStore(recorder)
        let summary = F.summary(reviewers: [F.reviewer("kim", .approved, stale: true)])
        store.apply(F.update([("a", [summary], [])]))
        store.run(sessionID: "a", summary: summary, kind: .addReviewer, login: "kim")
        await store.settleForTesting()
        let command = recorder.sent[0]
        #expect(command.kind == .addReviewer && command.login == "kim" && command.headSha == nil)
        store.apply(PickyGithubActionResult(commandId: command.id, sessionId: "a", repo: summary.repo, number: 812, kind: .addReviewer, ok: true, message: nil))
        #expect(store.model(for: "a").requestedAgain == ["kim"])
    }

    @Test func anActionThatCouldNotBeSentFailsAtOnceAndTheHostsRefusalIsClaimedByThisStoreOnly() async {
        let recorder = Recorder()
        recorder.failSend = true
        let store = makeStore(recorder)
        let summary = F.summary(mergeState: .behind)
        store.apply(F.update([("a", [summary], [])]))
        store.run(sessionID: "a", summary: summary, kind: .updateBranch, rebase: false)
        await store.settleForTesting()
        // The failure is reported by a task that follows the send; give it a moment.
        for _ in 0..<100 where store.model(for: "a").action != .failed(.updateBranch, message: nil) {
            try? await Task.sleep(for: .milliseconds(10))
        }
        #expect(store.model(for: "a").action == .failed(.updateBranch, message: nil))

        // The Host refusing a command answers with an error carrying its id: this store takes only its own.
        recorder.failSend = false
        store.popoverOpened(sessionID: "a", summary: summary)
        store.run(sessionID: "a", summary: summary, kind: .updateBranch)
        await store.settleForTesting()
        let id = recorder.sent.last?.id
        #expect(store.handleError(commandID: id, message: "githubInvalid") == true)
        #expect(store.model(for: "a").action == .failed(.updateBranch, message: "githubInvalid"))
        #expect(store.handleError(commandID: "github-cmd-card-001", message: "card") == false)
        #expect(store.handleError(commandID: "cmd-other", message: "other") == false)
    }

    @Test func aLostConnectionEndsAnActionThatWillNeverBeAnswered() async {
        let recorder = Recorder()
        let store = makeStore(recorder)
        let summary = F.summary(mergeState: .clean)
        store.apply(F.update([("a", [summary], [])]))
        store.run(sessionID: "a", summary: summary, kind: .merge, method: .squash)
        await store.settleForTesting()
        store.disconnected()
        #expect(store.model(for: "a").action == .idle)
    }
}
