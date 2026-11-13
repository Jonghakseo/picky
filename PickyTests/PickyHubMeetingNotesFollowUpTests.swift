//
//  PickyHubMeetingNotesFollowUpTests.swift
//  PickyTests
//
//  What the notes tab remembers while the meetings page is open: the user's choice to open or fold 맥락 · 메모, the offer to
//  write the notes again right after one of them was saved (until the notes are written again or replaced, or another meeting is
//  selected), and the wait for the notes the Host writes again after the user named a speaker.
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

    // MARK: - Notes written again after naming a speaker

    @Test func namingAVoiceOfTheNotesRunShowsTheRewriteUntilNewNotesArrive() {
        var followUp = PickyHubMeetingNotesFollowUp()
        let scheduled = followUp.didNameVoice(of: meeting(), runID: "run-1", notes: notes(), now: created)
        #expect(scheduled)
        // Waiting for the user to leave the transcript, then under way: both count.
        #expect(followUp.isRewritingNotes(for: meeting(), notes: notes()))
        #expect(followUp.isRewritingNotes(for: meeting(status: .summarizing), notes: notes()))
        // The new notes end it, whatever the meeting's status says.
        #expect(!followUp.isRewritingNotes(for: meeting(), notes: notes(at: 90)))
    }

    @Test func aNamingThatDoesNotMakeTheHostWriteTheNotesShowsNothing() {
        var followUp = PickyHubMeetingNotesFollowUp()
        // Another run than the one the notes come from, and a meeting that has no transcript to write them from.
        let otherRun = followUp.didNameVoice(of: meeting(), runID: "run-2", notes: notes(), now: created)
        let noTranscript = followUp.didNameVoice(of: meeting(status: .recording, visibleRunId: nil), runID: "run-1", notes: nil, now: created)
        #expect(!otherRun)
        #expect(!noTranscript)
        #expect(!followUp.isRewritingNotes(for: meeting(), notes: notes()))
    }

    @Test func aFailedRewriteEndsTheProgress() {
        var followUp = PickyHubMeetingNotesFollowUp()
        followUp.didNameVoice(of: meeting(), runID: "run-1", notes: notes(), now: created)
        #expect(!followUp.isRewritingNotes(for: meeting(status: .failed), notes: notes()))
        followUp.reconcile(meeting(status: .failed), notes: notes())
        // It does not come back when the meeting is ready again with the same notes.
        #expect(!followUp.isRewritingNotes(for: meeting(), notes: notes()))
    }

    @Test func aNamingTheHostNeverGotLeavesNoProgressBehind() {
        var followUp = PickyHubMeetingNotesFollowUp()
        followUp.didNameVoice(of: meeting(), runID: "run-1", notes: notes(), now: created)
        followUp.cancelRewrite(of: "m1", since: created)
        #expect(!followUp.isRewritingNotes(for: meeting(), notes: notes()))
    }

    @Test func leavingTheTranscriptKeepsTheProgressOnlyWhenTheHostStartedWriting() {
        var followUp = PickyHubMeetingNotesFollowUp()
        followUp.didNameVoice(of: meeting(), runID: "run-1", notes: notes(), now: created)
        followUp.didLeaveTranscript(of: "m1", status: .summarizing)
        #expect(followUp.isRewritingNotes(for: meeting(status: .summarizing), notes: notes()))
        // The Host had nothing waiting (it restarted since), or the request failed: no rewrite is coming.
        followUp.didLeaveTranscript(of: "m1", status: .ready)
        #expect(!followUp.isRewritingNotes(for: meeting(), notes: notes()))
        followUp.didNameVoice(of: meeting(), runID: "run-1", notes: notes(), now: created)
        followUp.didLeaveTranscript(of: "m1", status: nil)
        #expect(!followUp.isRewritingNotes(for: meeting(), notes: notes()))
    }

    @Test func aLaterNamingKeepsTheWaitWhenAnEarlierOneFailed() {
        var followUp = PickyHubMeetingNotesFollowUp()
        followUp.didNameVoice(of: meeting(), runID: "run-1", notes: notes(), now: created)
        followUp.didNameVoice(of: meeting(), runID: "run-1", notes: notes(), now: created.addingTimeInterval(100))
        followUp.cancelRewrite(of: "m1", since: created)
        #expect(followUp.isRewritingNotes(for: meeting(), notes: notes()))
    }

    @Test func namingOnlyChangesAVoiceWhenTheNameDiffers() {
        func changes(_ current: PickyMeetingVoiceName?, _ name: String?, me: Bool = false) -> Bool {
            PickyHubMeetingNotesFollowUp.namingChangesVoice(current: current, name: name, isMe: me)
        }
        #expect(changes(nil, "Maya"))
        #expect(!changes(PickyMeetingVoiceName(voice: 1, name: "Maya"), " Maya "))
        #expect(changes(PickyMeetingVoiceName(voice: 1, name: "Maya"), "Harsha"))
        #expect(changes(PickyMeetingVoiceName(voice: 1, name: "Maya"), nil, me: true))
        #expect(!changes(PickyMeetingVoiceName(voice: 1, me: true), nil, me: true))
        #expect(changes(PickyMeetingVoiceName(voice: 1, me: true), "Maya"))
        // Forgetting a name changes the voice only when it has one.
        #expect(changes(PickyMeetingVoiceName(voice: 1, name: "Maya"), nil))
        #expect(!changes(nil, nil))
    }
}
