// The `github-pr` advanced guide: the Hub's GitHub card, the PR badge on a Pickle's context line with its popover,
// and the popover's new-activity box. Picky surfaces are production views fed the same summaries the Host sends
// (`PickyGithubFixtures` from PickyTests); the popover is drawn in an `AdvPopoverFrame` because NSPopover cannot
// render offscreen. The desktop, dock position, and pointer are staged.
import AppKit
import SwiftUI
@testable import Picky

@MainActor
enum AdvGithub {
    typealias F = PickyGithubFixtures

    /// The Pickle of `StageFixtures.pickles` whose work the PR belongs to: the login tests fixed in the resume guide.
    static let sessionID = "login"
    static let repo = "you/shop"
    static var prTitle: String { tr("로그인 테스트 고치기", "Fix login tests") }
    /// The Host's response styles in the guide's language: the popover's caption names one. (Step 1 crops the Hub card above its
    /// "Response style" list so the followed rows its caption talks about stay in view.)
    static var styles: [PickyGithubResponseStyle] { F.styles(language: StageLang.isEnglish ? .en : .ko) }
    static var askStyleName: String { tr("물어보고 대응", "Ask first") }

    // MARK: Summaries

    /// Approved by both reviewers with every check passing: the badge and popover of step 2.
    static var readySummary: PickyGithubPullRequestSummary {
        F.summary(
            repo: repo, number: 482, title: prTitle, headRef: "fix/login-tests", headSha: "a1b2c3d4e5f6",
            reviewDecision: .approved,
            reviewers: [F.reviewer("kim-reviewer", .approved), F.reviewer("lee-lead", .approved)],
            ci: F.ci(.passing, total: 12, passed: 12), mergeState: .clean,
            mergeMethods: [.merge, .squash, .rebase], deleteBranchOnMerge: true, responseStyleName: askStyleName
        )
    }

    /// A reviewer asked for changes and CI has a failing job: the new-activity box of step 3.
    static var eventSummary: PickyGithubPullRequestSummary {
        F.summary(
            repo: repo, number: 482, title: prTitle, headRef: "fix/login-tests", headSha: "a1b2c3d4e5f6",
            reviewDecision: .changesRequested,
            reviewers: [F.reviewer("kim-reviewer", .approved), F.reviewer("lee-lead", .changesRequested)],
            requestedReviewers: ["park-qa"], unresolved: 4, threadsTotal: 9,
            ci: F.ci(.failing, total: 12, passed: 10, failing: 1, running: 1), mergeState: .blocked, responseStyleName: askStyleName,
            activity: F.activity(.review, reviews: 1, comments: 3)
        )
    }

    /// The followed PRs the Hub card lists. Seven rows, so the list scrolls inside the card.
    static var followedRows: [PickyHubGithubFollowedRow] {
        func row(_ summary: PickyGithubPullRequestSummary, _ pickle: String, unread: Bool = false) -> PickyHubGithubFollowedRow {
            .make(.init(sessionID: pickle, summary: summary, hasUnreadActivity: unread), pickleTitle: pickle)
        }
        let shop = repo
        return [
            row(readySummary, tr("로그인 테스트 수정", "Fix login tests")),
            row(F.summary(repo: shop, number: 479, title: tr("웹훅 재시도 간격 늘리기", "Webhook backoff"), reviewDecision: .reviewRequired),
                tr("웹훅 재시도 조사", "Webhook retries")),
            row(F.summary(repo: shop, number: 475, title: tr("의존성 한꺼번에 올리기", "Bump dependencies"),
                          ci: F.ci(.failing, total: 8, passed: 7, failing: 1), activity: F.activity(.ci, actor: nil, reviews: 0, ciFailures: 1, failingJob: "build")),
                tr("의존성 업데이트", "Update deps"), unread: true),
            row(F.summary(repo: shop, number: 471, title: tr("랜딩 카피 문구 다듬기", "Polish landing copy"), reviewDecision: .changesRequested),
                tr("랜딩 카피 리뷰", "Copy review")),
            row(F.summary(repo: shop, number: 466, title: tr("디자인 QA 수정 반영", "Apply design QA fixes"), reviewDecision: .approved),
                tr("디자인 QA", "Design QA")),
            row(F.summary(repo: shop, number: 461, title: tr("주간 지표 쿼리 정리", "Tidy the weekly metrics query"), isDraft: true),
                tr("주간 지표 리포트", "Weekly report")),
            row(F.summary(repo: shop, number: 455, title: tr("결제 캐시 플래그 정리", "Clean up the payment cache flag"), state: .merged, reviewDecision: .approved),
                tr("결제 캐시 정리", "Payment cache")),
        ]
    }

    // MARK: Hub page

    /// The Integrations page scrolled down to the GitHub card, which sits in the second row of the services grid (below the Notion
    /// and Google Workspace cards). Scrolled that far, the first row is out of view and the card is the grid's first column,
    /// so the grid is drawn with the card alone. The sidebar stays where it is, as it does when the page scrolls.
    static func renderHubCard(hub: StageHubFixture) throws {
        let update = PickyGithubConnectorUpdate(
            revision: 1, state: .connected, login: "you", tool: PickyGithubTool(source: .picky, version: "2.103.3"), install: nil,
            loginSession: nil, failure: nil, throttledUntil: nil, throttleMode: nil, accountChanged: nil)
        try StageLayers.renderHubWindow("adv-hub-github", hub: hub, page: .integrations) {
            PickyHubPageScroll(page: .integrations) {
                PickyHubConnectorCardGrid(
                    cards: [],
                    columnCount: 2,
                    onAction: { _, _ in },
                    trailing: AnyView(PickyHubGithubCardContent(
                        presentation: .make(update: update, now: F.now), followedRows: followedRows))
                )
            }
        }
    }

