//
//  PickyMeetingHUDControllerTests.swift
//  PickyTests
//
//  What the buttons on the meeting card send, as the user sees it: "기록 안 함" closes the card and the dock row and also turns a
//  planned meeting's auto-record off, "기록 시작" starts that meeting, the next-meeting question goes away on "계속 기록" and ends the
//  recording on "다음 회의 기록", and the dock's rows open the card that holds the same answers. The Host is played by the test: it
//  reads the commands the store sent. The card's panel is real but never given a display, so nothing appears on screen.
//

import AppKit
import Combine
import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyMeetingHUDControllerTests {
    private let now = Date(timeIntervalSince1970: 10_000)

    private final class Sent {
        var commands: [PickyCommandEnvelope] = []
    }

    private final class IdleCapture: PickyMeetingCapturing {
        let live = PickyMeetingLiveTranscript()
        var onUnexpectedStop: ((PickyMeetingCaptureError) -> Void)?
        let activeMeetingID: String? = nil
        func start(meetingID: String, folder: URL) async throws {}
        func pause() async throws {}
        func resume() async throws {}
        func stop() async throws -> PickyMeetingCaptureResult { throw PickyMeetingCaptureError.notRecording }
    }

    private struct NoTranscriber: PickyMeetingTranscribing {
        func transcribe(_ job: PickyMeetingTranscriptionJob) async throws -> PickyMeetingTranscriptionOutput {
            throw PickyMeetingTranscriptionError.failed("unused")
        }
    }

    @MainActor
    private struct Rig {
        let controller: PickyMeetingHUDController
        let store: PickyMeetingStore
        let sent: Sent
        let dockState: PickyHUDDockMeetingState
        let cardPanel: PickyMeetingCardPanelController

        var card: PickyMeetingCardPresentation? { cardPanel.model.presentation }
        var callbacks: PickyMeetingCardCallbacks { cardPanel.model.callbacks }
    }

    private final class OpenedPages { var ids: [String] = [] }

    private func makeRig(_ meetings: [PickyMeetingSummary], openedPages: OpenedPages = OpenedPages()) -> Rig {
        let sent = Sent()
        let store = PickyMeetingStore(environment: .init(send: { sent.commands.append($0) }, log: { _ in }, commandTimeout: .milliseconds(50)))
        let progress = PickyGroqProgressStore(directory: FileManager.default.temporaryDirectory.appendingPathComponent("PickyMeetingHUDControllerTests-\(UUID().uuidString)"))
        let coordinator = PickyMeetingCoordinator(store: store, capture: IdleCapture(), transcriber: NoTranscriber(), groqProgress: progress)
        let dockState = PickyHUDDockMeetingState()
        let cardPanel = PickyMeetingCardPanelController(environment: .init(
            openingDisplay: { nil },
            anchor: { _ in .disconnected },
            makeHostingView: { _ in NSView() },
            dockVisibilityChanges: Empty<Void, Never>(completeImmediately: false).eraseToAnyPublisher()
        ))
        let handoffWindow = PickyMeetingHandoffWindowController(environment: .init(makeHostingView: { _ in NSView() }))
        let now = now
        let controller = PickyMeetingHUDController(
            store: store, coordinator: coordinator, dockState: dockState, cardPanel: cardPanel, handoffWindow: handoffWindow,
            environment: .init(pickleTitle: { _ in nil }, focusPickle: { _ in }, openMeetingPage: { openedPages.ids.append($0) }, reportProblem: { _ in }, now: { now })
        )
        store.apply(PickyMeetingsSnapshot(revision: 1, meetings: meetings, settings: PickyMeetingSettings(transcriber: PickyMeetingTranscriber.apple)))
        controller.refresh()
        return Rig(controller: controller, store: store, sent: sent, dockState: dockState, cardPanel: cardPanel)
    }

    private func meeting(_ id: String, _ status: PickyMeetingStatus = .planned, startsIn: TimeInterval, autoRecord: Bool? = nil) -> PickyMeetingSummary {
        PickyMeetingSummary(
            id: id, title: "Meeting \(id)", source: status == .planned ? .planned : .recorded, status: status,
            startedAt: status == .planned ? nil : now.addingTimeInterval(startsIn),
            event: PickyMeetingCalendarEvent(title: "Meeting \(id)", start: now.addingTimeInterval(startsIn)),
            autoRecord: autoRecord, createdAt: Date(timeIntervalSince1970: 0), updatedAt: Date(timeIntervalSince1970: 100)
        )
    }

    /// The commands of one type the store handed to the connection, once the controller's command task has run.
    private func commands(_ rig: Rig, _ type: PickyCommandType) async -> [PickyCommandEnvelope] {
        for _ in 0..<200 {
            await rig.store.settleForTesting()
            if rig.sent.commands.contains(where: { $0.type == type }) { break }
            try? await Task.sleep(for: .milliseconds(5))
        }
        return rig.sent.commands.filter { $0.type == type }
    }

    // MARK: - Before the recording

    @Test func sayingNoClosesTheCardAndTheDockRowAndTurnsAutoRecordOff() async throws {
        let rig = makeRig([meeting("m", startsIn: 300, autoRecord: true)])
        #expect(rig.dockState.presentation?.meetingID == "m")
        rig.controller.openCard("m")
        guard case .upcoming? = rig.card?.phase else { Issue.record("expected the card before the recording"); return }

        rig.callbacks.onDeclineRecording()

        let off = try #require(await commands(rig, .setMeetingAutoRecord).first)
        #expect(off.meetingId == "m" && off.on == false)
        #expect(rig.card == nil)
        #expect(rig.dockState.presentation == nil)
    }

    @Test func sayingNoOnTheDockRowDoesTheSameAsSayingNoOnTheCard() async throws {
        let rig = makeRig([meeting("m", startsIn: 300, autoRecord: true)])
        rig.controller.openCard("m")
        let row = try #require(rig.dockState.presentation)
        #expect(PickyHUDDockMeetingPolicy.content(for: row).buttons.map(\.role) == [.decline, .start])

        row.onDecline()

        let off = try #require(await commands(rig, .setMeetingAutoRecord).first)
        #expect(off.meetingId == "m" && off.on == false)
        #expect(rig.card == nil && rig.dockState.presentation == nil)
    }

    @Test func sayingNoToAMeetingThatDoesNotRecordByItselfSendsNothing() async {
        let rig = makeRig([meeting("m", startsIn: 300)])
        rig.controller.openCard("m")
        rig.callbacks.onDeclineRecording()
        try? await Task.sleep(for: .milliseconds(50))
        await rig.store.settleForTesting()
        #expect(rig.sent.commands.isEmpty)
        #expect(rig.card == nil && rig.dockState.presentation == nil)
    }

    @Test func startingFromTheCardRecordsThatPlannedMeeting() async throws {
        let rig = makeRig([meeting("m", startsIn: 300)])
        rig.controller.openCard("m")
        rig.callbacks.onStartRecording()
        let start = try #require(await commands(rig, .startMeetingRecording).first)
        #expect(start.meetingId == "m" && start.switchRecording == nil)
    }

    @Test func theSwitchOnTheCardTurnsAutoRecordOnForThatMeeting() async throws {
        let rig = makeRig([meeting("m", startsIn: 3_600)])
        rig.controller.openCard("m")
        rig.callbacks.onSetAutoRecord(true)
        let on = try #require(await commands(rig, .setMeetingAutoRecord).first)
        #expect(on.meetingId == "m" && on.on == true)
    }

    @Test func theDockRowOfAMeetingAboutToStartOpensItsCard() {
        let rig = makeRig([meeting("m", startsIn: 300)])
        #expect(rig.card == nil)
        rig.dockState.presentation?.onOpen()
        #expect(rig.card?.meetingID == "m")
    }

    // MARK: - After the recording: rows retire without a dismiss button

    private func finished(_ status: PickyMeetingStatus, notesUnread: Bool = false) -> PickyMeetingSummary {
        PickyMeetingSummary(
            id: "m", title: "Meeting m", source: .recorded, status: status, notesUnread: notesUnread,
            createdAt: Date(timeIntervalSince1970: 0), updatedAt: Date(timeIntervalSince1970: 100))
    }

    private func settle(_ rig: Rig, _ meeting: PickyMeetingSummary, revision: Int) {
        rig.store.apply(PickyMeetingsSnapshot(revision: revision, meetings: [meeting], settings: PickyMeetingSettings(transcriber: PickyMeetingTranscriber.apple)))
        rig.controller.refresh()
    }

    @Test func finishedNotesLeaveTheDockOnceReadButStayWhileTheirCardIsOpen() {
        let rig = makeRig([finished(.summarizing)])
        guard case .summarizing? = rig.dockState.presentation?.phase else { Issue.record("expected the progress row"); return }

        settle(rig, finished(.ready, notesUnread: true), revision: 2)
        guard case .ready? = rig.dockState.presentation?.phase else { Issue.record("expected the ready row"); return }

        // Opening the card reads the notes, but the row the user clicked must not vanish under the open card.
        rig.controller.openCard("m")
        settle(rig, finished(.ready, notesUnread: false), revision: 3)
        #expect(rig.dockState.presentation?.meetingID == "m")

        rig.cardPanel.onClose?()
        #expect(rig.dockState.presentation == nil)
    }

    @Test func notesReadElsewhereLeaveTheDockAtOnce() {
        let rig = makeRig([finished(.summarizing)])
        settle(rig, finished(.ready, notesUnread: true), revision: 2)
        #expect(rig.dockState.presentation != nil)
        settle(rig, finished(.ready, notesUnread: false), revision: 3)
        #expect(rig.dockState.presentation == nil)
    }

    @Test func aFailedMeetingsRowOpensItsHubPageAndRetiresWhileARetryStillShowsItsNotes() {
        let opened = OpenedPages()
        let rig = makeRig([finished(.summarizing)], openedPages: opened)
        settle(rig, finished(.failed), revision: 2)
        guard case .failed? = rig.dockState.presentation?.phase else { Issue.record("expected the failed row"); return }

        rig.dockState.presentation?.onOpen()
        #expect(opened.ids == ["m"])
        #expect(rig.dockState.presentation == nil)

        // The retry makes notes: that is a new row, not the failure the user already saw.
        settle(rig, finished(.summarizing), revision: 3)
        settle(rig, finished(.ready, notesUnread: true), revision: 4)
        guard case .ready? = rig.dockState.presentation?.phase else { Issue.record("expected the ready row after the retry"); return }
    }

    // MARK: - While recording

    @Test func theQuestionAboutTheNextMeetingGoesAwayOnKeepRecordingAndEndsTheRecordingOnSwitch() async throws {
        let rig = makeRig([meeting("rec", .recording, startsIn: -600), meeting("next", startsIn: 30)])
        rig.controller.openCard("rec")
        #expect(rig.card?.handover == PickyMeetingCardHandover(nextMeetingID: "next", nextTitle: "Meeting next"))

        rig.callbacks.onKeepRecording("next")
        #expect(rig.card?.handover == nil)
        try await Task.sleep(for: .milliseconds(50))
        await rig.store.settleForTesting()
        #expect(rig.sent.commands.isEmpty)

        let again = makeRig([meeting("rec", .recording, startsIn: -600), meeting("next", startsIn: 30)])
        again.controller.openCard("rec")
        again.callbacks.onSwitchRecording("next")
        let start = try #require(await commands(again, .startMeetingRecording).first)
        #expect(start.meetingId == "next" && start.switchRecording == true)
    }

    @Test func theDockRowThatAsksAboutTheNextMeetingBelongsToTheRecordingAndItsButtonsAnswerForTheNextMeeting() async throws {
        let rig = makeRig([meeting("rec", .recording, startsIn: -600), meeting("next", startsIn: 30)])
        let row = try #require(rig.dockState.presentation)
        #expect(row.meetingID == "rec" && row.title == "Meeting rec")
        guard case .handover(_, let nextTitle) = row.phase else { Issue.record("expected the handover phase, got \(row.phase)"); return }
        #expect(nextTitle == "Meeting next")

        row.onSwitch()
        let start = try #require(await commands(rig, .startMeetingRecording).first)
        #expect(start.meetingId == "next" && start.switchRecording == true)
    }

    @Test func keepingTheRecordingFromTheDockRowTakesTheQuestionAway() {
        let rig = makeRig([meeting("rec", .recording, startsIn: -600), meeting("next", startsIn: 30)])
        rig.dockState.presentation?.onContinue()
        guard case .recording? = rig.dockState.presentation?.phase else {
            Issue.record("expected the plain recording row, got \(String(describing: rig.dockState.presentation?.phase))")
            return
        }
        #expect(rig.sent.commands.isEmpty)
    }

    @Test func theDockRowThatAsksAboutTheNextMeetingOpensTheRecordingsCard() {
        let rig = makeRig([meeting("rec", .recording, startsIn: -600), meeting("next", startsIn: 30)])
        rig.dockState.presentation?.onOpen()
        #expect(rig.card?.meetingID == "rec")
        #expect(rig.card?.handover?.nextMeetingID == "next")
    }
}
