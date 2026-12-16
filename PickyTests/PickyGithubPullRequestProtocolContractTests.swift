//
//  PickyGithubPullRequestProtocolContractTests.swift
//  PickyTests
//
//  The pull request messages are defined in agentd/src/host/github/protocol.ts and pinned by one fixture each in
//  contracts/github-protocol/. This is the Swift half: the bytes the app sends match the command fixtures, and every event the
//  Host sends decodes into what the chip and the popover draw. (The connector card's messages are in
//  PickyGithubProtocolContractTests.)
//

import Foundation
import Testing
@testable import Picky

private let pullRequestCommandTypes: Set<String> = [
    "githubTrackSessions", "githubSetAutoManage", "githubUnlink", "githubRelink", "githubHandOff", "githubDismissActivity",
    "githubPullRequestDetail", "githubAction",
]
private let pullRequestEventTypes: Set<String> = ["githubPullRequestsUpdated", "githubPullRequestDetail", "githubActionResult"]

struct PickyGithubPullRequestProtocolContractTests {
    private func fixtureData(_ name: String) throws -> Data {
        let url = try #require(try fixtureURLs(in: "contracts/github-protocol").first { $0.lastPathComponent == name }, "Missing fixture \(name)")
        return try Data(contentsOf: url)
    }

    private func object(_ data: Data) throws -> NSDictionary {
        try #require(try JSONSerialization.jsonObject(with: data) as? NSDictionary)
    }

