//
//  PickyMeetingMaterialsPresentationTests.swift
//  PickyTests
//
//  What the materials section of a meeting's notes tab shows: how a row is named from its link whatever the service, what its
//  line under the title says, which actions a material has, the folded row's preview, and when a change offers to write the notes again.
//

import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyMeetingMaterialsPresentationTests {
    private typealias Presentation = PickyHubMeetingMaterialsPresentation
    private let calendar: Calendar = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Asia/Seoul")!
        return calendar
    }()
    private let korean = Locale(identifier: "ko_KR")
    /// 2026-11-13 10:42 in Seoul.
    private let readAt = Date(timeIntervalSince1970: 1_794_534_120)

    private func link(
        _ url: String, origin: PickyMeetingMaterial.Origin = .memo, state: PickyMeetingMaterial.State = .read, textBy: PickyMeetingMaterial.TextAuthor? = .picky,
        failure: PickyMeetingMaterial.Failure? = nil, id: String = "m"
    ) -> PickyMeetingMaterial {
        PickyMeetingMaterial(
            id: id, origin: origin, url: url, title: "t", state: state, text: state == .read ? "- 내용" : nil, textBy: state == .read ? textBy : nil,
            failure: failure, readAt: state == .read ? readAt : nil
        )
    }

    private func text(id: String = "t") -> PickyMeetingMaterial {
        PickyMeetingMaterial(id: id, origin: .added, title: "계약 조건", state: .read, text: "갱신일 2027-01-15", textBy: .user, readAt: readAt)
    }

    @Test func aRowIsNamedFromItsLinksHostAndAnUnknownHostKeepsItsOwnName() {
        let names: [(String, String)] = [
            ("https://www.notion.so/team/pricing", "Notion"),
            ("https://creatrip.slack.com/archives/C1/p1", "Slack"),
            ("https://github.com/acme/app/pull/12", "GitHub"),
            ("https://acme.atlassian.net/browse/PAY-481", "Jira"),
            ("https://acme.atlassian.net/wiki/spaces/PAY/pages/1", "Confluence"),
            ("https://docs.google.com/document/d/1Qx/edit", "Google Docs"),
            ("https://www.example.co.kr/blog/pricing", "example.co.kr"),
            // A host that only ends like a known one is not that service.
            ("https://notnotion.so/page", "notnotion.so"),
        ]
        for (url, name) in names {
            #expect(Presentation.source(of: link(url))?.name == name, "\(url)")
        }
        #expect(Presentation.source(of: text()) == nil)
        // A link nobody read yet is drawn as a link, a text as a text.
        #expect(Presentation.symbol(of: link("https://www.notion.so/a", state: .reading)) == "link")
        #expect(Presentation.symbol(of: link("https://www.notion.so/a", state: .failed, failure: .noAccess)) == "link")
        #expect(Presentation.symbol(of: text()) == "text.alignleft")
    }

    @Test func theLineUnderTheTitleSaysWhereItIsFromAndWhenItWasRead() throws {
        try LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            let sameDay = readAt.addingTimeInterval(3_600)
            func meta(_ material: PickyMeetingMaterial, now: Date) -> String { Presentation.meta(material, now: now, calendar: calendar, locale: korean) }
            #expect(meta(link("https://www.notion.so/a"), now: sameDay) == "Notion · 메모의 링크 · 오전 10:42에 읽음")
            #expect(meta(link("https://www.notion.so/a", origin: .briefing), now: sameDay) == "Notion · 브리핑이 찾음 · 오전 10:42에 읽음")
            #expect(meta(link("https://creatrip.slack.com/a", origin: .context, state: .reading), now: sameDay) == "Slack · 맥락의 링크")
            #expect(meta(link("https://docs.google.com/a", origin: .added, state: .failed, failure: .noTool), now: sameDay) == "Google Docs · 직접 추가")
            #expect(meta(text(), now: sameDay) == "붙여 넣은 글 · 오전 10:42에 추가")
            // A link whose content the user pasted keeps its service and says the text is theirs.
            #expect(meta(link("https://docs.google.com/a", origin: .memo, textBy: .user), now: sameDay) == "Google Docs · 붙여 넣은 글 · 오전 10:42에 추가")
            // Another day: the day comes with the time.
            #expect(meta(link("https://www.notion.so/a"), now: readAt.addingTimeInterval(2 * 86_400)) == "Notion · 메모의 링크 · 11월 13일 오전 10:42에 읽음")
        }
    }

    @Test func whatCanBeDoneWithAMaterialFollowsWhereItCameFromAndWhoWroteItsText() {
        // A link in the memo or the context leaves with the link there.
        #expect(!Presentation.canRemove(link("https://a.example.com", origin: .memo)))
        #expect(!Presentation.canRemove(link("https://a.example.com", origin: .context)))
        #expect(Presentation.canRemove(link("https://a.example.com", origin: .added)))
        #expect(Presentation.canRemove(link("https://a.example.com", origin: .briefing)))
        #expect(Presentation.canRemove(text()))

        #expect(Presentation.canReadAgain(link("https://a.example.com")))
        #expect(Presentation.canReadAgain(link("https://a.example.com", state: .failed, failure: .timedOut)))
        #expect(!Presentation.canReadAgain(link("https://a.example.com", state: .reading)))
        // The user's own text is edited, not read over.
        #expect(!Presentation.canReadAgain(link("https://a.example.com", textBy: .user)))
        #expect(!Presentation.canReadAgain(text()))
        #expect(Presentation.hasUserText(text()) && !Presentation.hasUserText(link("https://a.example.com")))
    }

    @Test func theFoldedRowCountsTheMaterialsAndTheOnesThatCouldNotBeRead() throws {
        try LocaleManager.shared.withTemporaryChoiceForTesting(.korean) {
            let materials = [link("https://a.example.com", id: "a"), link("https://b.example.com", state: .failed, failure: .noAccess, id: "b"), text()]
            #expect(Presentation.documentsPreview(context: "마야: PM", memo: nil, materials: materials) == "마야: PM · 자료 3개")
            #expect(Presentation.documentsPreview(context: nil, memo: nil, materials: materials) == "자료 3개")
            #expect(Presentation.documentsPreview(context: "마야: PM", memo: nil, materials: []) == "마야: PM")
            #expect(Presentation.documentsPreview(context: nil, memo: nil, materials: []) == nil)
            #expect(Presentation.unreadCount(materials) == 1)
        }
    }

    @Test func aTextLongerThanAMaterialKeepsIsTooLong() {
        #expect(!Presentation.isTooLong(String(repeating: "가", count: 8_000) + "  \n"))
        #expect(Presentation.isTooLong(String(repeating: "가", count: 8_001)))
    }

    @Test func aChangeInWhatTheNotesReadOfOneMeetingIsAChangeAndAnotherMeetingOrAFirstLoadIsNot() {
        func mark(_ id: String, _ materials: [PickyMeetingMaterial]) -> PickyHubMeetingNotesFollowUp.MaterialsMark? {
            let summary = PickyMeetingSummary(id: id, title: id, source: .recorded, status: .ready, createdAt: readAt)
            return PickyHubMeetingNotesFollowUp.MaterialsMark(PickyMeetingDetail(summary: summary, materials: materials))
        }
        let reading = link("https://a.example.com", state: .reading, id: "a")
        let read = link("https://a.example.com", id: "a")
        typealias FollowUp = PickyHubMeetingNotesFollowUp
        // A link that finished being read, a text added, a text removed.
        #expect(FollowUp.materialsChanged(from: mark("m1", [reading]), to: mark("m1", [read])))
        #expect(FollowUp.materialsChanged(from: mark("m1", []), to: mark("m1", [text()])))
        #expect(FollowUp.materialsChanged(from: mark("m1", [text()]), to: mark("m1", [])))
        // A link only added, or one that failed: the notes would read nothing new.
        #expect(!FollowUp.materialsChanged(from: mark("m1", []), to: mark("m1", [reading])))
        #expect(!FollowUp.materialsChanged(from: mark("m1", [reading]), to: mark("m1", [link("https://a.example.com", state: .failed, failure: .noTool, id: "a")])))
        // Selecting another meeting, and the detail arriving.
        #expect(!FollowUp.materialsChanged(from: mark("m1", []), to: mark("m2", [text()])))
        #expect(!FollowUp.materialsChanged(from: nil, to: mark("m1", [text()])))
    }

    @Test func changedMaterialsAreOfferedBackLikeASavedDocument() {
        var followUp = PickyHubMeetingNotesFollowUp()
        let meeting = PickyMeetingSummary(id: "m1", title: "m1", source: .recorded, status: .ready, visibleRunId: "run-1", createdAt: readAt)
        let notes = PickyMeetingNotes(summary: "s", decisions: [], runId: "run-1", createdAt: readAt)
        followUp.didSaveDocument(.materials, of: meeting, notes: notes)
        #expect(followUp.offeredDocument(for: meeting, notes: notes) == .materials)
        followUp.didSummarizeAgain("m1")
        #expect(followUp.offeredDocument(for: meeting, notes: notes) == nil)
    }
}
