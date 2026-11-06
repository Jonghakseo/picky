//
//  PickyHubMeetingNotesFollowUp.swift
//  Picky
//
//  What the meetings page remembers about a meeting's notes tab while the page is open, and forgets after: whether the 맥락 · 메모
//  row is open, and the one-line offer to write the notes again that follows an edit of the context or the memo. None of it is
//  persisted; the Host's notes stay the only truth, and an offer is dropped as soon as the notes it was about are replaced.
//

import Foundation

struct PickyHubMeetingNotesFollowUp: Equatable {
    /// Which version of a meeting's notes something was said about. New notes (another run, or written again) differ from it.
    struct NotesMark: Equatable {
        let runId: String?
        let createdAt: Date?

        init(_ notes: PickyMeetingNotes?) {
            runId = notes?.runId
            createdAt = notes?.createdAt
        }
    }

    private struct Offer: Equatable {
        let kind: PickyHubMeetingDocumentKind
        let notes: NotesMark
    }

    /// The user's own choice per meeting; a meeting not in it follows the default for its status.
    private var documentsOpen: [String: Bool] = [:]
    private var offers: [String: Offer] = [:]

    // MARK: Context and memo row

    /// What the user chose for this meeting while the page was open; nil when they did not.
    func documentsChoice(for meetingID: String) -> Bool? {
        documentsOpen[meetingID]
    }

    func documentsExpanded(for meeting: PickyMeetingSummary) -> Bool {
        documentsChoice(for: meeting.id) ?? PickyHubMeetingsPresentation.documentsStartExpanded(meeting)
    }

    mutating func setDocumentsExpanded(_ expanded: Bool, for meetingID: String) {
        documentsOpen[meetingID] = expanded
    }

    // MARK: Offer to write the notes again

    /// The user saved a document of a meeting that has notes: offer to write them again with it. A meeting without notes has nothing
    /// to write again; its first summary reads the document anyway.
    mutating func didSaveDocument(_ kind: PickyHubMeetingDocumentKind, of meeting: PickyMeetingSummary, notes: PickyMeetingNotes?) {
        guard notes != nil, PickyHubMeetingsPresentation.canSummarizeAgain(meeting) else { return }
        offers[meeting.id] = Offer(kind: kind, notes: NotesMark(notes))
    }

    /// The document the offer is about, while the offer stands: the notes are the ones it was made for and can be written again.
    func offeredDocument(for meeting: PickyMeetingSummary, notes: PickyMeetingNotes?) -> PickyHubMeetingDocumentKind? {
        guard let offer = offers[meeting.id], offer.notes == NotesMark(notes), PickyHubMeetingsPresentation.canSummarizeAgain(meeting) else { return nil }
        return offer.kind
    }

    /// The user wrote the notes again (from the offer or the menu).
    mutating func didSummarizeAgain(_ meetingID: String) {
        offers[meetingID] = nil
    }

    /// Another meeting was selected: an offer belongs to the meeting the user was just editing.
    mutating func didSelectMeeting() {
        offers.removeAll()
    }
}
