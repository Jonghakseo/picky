//
//  PickyMeetingPresentationBuilderTests.swift
//  PickyTests
//
//  Which meeting the dock shows and in what phase, how the Host's action states reach the card's rows, and which actions the
//  hand-off sheet takes. These are the rules a user sees as "the row says what my meeting is doing".
//

import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyMeetingPresentationBuilderTests {
    private let now = Date(timeIntervalSince1970: 10_000)

    private func meeting(
        _ id: String, _ status: PickyMeetingStatus, updatedAt: TimeInterval = 100, wait: PickyMeetingWait? = nil,
        event: PickyMeetingCalendarEvent? = nil, actionCounts: PickyMeetingActionCounts = PickyMeetingActionCounts(), startedAt: Date? = nil,
        hasNotes: Bool? = nil
    ) -> PickyMeetingSummary {
        PickyMeetingSummary(
            id: id, title: "Meeting \(id)", source: status == .planned ? .planned : .recorded, status: status, startedAt: startedAt,
            event: event, wait: wait, actionCounts: actionCounts, hasNotes: hasNotes,
            createdAt: Date(timeIntervalSince1970: 0), updatedAt: Date(timeIntervalSince1970: updatedAt)
        )
    }

    private func choice(
        _ meetings: [PickyMeetingSummary], observed: Set<String> = [], dismissed: Set<String> = [], declined: Set<String> = []
    ) -> PickyMeetingPresentationBuilder.DockChoice? {
        PickyMeetingPresentationBuilder.dockChoice(meetings: meetings, observed: observed, dismissed: dismissed, handoverDeclined: declined, now: now)
    }

    // MARK: - Dock

    @Test func aRecordingMeetingWinsOverOneThatIsBeingSummarized() {
        let result = choice([meeting("done", .summarizing, updatedAt: 500), meeting("live", .recording)])
        #expect(result?.meeting.id == "live")
    }

    @Test func aFinishedMeetingReturnsOnlyIfThisRunSawItWorkAndTheUserHasNotClosedIt() {
        let ready = meeting("old", .ready)
        #expect(choice([ready]) == nil)
        #expect(choice([ready], observed: ["old"])?.meeting.id == "old")
        let key = PickyMeetingPresentationBuilder.dismissalKey("old", .ready)
        #expect(choice([ready], observed: ["old"], dismissed: [key]) == nil)
    }

    /// Naming a voice rewrites the notes; the meeting the user is looking at in the Hub must not jump back to the top of the dock.
    @Test func onlyTheFirstNotesOfAMeetingComeToTheDockAndRewrittenOnesDoNot() {
        var observed: Set<String> = []
        func step(_ meetings: [PickyMeetingSummary]) -> String? {
            observed = PickyMeetingPresentationBuilder.observedMeetings(observed, after: meetings)
            return choice(meetings, observed: observed)?.meeting.id
        }
        let earlier = meeting("earlier", .ready, updatedAt: 50, hasNotes: true)
        #expect(step([earlier, meeting("a", .summarizing, updatedAt: 100)]) == "a")
        #expect(step([earlier, meeting("a", .ready, updatedAt: 200, hasNotes: true)]) == "a")

        // An old meeting's notes written again: neither the progress nor the new notes take the dock.
        #expect(step([meeting("old", .summarizing, updatedAt: 300, hasNotes: true), meeting("a", .ready, updatedAt: 200, hasNotes: true)]) == "a")
        #expect(step([meeting("old", .ready, updatedAt: 400, hasNotes: true), meeting("a", .ready, updatedAt: 200, hasNotes: true)]) == "a")
        #expect(step([meeting("old", .failed, updatedAt: 400, hasNotes: true), meeting("a", .ready, updatedAt: 200, hasNotes: true)]) == "a")

        // The dock's own meeting written again leaves the dock too, rather than coming back as new.
        #expect(step([meeting("a", .summarizing, updatedAt: 500, hasNotes: true)]) == nil)
        #expect(step([meeting("a", .ready, updatedAt: 600, hasNotes: true)]) == nil)
    }

    @Test func closingTheProgressRowDoesNotHideTheNotesThatFollow() {
        let processingKey = PickyMeetingPresentationBuilder.dismissalKey("a", .processing)
        #expect(choice([meeting("a", .summarizing)], observed: ["a"], dismissed: [processingKey]) == nil)
        #expect(choice([meeting("a", .ready)], observed: ["a"], dismissed: [processingKey])?.meeting.id == "a")
    }

    @Test func aPlannedMeetingWhoseTimeCameAsksWhetherToMoveTheRecording() {
        let event = PickyMeetingCalendarEvent(title: "Next", start: now.addingTimeInterval(30), end: nil, attendees: [], origin: .manual, ref: nil)
        let planned = meeting("next", .planned, event: event)
        let recording = meeting("live", .recording)

        // The recording stays the row's subject; the planned meeting rides along as what the row asks about.
        let result = choice([recording, planned])
        #expect(result?.meeting.id == "live" && result?.kind == .handover(next: planned))
        let declinedChoice = choice([recording, planned], declined: ["next"])
        #expect(declinedChoice?.meeting.id == "live" && declinedChoice?.kind == .meeting)
        // Not yet time: a meeting two minutes away leaves the recording alone.
        let later = meeting("later", .planned, event: PickyMeetingCalendarEvent(title: "Later", start: now.addingTimeInterval(120), end: nil, attendees: [], origin: .manual, ref: nil))
        #expect(choice([recording, later])?.meeting.id == "live")
    }

    @Test func theDockPhaseFollowsTheHostsStatusAndWait() {
        func phase(_ summary: PickyMeetingSummary, live: PickyMeetingLiveSnapshot? = nil) -> PickyHUDDockMeetingPhase? {
            PickyMeetingPresentationBuilder.dockPhase(for: .init(meeting: summary, kind: .meeting), live: live, now: now)
        }
        let resumeAt = Date(timeIntervalSince1970: 20_000)
        #expect(phase(meeting("a", .waitingApp)) == .waitingApp)
        #expect(phase(meeting("a", .summarizing)) == .summarizing)
        #expect(phase(meeting("a", .transcribing, wait: PickyMeetingWait(reason: .groqBudget, resumeAt: resumeAt))) == .groqWait(resumeAt: resumeAt))
        #expect(phase(meeting("a", .ready, actionCounts: PickyMeetingActionCounts(total: 3, open: 3))) == .ready(actionCount: 3))
        #expect(phase(meeting("a", .planned)) == nil)
        #expect(phase(meeting("a", .failed)) == .failed(retry: .transcribe))

        // The handover row counts the recording's time, not the next meeting's.
        let next = meeting("next", .planned)
        let recordingLive = PickyMeetingLiveSnapshot(lines: [], health: .listening, elapsed: 1_421)
        #expect(PickyMeetingPresentationBuilder.dockPhase(for: .init(meeting: meeting("a", .recording), kind: .handover(next: next)), live: recordingLive, now: now)
            == .handover(elapsed: 1_421, nextTitle: "Meeting next"))

        let silent = PickyMeetingLiveSnapshot(lines: [], health: .silent, elapsed: 90)
        #expect(phase(meeting("a", .recording), live: silent) == .silent(elapsed: 90))
        let talking = PickyMeetingLiveSnapshot(lines: [PickyMeetingLiveLine(id: 0, speaker: .them, text: "see you Friday", isFinal: true)], health: .listening, elapsed: 12)
        #expect(phase(meeting("a", .recording), live: talking) == .recording(elapsed: 12, lastWords: "see you Friday"))
        #expect(phase(meeting("a", .paused), live: talking) == .paused(elapsed: 12))
    }

    @Test func aRecordingAnotherRunOwnsCountsUpFromItsStartTime() {
        let started = now.addingTimeInterval(-125)
        let result = PickyMeetingPresentationBuilder.dockPhase(for: .init(meeting: meeting("a", .recording, startedAt: started), kind: .meeting), live: nil, now: now)
        #expect(result == .recording(elapsed: 125, lastWords: nil))
    }

    // MARK: - Actions

    private func action(_ status: PickyMeetingActionStatus, kind: PickyMeetingActionKind = .pickle, reason: String? = nil, session: String? = nil) -> PickyMeetingAction {
        PickyMeetingAction(meetingId: "m", number: 1, title: "Send the price list", kind: kind, status: status, pickleSessionId: session, reason: reason, updatedAt: now)
    }

    @Test func anActionBackInOpenShowsWhyItCameBack() {
        func state(_ action: PickyMeetingAction) -> PickyMeetingActionState {
            PickyMeetingPresentationBuilder.actionRow(action, pickleTitle: { _ in nil }).state
        }
        #expect(state(action(.open)) == .open)
        #expect(state(action(.open, reason: "The Pickle was deleted.")) == .pickleDeleted)
        #expect(state(action(.open, reason: "No folder access")) == .failed(reason: "No folder access"))
        #expect(state(action(.handing)) == .handing)
    }

    @Test func aRunningActionNamesItsPickleWhenTheDockKnowsIt() {
        let titles = ["s1": "Refund summary"]
        let row = PickyMeetingPresentationBuilder.actionRow(action(.running, session: "s1"), pickleTitle: { titles[$0] })
        #expect(row.state == .running(pickleTitle: "Refund summary"))
        let unknown = PickyMeetingPresentationBuilder.actionRow(action(.done, session: "gone"), pickleTitle: { titles[$0] })
        #expect(unknown.state == .done(pickleTitle: nil))
        // Checked off by the user: no Pickle ever held it, whatever its kind.
        let checkedOff = PickyMeetingPresentationBuilder.actionRow(action(.done), pickleTitle: { titles[$0] })
        #expect(checkedOff.state == .doneWithoutPickle)
    }

    // MARK: - Hand-off

    private func handoffActions() -> [PickyMeetingAction] {
        func make(_ number: Int, _ kind: PickyMeetingActionKind, _ status: PickyMeetingActionStatus = .open, reason: String? = nil) -> PickyMeetingAction {
            PickyMeetingAction(meetingId: "m", number: number, title: "Item \(number)", kind: kind, status: status, reason: reason, updatedAt: now)
        }
        return [
            make(1, .draft), make(2, .pickle), make(3, .mine), make(4, .pickle, .running), make(5, .pickle),
            make(6, .pickle, reason: "Working folder does not exist: /work/gone"), make(7, .pickle, reason: "The Pickle was deleted."),
        ]
    }

    @Test func theHandoffListsEveryOpenActionThatCanGoAndLeavesOutTheUsersOwnAndTheOnesAPickleHolds() {
        let sheet = PickyMeetingPresentationBuilder.handoff(actions: handoffActions(), pinnedFolders: [], recentFolders: [])
        // A failed hand-off and a deleted Pickle are open again on the Host, so they are listed and start checked.
        #expect(sheet.items.map(\.number) == [1, 2, 5, 6, 7])
        #expect(sheet.items.map(\.isDraft) == [true, false, false, false, false])
        #expect(sheet.initiallyChecked == [1, 2, 5, 6, 7])
    }

    @Test func retryingOneActionStartsTheSheetWithOnlyThatOneChecked() {
        let sheet = PickyMeetingPresentationBuilder.handoff(actions: handoffActions(), only: 6, pinnedFolders: [], recentFolders: [])
        #expect(sheet.items.map(\.number) == [1, 2, 5, 6, 7])
        #expect(sheet.initiallyChecked == [6])
    }

    @Test func theSheetStartsInTheFirstPinnedOrRecentFolderThatStillExists() {
        let exists: (String) -> Bool = { $0 != "/work/gone" }
        let sheet = PickyMeetingPresentationBuilder.handoff(
            actions: handoffActions(), pinnedFolders: ["/work/gone", "/work/a"], recentFolders: ["/work/b"], folderExists: exists)
        #expect(sheet.initialFolder == "/work/a")
        let none = PickyMeetingPresentationBuilder.handoff(actions: handoffActions(), pinnedFolders: ["/work/gone"], recentFolders: [], folderExists: exists)
        #expect(none.initialFolder == nil)
    }

    // MARK: - Failures

    @Test func aMeetingThatFailedAfterTheDockSawItWorkAsksForARetryUntilTheUserClosesIt() {
        let failed = meeting("a", .failed)
        // An old failure from an earlier run stays out of the dock.
        #expect(choice([failed]) == nil)
        #expect(choice([failed], observed: ["a"])?.meeting.id == "a")
        let failedKey = PickyMeetingPresentationBuilder.dismissalKey("a", .failed)
        #expect(choice([failed], observed: ["a"], dismissed: [failedKey]) == nil)
        // Closing the failure says nothing about the notes a retry makes.
        let readyKey = PickyMeetingPresentationBuilder.dismissalKey("a", .ready)
        #expect(choice([meeting("a", .ready)], observed: ["a"], dismissed: [failedKey])?.meeting.id == "a")
        #expect(choice([failed], observed: ["a"], dismissed: [readyKey])?.meeting.id == "a")
        #expect(PickyMeetingPresentationBuilder.dismissalKind(of: .failed) == .failed)
    }

    @Test func aFailureComesBeforeNotesWaitingToBeReadButNotBeforeWorkInProgress() {
        let failed = meeting("failed", .failed, updatedAt: 100)
        let ready = meeting("ready", .ready, updatedAt: 900)
        let working = meeting("working", .summarizing, updatedAt: 50)
        #expect(choice([failed, ready], observed: ["failed", "ready"])?.meeting.id == "failed")
        #expect(choice([failed, ready, working], observed: ["failed", "ready", "working"])?.meeting.id == "working")
    }

    @Test func theRetryOfAFailedMeetingFollowsWhetherItHasATranscript() {
        func retry(visibleRunId: String?) -> PickyHUDDockMeetingRetry {
            PickyMeetingPresentationBuilder.retry(for: PickyMeetingSummary(
                id: "a", title: "a", source: .recorded, status: .failed, visibleRunId: visibleRunId, createdAt: Date(timeIntervalSince1970: 0)))
        }
        #expect(retry(visibleRunId: "run-1") == .summarize)
        #expect(retry(visibleRunId: nil) == .transcribe)
    }

    // MARK: - Memos

    @Test func aMemoTypedWhileRecordingTakesTheCardsClockAndOneTypedLaterHasNone() {
        let live = PickyMeetingLiveSnapshot(lines: [], health: .listening, elapsed: 252.4)
        #expect(PickyMeetingPresentationBuilder.memoPosition(of: meeting("a", .recording), live: live, now: now) == 252_400)
        #expect(PickyMeetingPresentationBuilder.memoPosition(of: meeting("a", .paused), live: live, now: now) == 252_400)
        // Another run records it: count from its start.
        let remote = meeting("a", .recording, startedAt: now.addingTimeInterval(-90))
        #expect(PickyMeetingPresentationBuilder.memoPosition(of: remote, live: nil, now: now) == 90_000)
        #expect(PickyMeetingPresentationBuilder.memoPosition(of: meeting("a", .ready), live: nil, now: now) == nil)
    }
}
