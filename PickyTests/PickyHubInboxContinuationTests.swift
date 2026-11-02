//
//  PickyHubInboxContinuationTests.swift
//  PickyTests
//
//  Writing back from an inbox item goes to the Pickle that left it while that Pickle still runs, otherwise to the main
//  agent, and always carries the item's id and title. The deep link and the settings default belong to the same feature.
//

import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyHubInboxContinuationTests {
    private let pickleSource = PickyInboxSource(kind: .pickle, label: "결제 모듈 리팩터", sessionId: "session-1")

    @Test func aRunningPickleGetsTheFollowUp() {
        let route = PickyHubInboxContinuation.route(for: pickleSource) { $0 == "session-1" }
        #expect(route == .pickle(sessionID: "session-1"))
        #expect(PickyHubInboxContinuation.targetName(route: route, source: pickleSource, mainAgentName: "Picky") == "결제 모듈 리팩터")
    }

    @Test func aPickleThatIsGoneAndEveryOtherSourceGoToTheMainAgent() {
        let gone = PickyHubInboxContinuation.route(for: pickleSource) { _ in false }
        #expect(gone == .main)
        #expect(PickyHubInboxContinuation.targetName(route: gone, source: pickleSource, mainAgentName: "Jarvis") == "Jarvis")
        for kind in [PickyInboxSourceKind.main, .task, .cron, .cli] {
            let source = PickyInboxSource(kind: kind, label: "x", sessionId: "session-1")
            #expect(PickyHubInboxContinuation.route(for: source) { _ in true } == .main)
        }
    }

    @Test func theContextNamesTheItemAndCarriesNoBody() throws {
        let item = PickyInboxItemSummary(id: "inbox-1", title: "PR #812 배포 후 팔로업", source: pickleSource, state: .pending, createdAt: Date(timeIntervalSince1970: 0))
        let toPickle = PickyHubInboxContinuation.context(text: "배포 끝났어", item: item, route: .pickle(sessionID: "session-1"))
        #expect(toPickle.source == "text-follow-up")
        #expect(toPickle.transcript == "배포 끝났어")
        #expect(toPickle.inboxItem == PickyInboxItemReference(id: "inbox-1", title: "PR #812 배포 후 팔로업"))
        #expect(toPickle.screenshots.isEmpty && toPickle.selectedText == nil && toPickle.activeApp == nil)
        #expect(PickyHubInboxContinuation.context(text: "왜 빠졌어?", item: item, route: .main).source == "text")
    }

    @Test func theInboxLinkOpensThePageWithTheItemSelected() throws {
        let link = try #require(PickyDeepLink(url: URL(string: "picky://inbox/inbox-1")!))
        #expect(link.tab == .hub(.inbox) && link.inboxItemID == "inbox-1")
        let navigator = PickyHubNavigator()
        navigator.apply(deepLink: link)
        #expect(navigator.selectedPage == .inbox)
        #expect(navigator.consumePendingInboxItemID() == "inbox-1")

        for url in ["picky://hub/inbox", "picky://hub/mail", "picky://inbox"] {
            let page = try #require(PickyDeepLink(url: URL(string: url)!))
            navigator.apply(deepLink: page)
            #expect(navigator.selectedPage == .inbox)
            #expect(navigator.consumePendingInboxItemID() == nil)
        }
    }

    @Test func theInboxPageSitsRightAfterTheConversation() {
        let pages = PickyHubPage.allCases
        #expect(pages.firstIndex(of: .inbox) == pages.firstIndex(of: .conversation).map { $0 + 1 })
    }

    @Test func arrivalNoticesAreOnByDefaultAndForFilesFromBeforeTheInbox() throws {
        #expect(PickySettings.defaults(seedDefaultWorkspace: false).inbox.arrivalNotices)
        let off = PickySettings.defaults(seedDefaultWorkspace: false)
        var changed = off
        changed.inbox.arrivalNotices = false
        let encoded = try JSONEncoder().encode(changed)
        #expect(try JSONDecoder().decode(PickySettings.self, from: encoded).inbox.arrivalNotices == false)
        var legacy = try #require(try JSONSerialization.jsonObject(with: JSONEncoder().encode(off)) as? [String: Any])
        legacy["inbox"] = nil
        #expect(try JSONDecoder().decode(PickySettings.self, from: JSONSerialization.data(withJSONObject: legacy)).inbox.arrivalNotices)
    }
}