    // MARK: Pickle card and dock

    /// The store the Host's summaries fill. `PickyConversationContextLineView` and the dock read it from the environment.
    static func store(_ summary: PickyGithubPullRequestSummary) -> PickyGithubPullRequestStore {
        let store = PickyGithubPullRequestStore(environment: .inert)
        store.apply(F.update([(id: sessionID, summaries: [summary], unlinked: [])]))
        return store
    }

    static var cardMessages: [PickySessionMessage] {
        let before = Array(StageFixtures.loginDoneMessages.prefix(3))
        return before + [
            StageFixtures.message("u-pr", .userText, ago: 40, AdvCopy.terminalFollowUp),
            StageFixtures.message("a-pr", .agentText, ago: 25, AdvCopy.terminalReply),
        ]
    }

    static func renderCardAndDock(_ suffix: String, summary: PickyGithubPullRequestSummary) throws {
        let store = store(summary)
        let session = AdvLayers.session(
            id: sessionID, title: StageFixtures.pickles[0].title, summary: tr("PR #482 올림", "Opened PR #482"),
            status: .completed, running: false, messages: cardMessages)
        try StageLayers.render("adv-card-gh-\(suffix)", size: AdvLayers.cardSize) {
            PickyConversationCardView(viewModel: AdvLayers.commands, sessionStore: session, maxHeight: AdvLayers.cardSize.height,
                                      width: AdvLayers.cardSize.width, fixedHeight: AdvLayers.cardSize.height)
                .environment(\.pickyGithubPullRequestStore, store)
        }
        let F2 = StageFixtures.self
        let group = PickyDockGroup(id: "launch", name: tr("출시 준비", "Launch prep"), color: .blue,
                                   memberSessionIDs: ["copy", "report", "qa"], isCollapsed: false)
        let layout = PickyDockLayout(entries: [.session(id: "login"), .session(id: "webhook"), .group(group), .session(id: "deps")])
        let sessions = F2.pickles.map { F2.dockSession($0, status: $0.id == "login" ? .completed : nil) }
        try StageLayers.render("adv-dock-gh-\(suffix)", pad: 24) {
            stageDockRail(sessions: sessions, layout: layout, openedSessionID: sessionID)
                .environment(\.pickyGithubPullRequestStore, store)
        }
    }

    // MARK: Popover

    /// The popover's content with every section drawn (nothing scrolls offscreen), on the popover frame the other guides use.
    static func renderPopover(_ name: String, summary: PickyGithubPullRequestSummary) throws {
        let presentation = PickyGithubPopoverPresentation.make(summary, inputs: .init(
            detail: nil, action: .idle, requestedAgain: [], laterActivityAt: nil, handOffFailure: nil, watching: true, styles: styles, now: F.now))
        try StageLayers.render(name) {
            AdvPopoverFrame {
                PickyGithubPopoverContent(summary: summary, presentation: presentation, scrollMaxHeight: .infinity)
            }
        }
    }

    static func renderLayers(hub: StageHubFixture) throws {
        try renderHubCard(hub: hub)
        try renderCardAndDock("ready", summary: readySummary)
        try renderCardAndDock("event", summary: eventSummary)
        try renderPopover("adv-gh-popover-ready", summary: readySummary)
        try renderPopover("adv-gh-popover-event", summary: eventSummary)
    }

    // MARK: Clips

    /// The PR badge in the card's context line, in desktop points.
    static var chipPoint: CGPoint { CGPoint(x: DesktopState.cardOrigin.x + AdvLayers.cardSize.width - 100, y: DesktopState.cardOrigin.y + 56) }

    /// The popover sits left of the card with its top edge just under the card's top (a native popover cannot render offscreen).
    static var popoverOrigin: CGPoint {
        CGPoint(x: DesktopState.cardOrigin.x - (320 + AdvPopover.margin) - 14, y: DesktopState.cardOrigin.y - AdvPopover.margin + 10)
    }

    /// The right end of "피클에게 맡기기" in the event popover (layer points from the layer's top-leading corner), so the arrow does not hide the label.
    /// The English box is one line taller.
    static var handOffPoint: CGPoint { CGPoint(x: popoverOrigin.x + 285, y: popoverOrigin.y + (StageLang.isEnglish ? 254 : 241)) }

    static let hubCard = GuideClip.still {
        GuideFrame(replacement: AnyView(AdvCrop(layer: "adv-hub-github", rect: CGRect(x: 0, y: 0, width: 760, height: 475))))
    }

    /// `zoom` and `focusY` keep the whole popover in view (and the staged menu bar out of it): the event popover also draws the PR's note field, and its English text
    /// wraps longer than the Korean.
    static func popoverClip(_ suffix: String, zoom: Double = 1.25, focusY: Double = 385, pointer: @escaping @MainActor () -> CGPoint) -> GuideClip {
        GuideClip.still {
            var s = DesktopState()
            s.showBrowser = false
            s.mascot = nil
            s.cursor = pointer()
            s.dock = "adv-dock-gh-\(suffix)"
            s.card = "adv-card-gh-\(suffix)"
            s.aboveHUD = [StageOverlay(name: "adv-gh-popover-\(suffix)", origin: popoverOrigin)]
            return GuideFrame(desktop: s, camera: Camera(zoom: zoom, focus: CGPoint(x: DesktopState.size.width, y: focusY)))
        }
    }

    static let chipPopover = popoverClip("ready") { chipPoint }
    static let eventPopover = popoverClip("event", zoom: 1.1, focusY: 459) { handOffPoint }
}