    private func decode(_ name: String) throws -> PickyEvent {
        try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: fixtureData(name)).event
    }

    private func decodeUpdate(_ name: String) throws -> PickyGithubPullRequestsUpdate {
        guard case .githubPullRequestsUpdated(let update) = try decode(name) else { throw Failure.wrongEvent(name) }
        return update
    }

    private enum Failure: Error { case wrongEvent(String) }

    /// The fixtures of this suite, found by the message type they carry: a pull request fixture added on the TypeScript side
    /// without a Swift check fails here instead of slipping past the app.
    private func pullRequestFixtures() throws -> (commands: [String], events: [String]) {
        var commands: [String] = [], events: [String] = []
        for url in try fixtureURLs(in: "contracts/github-protocol") {
            let json = try object(Data(contentsOf: url))
            guard let type = json["type"] as? String else { continue }
            // A "legacy" fixture pins what the Host still accepts from an older client. This app never sends it, so it has no builder.
            if url.lastPathComponent.hasSuffix(".command.json"), pullRequestCommandTypes.contains(type), !url.lastPathComponent.contains("-legacy-") {
                commands.append(url.lastPathComponent)
            }
            if url.lastPathComponent.hasSuffix(".event.json"), pullRequestEventTypes.contains(type) { events.append(url.lastPathComponent) }
        }
        return (commands.sorted(), events.sorted())
    }

    // MARK: Commands

    @Test func commandsTheAppBuildsMatchTheirFixtures() throws {
        let sha = "9fceb02d0ae598e95dc970b74767f19372d61af8"
        let built: [String: PickyCommandEnvelope] = [
            "github-track-sessions.command.json": .githubTrackSessions(["pickle-3f9a", "pickle-77c1"], id: "github-cmd-track-001"),
            "github-track-sessions-visible.command.json": .githubTrackSessions(["pickle-3f9a", "pickle-77c1"], visibleSessionID: "pickle-77c1", id: "github-cmd-track-004"),
            "github-track-sessions-none.command.json": .githubTrackSessions([], id: "github-cmd-track-002"),
            "github-track-sessions-language.command.json": .githubTrackSessions(["pickle-3f9a"], language: .ko, id: "github-cmd-track-003"),
            "github-set-auto-manage-on.command.json": .githubSetAutoManage(
                sessionId: "pickle-3f9a", repo: "orbitlab/picky", number: 812, on: true, styleId: "style-3b1c", note: "e2e 테스트까지 돌려줘", id: "github-cmd-auto-001"
            ),
            // A style or note change names no switch: the Host keeps the switch and a pause as they are.
            "github-set-auto-manage-style-only.command.json": .githubSetAutoManage(
                sessionId: "pickle-3f9a", repo: "orbitlab/picky", number: 812, styleId: "style-3b1c", note: "e2e 테스트까지 돌려줘", id: "github-cmd-auto-009"
            ),
            "github-set-auto-manage-off.command.json": .githubSetAutoManage(sessionId: "pickle-3f9a", repo: "orbitlab/picky", number: 812, on: false, id: "github-cmd-auto-002"),
            "github-unlink.command.json": .githubUnlink(sessionId: "pickle-3f9a", repo: "orbitlab/picky", number: 812, id: "github-cmd-unlink-001"),
            "github-relink.command.json": .githubRelink(sessionId: "pickle-3f9a", repo: "orbitlab/picky", number: 812, id: "github-cmd-relink-001"),
            "github-hand-off.command.json": .githubHandOff(sessionId: "pickle-3f9a", repo: "orbitlab/picky", number: 812, id: "github-cmd-handoff-001"),
            "github-hand-off-style.command.json": .githubHandOff(sessionId: "pickle-3f9a", repo: "orbitlab/picky", number: 812, styleId: "act", id: "github-cmd-handoff-002"),
            "github-hand-off-instruction.command.json": .githubHandOff(
                sessionId: "pickle-3f9a", repo: "orbitlab/picky", number: 812,
                instruction: "Reply to the reviewer politely and do not change any code.", id: "github-cmd-handoff-003"
            ),
            "github-dismiss-activity.command.json": .githubDismissActivity(sessionId: "pickle-3f9a", repo: "orbitlab/picky", number: 812, id: "github-cmd-dismiss-001"),
            "github-pull-request-detail-open.command.json": .githubPullRequestDetail(sessionId: "pickle-3f9a", repo: "orbitlab/picky", number: 812, open: true, id: "github-cmd-detail-001"),
            "github-pull-request-detail-close.command.json": .githubPullRequestDetail(sessionId: "pickle-3f9a", repo: "orbitlab/picky", number: 812, open: false, id: "github-cmd-detail-002"),
            "github-action-merge.command.json": .githubAction(sessionId: "pickle-3f9a", repo: "orbitlab/picky", number: 812, kind: .merge, method: .squash, headSha: sha, deleteBranch: true, id: "github-cmd-action-001"),
            "github-action-enable-auto-merge.command.json": .githubAction(sessionId: "pickle-3f9a", repo: "orbitlab/picky", number: 812, kind: .enableAutoMerge, method: .squash, headSha: sha, id: "github-cmd-action-002"),
            "github-action-disable-auto-merge.command.json": .githubAction(sessionId: "pickle-3f9a", repo: "orbitlab/picky", number: 812, kind: .disableAutoMerge, id: "github-cmd-action-003"),
            "github-action-update-branch.command.json": .githubAction(sessionId: "pickle-3f9a", repo: "orbitlab/picky", number: 812, kind: .updateBranch, rebase: true, id: "github-cmd-action-004"),
            "github-action-add-reviewer.command.json": .githubAction(sessionId: "pickle-3f9a", repo: "orbitlab/picky", number: 812, kind: .addReviewer, login: "reviewer-one", id: "github-cmd-action-005"),
        ]
        #expect(try Set(built.keys) == Set(pullRequestFixtures().commands), "a pull request command fixture has no Swift builder, or the reverse")
        for (name, command) in built {
            let encoded = try JSONEncoder.pickyAgentProtocolEncoder().encode(command)
            #expect(try object(encoded) == object(fixtureData(name)), "\(name) differs from what the app sends")
        }
    }

    // MARK: Events

    @Test func everyPullRequestEventFixtureDecodes() throws {
        let events = try pullRequestFixtures().events
        #expect(events.count == 8)
        for name in events {
            switch try decode(name) {
            case .githubPullRequestsUpdated, .githubPullRequestDetail, .githubActionResult: break
            default: Issue.record("\(name) did not decode as a pull request event")
            }
        }
    }

    @Test func theFullPictureCarriesWhatTheChipAndThePopoverDraw() throws {
        let update = try decodeUpdate("github-pull-requests-updated-full.event.json")
        #expect(update.full && update.watching && update.revision == 3)
        #expect(update.sessions.map(\.sessionId) == ["pickle-3f9a", "pickle-77c1", "pickle-9d02"])

        let open = try #require(update.sessions[0].pullRequests.first)
        #expect(open.id == "orbitlab/picky#812")
        #expect(open.state == .open && !open.isDraft)
        #expect(open.reviewDecision == .changesRequested)
        #expect(open.reviewers == [
            PickyGithubReviewer(login: "reviewer-one", verdict: .changesRequested, reviewedBeforeHead: true),
            PickyGithubReviewer(login: "reviewer-two", verdict: .approved, reviewedBeforeHead: false),
        ])
        #expect(open.requestedReviewers == ["reviewer-three"])
        #expect(open.threads == .init(unresolved: 3, total: 7))
        #expect(open.ci == .init(state: .failing, total: 12, passed: 10, failing: 1, running: 1))
        #expect(open.mergeStateStatus == .blocked)
        #expect(open.autoMerge == nil)
        #expect(open.repository == .init(mergeMethods: [.merge, .squash], defaultMergeMethod: .squash, deleteBranchOnMerge: true, autoMergeAllowed: true))
        #expect(open.autoManage && !open.autoManagePaused)
        #expect(open.responseStyleId == "style-3b1c" && open.responseStyleName == "CI만 고치기" && open.note == "e2e 테스트까지 돌려줘")
        let activity = try #require(open.activity)
        #expect(activity.kind == .review && activity.actor == "reviewer-one" && activity.handling == .handed && activity.styleName == "CI만 고치기")
        #expect(activity.counts == .init(reviews: 2, comments: 5, ciFailures: 1))
        #expect(activity.failingJob == "lint")
        #expect(open.checkedAt == ISO8601DateFormatter().date(from: "2026-11-03T05:19:50Z"))

        // What the user unlinked comes with the session, for the "다시 연결" row.
        #expect(update.sessions[0].unlinked.map(\.id) == ["someone/else#44"])

        let merged = try #require(update.sessions[1].pullRequests.first)
        // A PR that chose no style carries the style it falls back to, and has no note.
        #expect(merged.responseStyleId == "ask" && merged.responseStyleName == "물어보고 대응" && merged.note == nil)
        #expect(merged.state == .merged && merged.mergeStateStatus == .unknown)
        #expect(merged.autoMerge == .init(enabledBy: "octocat"))
        #expect(merged.activity == nil)
        #expect(merged.followUntil == ISO8601DateFormatter().date(from: "2026-11-17T05:00:00Z"))
        #expect(!merged.isUnreadable && !open.isUnreadable)

        // A pull request the account cannot see keeps its last values and says so; the Host sends the flag only when it is true.
        let hidden = try #require(update.sessions[2].pullRequests.first)
        #expect(hidden.isUnreadable && hidden.activity == nil && hidden.repo == "other-org/billing")
    }

    @Test func anApprovalAndAFullCIPassComeWithWhoApproved() throws {
        let update = try decodeUpdate("github-pull-requests-updated-approval.event.json")
        let activity = try #require(update.sessions.first?.pullRequests.first?.activity)
        #expect(activity.kind == .approval && activity.actor == "reviewer-two" && activity.approvers == ["reviewer-two"])
        #expect(activity.counts == .init(reviews: 0, comments: 0, ciFailures: 0, approvals: 1, ciPasses: 1))
    }

    @Test func aConflictWithTheBaseBranchComesAsItsOwnKind() throws {
        let update = try decodeUpdate("github-pull-requests-updated-conflict.event.json")
        let pullRequest = try #require(update.sessions.first?.pullRequests.first)
        #expect(pullRequest.mergeStateStatus == .dirty)
        #expect(pullRequest.activity?.kind == .conflict && pullRequest.activity?.counts == .init(reviews: 0, comments: 0, ciFailures: 0, conflicts: 1))
    }

    @Test func theTwoBuiltInStylesKeepTheirAskingAndActingMarks() throws {
        let update = try decodeUpdate("github-pull-requests-updated-handling.event.json")
        let asking = try #require(update.sessions[0].pullRequests.first)
        let acting = try #require(update.sessions[1].pullRequests.first)
        #expect(asking.responseStyleId == "ask" && asking.activity?.handling == .asking && asking.activity?.styleName == nil)
        #expect(acting.responseStyleId == "act" && acting.activity?.handling == .acting && acting.activity?.styleName == nil)
    }

    @Test func aHandlingThisAppDoesNotKnowYetReadsAsNothingYet() throws {
        var json = try #require(try JSONSerialization.jsonObject(with: fixtureData("github-pull-requests-updated-full.event.json")) as? [String: Any])
        var sessions = try #require(json["sessions"] as? [[String: Any]])
        var pullRequests = try #require(sessions[0]["pullRequests"] as? [[String: Any]])
        var activity = try #require(pullRequests[0]["activity"] as? [String: Any])
        activity["handling"] = "somethingNew"
        pullRequests[0]["activity"] = activity
        sessions[0]["pullRequests"] = pullRequests
        json["sessions"] = sessions
        let data = try JSONSerialization.data(withJSONObject: json)
        guard case .githubPullRequestsUpdated(let update) = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: data).event else {
            throw Failure.wrongEvent("modified")
        }
        #expect(update.sessions.first?.pullRequests.first?.activity?.handling == PickyGithubActivity.Handling.none)
    }

    @Test func anEmptyEntryTellsTheClientToDropWhatItHad() throws {
        let update = try decodeUpdate("github-pull-requests-updated-cleared.event.json")
        #expect(!update.full && !update.watching)
        let entry = try #require(update.sessions.first)
        #expect(entry.pullRequests.isEmpty)
        #expect(entry.unlinked.map(\.number) == [812])
        #expect(entry.unlinked.first?.title == "Follow pull requests from the HUD")
    }

    @Test func theDetailCarriesThreadsAndFailingJobs() throws {
        guard case .githubPullRequestDetail(let detail) = try decode("github-pull-request-detail.event.json") else {
            throw Failure.wrongEvent("github-pull-request-detail.event.json")
        }
        #expect(detail.commandId == "github-cmd-detail-001")
        #expect(detail.sessionId == "pickle-3f9a" && detail.repo == "orbitlab/picky" && detail.number == 812)
        #expect(detail.threads.count == 2)
        #expect(detail.threads[0].location == "agentd/src/host/github/follow-service.ts:214")
        #expect(detail.threads[1].location == "Picky/HUD/Conversation/PickyConversationContextLineView.swift")
        #expect(detail.threads[1].isOutdated)
        #expect(detail.unresolvedTotal == 5 && detail.threadsTotal == 9 && detail.moreThreads == 3)
        #expect(detail.ciJobs.map(\.state) == [.failing, .running])
        #expect(detail.ciJobs[0].url == URL(string: "https://github.com/orbitlab/picky/actions/runs/1/job/2"))
        #expect(detail.ciJobs[1].url == nil)
        #expect(detail.passedCount == 10)
    }

    @Test func anActionAnswerCarriesGhsOwnReason() throws {
        guard case .githubActionResult(let ok) = try decode("github-action-result-ok.event.json"),
              case .githubActionResult(let failed) = try decode("github-action-result-failed.event.json") else {
            throw Failure.wrongEvent("github-action-result")
        }
        #expect(ok.ok && ok.message == nil && ok.kind == .merge)
        #expect(!failed.ok && failed.kind == .merge)
        #expect(failed.message == "Head branch was modified. Review the changes and try the merge again.")
        #expect(failed.commandId == "github-cmd-action-001")
    }

    @Test func aValueThisAppDoesNotKnowYetDoesNotBreakThePicture() throws {
        var json = try #require(try JSONSerialization.jsonObject(with: fixtureData("github-pull-requests-updated-full.event.json")) as? [String: Any])
        var sessions = try #require(json["sessions"] as? [[String: Any]])
        var pullRequests = try #require(sessions[0]["pullRequests"] as? [[String: Any]])
        pullRequests[0]["mergeStateStatus"] = "SOME_NEW_STATE"
        pullRequests[0]["reviewDecision"] = "someNewDecision"
        sessions[0]["pullRequests"] = pullRequests
        json["sessions"] = sessions
        let data = try JSONSerialization.data(withJSONObject: json)
        guard case .githubPullRequestsUpdated(let update) = try JSONDecoder.pickyAgentProtocolDecoder().decode(PickyEventEnvelope.self, from: data).event else {
            throw Failure.wrongEvent("modified")
        }
        let summary = try #require(update.sessions.first?.pullRequests.first)
        #expect(summary.mergeStateStatus == .unknown)
        #expect(summary.reviewDecision == .undecided)
    }

    // MARK: Shared envelope slots

    @Test func kindAndModeKeepTheirOlderCommandsSpelling() throws {
        let clear = try JSONEncoder.pickyAgentProtocolEncoder().encode(PickyCommandEnvelope(type: .clearQueue, sessionId: "s", kind: PickyCommandKind(.followUp)))
        #expect(try object(clear)["kind"] as? String == "followUp")
        let scope = try JSONEncoder.pickyAgentProtocolEncoder().encode(PickyCommandEnvelope(type: .setGlobalModelScope, mode: PickyCommandMode(.exact)))
        #expect(try object(scope)["mode"] as? String == "exact")
    }
}
