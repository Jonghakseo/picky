//
//  PickyHubInboxContinuationTests.swift
//  PickyTests
//
//  Writing back from an inbox item goes to the main agent whoever left it, and always carries the item's id and title.
//  The deep link and the settings default belong to the same feature.
//

import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyHubInboxContinuationTests {
    private let pickleSource = PickyInboxSource(kind: .pickle, label: "결제 모듈 리팩터", sessionId: "session-1")

    @Test func theContextNamesTheItemAndCarriesNoBody() throws {
        let item = PickyInboxItemSummary(id: "inbox-1", title: "PR #812 배포 후 팔로업", source: pickleSource, state: .pending, createdAt: Date(timeIntervalSince1970: 0))
        let context = PickyHubInboxContinuation.context(text: "배포 끝났어", item: item)
        // Typed text for the main agent, also for an item a Pickle left.
        #expect(context.source == "text")
        #expect(context.transcript == "배포 끝났어")
        #expect(context.inboxItem == PickyInboxItemReference(id: "inbox-1", title: "PR #812 배포 후 팔로업"))
        #expect(context.screenshots.isEmpty && context.selectedText == nil && context.activeApp == nil)
    }

    @Test func theInboxLinkOpensThePageWithTheItemSelected() throws {
        let link = try #require(PickyDeepLink(url: URL(string: "picky://inbox/inbox-1")!))
        #expect(link.tab == .hub(.inbox) && link.inboxItemID == "inbox-1")
        #expect(PickyDeepLink.inboxItemURL(id: "inbox-1")?.absoluteString == "picky://inbox/inbox-1")
        let navigator = PickyHubNavigator()
        navigator.apply(deepLink: link)
        #expect(navigator.selectedPage == .inbox)
        #expect(navigator.consumePendingInboxItemID() == "inbox-1")

        // Links copied while the inbox was called reminders (0.20.7, 0.20.8-beta.1) keep opening it.
        let reminderEra = try #require(PickyDeepLink(url: URL(string: "picky://reminder/reminder-1")!))
        navigator.apply(deepLink: reminderEra)
        #expect(navigator.selectedPage == .inbox)
        #expect(navigator.consumePendingInboxItemID() == "reminder-1")

        for url in ["picky://hub/inbox", "picky://hub/mail", "picky://inbox", "picky://hub/reminders", "picky://reminder"] {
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

    @Test func arrivalNoticesAreOnByDefaultAndKeepTheChoiceSavedAsReminders() throws {
        #expect(PickySettings.defaults(seedDefaultWorkspace: false).inbox.arrivalNotices)
        var changed = PickySettings.defaults(seedDefaultWorkspace: false)
        changed.inbox.arrivalNotices = false
        let encoded = try JSONEncoder().encode(changed)
        #expect(try JSONDecoder().decode(PickySettings.self, from: encoded).inbox.arrivalNotices == false)
        var file = try #require(try JSONSerialization.jsonObject(with: encoded) as? [String: Any])
        #expect(file["inbox"] != nil && file["reminders"] == nil)

        // A file 0.20.7 or 0.20.8-beta.1 saved, while the inbox was called reminders, keeps the choice under `reminders`.
        file["reminders"] = file.removeValue(forKey: "inbox")
        #expect(try JSONDecoder().decode(PickySettings.self, from: JSONSerialization.data(withJSONObject: file)).inbox.arrivalNotices == false)

        // A file from before the inbox has neither key.
        file["reminders"] = nil
        #expect(try JSONDecoder().decode(PickySettings.self, from: JSONSerialization.data(withJSONObject: file)).inbox.arrivalNotices)
    }
}
