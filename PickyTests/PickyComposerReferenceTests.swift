import AppKit
import Foundation
import Testing
@testable import Picky

/// A `picky://` link pasted alone into a composer becomes a chip, the message still carries the link on its own line,
/// and the sent bubble shows the text without that line plus a reference line for it.
@MainActor
struct PickyComposerReferenceTests {
    @Test func linksTheAppOpensBecomeChips() {
        #expect(PickyComposerReference(link: "picky://meeting/m_84c26848e4") == .meeting(id: "m_84c26848e4", atMs: nil))
        #expect(PickyComposerReference(link: " picky://meeting/m_1?t=12:34\n") == .meeting(id: "m_1", atMs: 754_000))
        #expect(PickyComposerReference(link: "picky://reminder/reminder-7") == .inboxItem(id: "reminder-7"))
        #expect(PickyComposerReference(link: "picky://inbox/inbox-7") == .inboxItem(id: "inbox-7"))
        #expect(PickyComposerReference(link: "picky://hub/calendar") == .hubPage(.calendar))
        #expect(PickyComposerReference(link: "picky://settings/shortcuts") == .settings(.voice))
        #expect(PickyComposerReference(link: "picky://settings/") == .hubPage(.settings))
    }

    @Test func otherTextStaysText() {
        #expect(PickyComposerReference(link: "picky://meeting/m_1 이거 확인해봐") == nil)
        #expect(PickyComposerReference(link: "picky://pickle/abc123") == nil)
        #expect(PickyComposerReference(link: "picky://panel/status") == nil)
        #expect(PickyComposerReference(link: "https://picky.day") == nil)
        #expect(PickyComposerReference.chipLink(forPasted: "picky://meeting/m_1", draft: "!open ") == nil)
        #expect(PickyComposerReference.chipLink(forPasted: "picky://meeting/m_1", draft: "/skill:x ") == nil)
        #expect(PickyComposerReference.chipLink(forPasted: " picky://meeting/m_1 ", draft: "이거 봐") == "picky://meeting/m_1")
    }

    @Test func pastedLinkTravelsAsItsOwnLineAndTheBubbleShowsAReferenceInstead() {
        let attachments = ["/tmp/shot.png", "picky://meeting/m_1?t=12:34"].map { PickyComposerAttachment(path: $0) }
        let sent = PickyComposerPolicy.submissionText(draft: "이거 확인해봐", attachmentPaths: attachments.map(\.path))

        #expect(sent == "이거 확인해봐\n/tmp/shot.png\npicky://meeting/m_1?t=12:34")
        #expect(attachments.map(\.isImage) == [true, false])

        let shown = PickyMessageReferenceText.split(sent)
        #expect(shown.body == "이거 확인해봐\n/tmp/shot.png")
        #expect(shown.links.map(\.link) == ["picky://meeting/m_1?t=12:34"])
    }

    @Test func aLinkInsideTheTextIsNotTakenOut() {
        let text = "picky://meeting/m_1 이거 확인해봐"
        #expect(PickyMessageReferenceText.split(text).body == text)
        #expect(PickyMessageReferenceText.split(text).links.isEmpty)
    }

    @Test func aMessageOfOnlyLinksHasNoBodyLeft() {
        let shown = PickyMessageReferenceText.split("picky://inbox/inbox-7\npicky://hub/memory")
        #expect(shown.body.isEmpty)
        #expect(shown.links.map(\.reference) == [.inboxItem(id: "inbox-7"), .hubPage(.memory)])
    }

    @Test func chipShowsTheItemTitleOrSaysTheLinkIsNotFound() {
        let titles = PickyReferenceTitles(meetings: ["m_1": "주간 제품 회의", "m_untitled": ""])
        let known = PickyComposerReference.meeting(id: "m_1", atMs: 754_000).presentation(titles: titles)
        #expect(known.title == "주간 제품 회의")
        #expect(known.detail == "12:34")
        #expect(known.status == .resolved)

        // A meeting the list has but without a title is still found: it keeps the page's name.
        let untitled = PickyComposerReference.meeting(id: "m_untitled", atMs: nil).presentation(titles: titles)
        #expect(untitled.title == PickyHubPage.meetings.title)
        #expect(untitled.status == .resolved)

        let missingInbox = PickyComposerReference.inboxItem(id: "gone").presentation(titles: titles)
        #expect(missingInbox.title == L10n.t("hud.reference.inboxMissing"))
        #expect(missingInbox.systemImage == "questionmark.circle")
        #expect(missingInbox.status == .notFound)
        #expect(missingInbox.explanation == L10n.t("hud.reference.missing.help"))

        let missingMeeting = PickyComposerReference.meeting(id: "gone", atMs: 754_000).presentation(titles: titles)
        #expect(missingMeeting.title == L10n.t("hud.reference.meetingMissing"))
        #expect(missingMeeting.status == .notFound)
    }

    @Test func linkReadsAsLoadingUntilTheListHasArrived() {
        let titles = PickyReferenceTitles(meetingsLoaded: false, inboxLoaded: true)
        let meeting = PickyComposerReference.meeting(id: "m_1", atMs: nil).presentation(titles: titles)
        #expect(meeting.title == L10n.t("hud.reference.loading"))
        #expect(meeting.status == .loading)
        #expect(meeting.explanation == nil)
        // The inbox list loaded on its own, so its answer does not wait for the meetings.
        #expect(PickyComposerReference.inboxItem(id: "gone").presentation(titles: titles).status == .notFound)
    }

    @Test func storesTellTheTitlesWhichListsHaveLoaded() {
        let meetingStore = PickyMeetingStore(environment: .inert)
        let inboxStore = PickyInboxStore(environment: .inert)
        let titles = PickyReferenceTitles(meetingsLoaded: false, inboxLoaded: false)
        titles.configure(meetings: meetingStore, inbox: inboxStore)
        #expect(titles.meetingStatus(id: "m_1") == .loading)
        #expect(titles.inboxItemStatus(id: "i_1") == .loading)

        inboxStore.apply(PickyInboxSnapshot(revision: 1, items: [], usage: PickyInboxUsage(items: 0, maxItems: 2000, attachmentBytes: 0, maxAttachmentBytes: 1_000_000)))
        #expect(titles.inboxItemStatus(id: "i_1") == .notFound)
        #expect(titles.meetingStatus(id: "m_1") == .loading)
    }

    /// Paste in the real editor: a link alone goes to the chip handler and inserts nothing; a sentence pastes as text.
    @Test func editorHandsALonePastedLinkToTheComposerInsteadOfInsertingIt() {
        let pasteboard = NSPasteboard(name: NSPasteboard.Name("picky-test-\(UUID().uuidString)"))
        defer { pasteboard.releaseGlobally() }
        let editor = PickyIMENSTextView()
        var taken: [String] = []
        editor.pasteFallback = PickyIMEPasteFallback(canPaste: { _ in false }, paste: { _ in false }, pasteText: { text in
            guard let link = PickyComposerReference.chipLink(forPasted: text, draft: editor.string) else { return false }
            taken.append(link)
            return true
        })

        pasteboard.clearContents()
        pasteboard.setString("picky://meeting/m_1", forType: .string)
        #expect(editor.pasteTextUsingFallback(from: pasteboard))
        #expect(taken == ["picky://meeting/m_1"])

        pasteboard.clearContents()
        pasteboard.setString("picky://meeting/m_1 이거 봐", forType: .string)
        #expect(!editor.pasteTextUsingFallback(from: pasteboard))
    }
}
