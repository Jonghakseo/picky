//
//  PickyHubMeetingNotesFollowUpTests.swift
//  PickyTests
//
//  What the notes tab remembers while the meetings page is open: the user's choice to open or fold 맥락 · 메모, and the offer to
//  write the notes again right after one of them was saved. The offer lasts until the notes are written again or replaced, or
//  another meeting is selected.
//

import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyHubMeetingNotesFollowUpTests {
    private let created = Date(timeIntervalSince1970: 1_800_000_000)

    private func meeting(_ id: String = "m1", status: PickyMeetingStatus = .ready, visibleRunId: String? = "run-1") -> PickyMeetingSummary {
        PickyMeetingSummary(id: id, title: id, source: .recorded, status: status, visibleRunId: visibleRunId, createdAt: created)
    }

    private func notes(runId: String = "run-1", at offset: TimeInterval = 0) -> PickyMeetingNotes {
        PickyMeetingNotes(summary: "s", decisions: [], runId: runId, createdAt: created.addingTimeInterval(offset))
    }

    @Test func aSavedDocumentOfAMeetingWithNotesIsOfferedBackUntilTheNotesChange() {
        var followUp = PickyHubMeetingNotesFollowUp()
        followUp.didSaveDocument(.memo, of: meeting(), notes: notes())
        #expect(followUp.offeredDocument(for: meeting(), notes: notes()) == .memo)
        // Written again: the notes carry a new time.
        #expect(followUp.offeredDocument(for: meeting(), notes: notes(at: 60)) == nil)
        // Another transcript's notes.
        #expect(followUp.offeredDocument(for: meeting(), notes: notes(runId: "run-2")) == nil)
    }

    @Test func theLastSavedDocumentNamesTheOffer() {
        var followUp = PickyHubMeetingNotesFollowUp()
        followUp.didSaveDocument(.context, of: meeting(), notes: notes())
        followUp.didSaveDocument(.memo, of: meeting(), notes: notes())
        #expect(followUp.offeredDocument(for: meeting(), notes: notes()) == .memo)
    }

    @Test func noOfferWithoutNotesOrWhileTheMeetingCannotBeSummarizedAgain() {
        var followUp = PickyHubMeetingNotesFollowUp()
        followUp.didSaveDocument(.context, of: meeting(), notes: nil)
        #expect(followUp.offeredDocument(for: meeting(), notes: nil) == nil)

        followUp.didSaveDocument(.context, of: meeting(status: .recording, visibleRunId: nil), notes: notes())
        #expect(followUp.offeredDocument(for: meeting(status: .recording, visibleRunId: nil), notes: notes()) == nil)

        // The offer waits while the notes are being written, and is gone for good once they are.
        followUp.didSaveDocument(.context, of: meeting(), notes: notes())
        #expect(followUp.offeredDocument(for: meeting(status: .summarizing), notes: notes()) == nil)
    }

    @Test func writingTheNotesAgainOrSelectingAnotherMeetingEndsTheOffer() {
        var followUp = PickyHubMeetingNotesFollowUp()
        followUp.didSaveDocument(.context, of: meeting("a"), notes: notes())
        followUp.didSaveDocument(.memo, of: meeting("b"), notes: notes())
        followUp.didSummarizeAgain("a")
        #expect(followUp.offeredDocument(for: meeting("a"), notes: notes()) == nil)
        #expect(followUp.offeredDocument(for: meeting("b"), notes: notes()) == .memo)
        followUp.didSelectMeeting()
        #expect(followUp.offeredDocument(for: meeting("b"), notes: notes()) == nil)
    }

    @Test func contextAndMemoFollowTheMeetingsStatusUntilTheUserChoosesAndKeepTheChoicePerMeeting() {
        var followUp = PickyHubMeetingNotesFollowUp()
        #expect(followUp.documentsExpanded(for: meeting("a", status: .ready)) == false)
        #expect(followUp.documentsExpanded(for: meeting("a", status: .summarizing)) == true)
        followUp.setDocumentsExpanded(true, for: "a")
        #expect(followUp.documentsExpanded(for: meeting("a", status: .ready)) == true)
        #expect(followUp.documentsExpanded(for: meeting("b", status: .ready)) == false)
        // Selecting another meeting does not forget what was chosen for this one.
        followUp.didSelectMeeting()
        #expect(followUp.documentsExpanded(for: meeting("a", status: .ready)) == true)
    }
}
