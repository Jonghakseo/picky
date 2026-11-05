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

    @Test func chipShowsTheItemTitleOrThePageNameWhenTheItemIsUnknown() {
        let titles = PickyReferenceTitles(meetings: ["m_1": "주간 제품 회의"])
        let known = PickyComposerReference.meeting(id: "m_1", atMs: 754_000).presentation(titles: titles)
        #expect(known.title == "주간 제품 회의")
        #expect(known.detail == "12:34")
        #expect(known.isResolved)

        let unknown = PickyComposerReference.inboxItem(id: "gone").presentation(titles: titles)
        #expect(unknown.title == PickyHubPage.inbox.title)
        #expect(!unknown.isResolved)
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
