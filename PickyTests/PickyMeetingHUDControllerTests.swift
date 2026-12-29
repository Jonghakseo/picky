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

    /// A conversation engine that runs one meeting and does nothing; the test sets what its live state shows.
    private final class TalkingEngine: PickyMeetingConversing {
        let live = PickyConversationLive()
        var activeMeetingID: String?
        var onUtterance: ((PickyConversationUtterance) -> Void)?
        var onSpoken: ((PickyConversationSpoken) -> Void)?
        var onCancelReply: ((PickyConversationCancel) -> Void)?
        var onSilence: (() -> Void)?
        var onUnexpectedStop: ((Error) -> Void)?
        func start(_ request: PickyConversationStart) async throws {}
        func pause() async {}
        func resume(turn: Int, replyPending: Bool) async throws {}
        func stop() async throws -> PickyMeetingCaptureResult { throw PickyMeetingCaptureError.notRecording }
        func receive(_ chunk: PickyConversationReplyChunk) {}
        func submitTyped(_ text: String) {}
        func pushToTalk(_ isDown: Bool) {}
        func holdListening(_ held: Bool) {}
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
    private final class Problems { var said: [String] = [] }

    private func makeRig(
        _ meetings: [PickyMeetingSummary], openedPages: OpenedPages = OpenedPages(), problems: Problems = Problems(),
        cardWindowing: PickyPanelWindowing? = nil,
        commandTimeout: Duration = .milliseconds(50), conversation: (any PickyMeetingConversing)? = nil,
        notesSeenInHub: AnyPublisher<String, Never> = Empty<String, Never>(completeImmediately: false).eraseToAnyPublisher()
    ) -> Rig {
        let sent = Sent()
        let store = PickyMeetingStore(environment: .init(send: { sent.commands.append($0) }, log: { _ in }, commandTimeout: commandTimeout))
        let progress = PickyGroqProgressStore(directory: FileManager.default.temporaryDirectory.appendingPathComponent("PickyMeetingHUDControllerTests-\(UUID().uuidString)"))
        let coordinator = PickyMeetingCoordinator(
            store: store, capture: IdleCapture(), transcriber: NoTranscriber(), groqProgress: progress, conversation: conversation)
        let dockState = PickyHUDDockMeetingState()
        // A display only with a fake window server: the card's panel must not reach the desktop.
        let dock = PickyMeetingCardPanelController.Anchor(
            chrome: CGRect(x: 900, y: 300, width: 60, height: 300), visibleFrame: CGRect(x: 0, y: 0, width: 1000, height: 800), dockSide: .right)
        let cardPanel = PickyMeetingCardPanelController(environment: .init(
            openingDisplay: { cardWindowing == nil ? nil : 1 },
            anchor: { _ in cardWindowing == nil ? .disconnected : .shown(dock) },
            makeHostingView: { _ in NSView() },
            dockVisibilityChanges: Empty<Void, Never>(completeImmediately: false).eraseToAnyPublisher(),
            windowing: cardWindowing ?? .withoutFocus
        ))
        let handoffWindow = PickyMeetingHandoffWindowController(environment: .init(makeHostingView: { _ in NSView() }))
        let now = now
        let controller = PickyMeetingHUDController(
            store: store, coordinator: coordinator, dockState: dockState, cardPanel: cardPanel, handoffWindow: handoffWindow,
            environment: .init(
                pickleTitle: { _ in nil }, focusPickle: { _ in }, openMeetingPage: { openedPages.ids.append($0) },
                reportProblem: { problems.said.append($0) }, notesSeenInHub: notesSeenInHub, now: { now })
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
        #expect(PickyHUDDockMeetingPolicy.content(for: row).buttons.map(\.role).contains(.decline))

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

    @Test func theDockRowShowsAnOpenCardTheUserCannotSeeAgainAndClosesOneTheUserSees() throws {
        var visible = Set<ObjectIdentifier>()
        var offActiveSpace = Set<ObjectIdentifier>()
        let rig = makeRig([meeting("m", startsIn: 300)], cardWindowing: PickyPanelWindowing(
            orderFront: { visible.insert(ObjectIdentifier($0)) },
            orderOut: { visible.remove(ObjectIdentifier($0)) },
            isVisible: { visible.contains(ObjectIdentifier($0)) },
            isOnActiveSpace: { !offActiveSpace.contains(ObjectIdentifier($0)) },
            log: { _ in }
        ))
        let row = try #require(rig.dockState.presentation)
        row.onOpen()
        let first = try #require(rig.cardPanel.panel)
        #expect(rig.cardPanel.isVisible)

        // The user goes to a full-screen app whose Space the card was left off, and clicks the row there.
        offActiveSpace.insert(ObjectIdentifier(first))
        row.onOpen()
        #expect(rig.card?.meetingID == "m")
        #expect(rig.cardPanel.isVisible)
        #expect(rig.cardPanel.panel !== first)

        row.onOpen()
        #expect(rig.card == nil)
        #expect(!rig.cardPanel.isVisible)

        // The New menu and a started recording ask for the card, open or not.
        rig.controller.openCard("m")
        let reopened = try #require(rig.cardPanel.panel)
        offActiveSpace.insert(ObjectIdentifier(reopened))
        rig.controller.openCard("m")
        #expect(rig.cardPanel.isVisible)
        #expect(rig.cardPanel.panel !== reopened)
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

    // MARK: - Virtual meetings

    private func conversation(_ status: PickyMeetingStatus, notesUnread: Bool = false) -> PickyMeetingSummary {
        PickyMeetingSummary(
            id: "v", title: "모의면접", source: .virtual, status: status, notesUnread: notesUnread, hasNotes: true,
            virtual: PickyMeetingVirtual(personaName: "면접관", mode: .pushToTalk),
            createdAt: Date(timeIntervalSince1970: 0), updatedAt: Date(timeIntervalSince1970: 100))
    }

    /// A conversation continued after it had notes keeps them while it talks, and the Host keeps their read state when it writes them
    /// again. The dock still says the new notes are being written, then that they are ready, until the user saw them on the card.
    @Test func aContinuedConversationsNewNotesShowInTheDockUntilTheirCardCloses() {
        let rig = makeRig([conversation(.ready)])
        #expect(rig.dockState.presentation == nil)

        settle(rig, conversation(.recording), revision: 2)
        guard case .conversation? = rig.dockState.presentation?.phase else { Issue.record("expected the conversation row"); return }
        settle(rig, conversation(.summarizing), revision: 3)
        guard case .summarizing? = rig.dockState.presentation?.phase else {
            Issue.record("expected the summarizing row, got \(String(describing: rig.dockState.presentation?.phase))")
            return
        }
        settle(rig, conversation(.ready), revision: 4)
        guard case .ready? = rig.dockState.presentation?.phase else {
            Issue.record("expected the ready row, got \(String(describing: rig.dockState.presentation?.phase))")
            return
        }

        rig.controller.openCard("v")
        rig.cardPanel.onClose?()
        #expect(rig.dockState.presentation == nil)
    }

    /// Brings a continued conversation through another talk to its rewritten notes, whose "정리됐어요" row the dock then shows.
    private func continuedToReadyNotes(_ rig: Rig, extra: [PickyMeetingSummary] = []) {
        for (revision, status) in [(2, PickyMeetingStatus.recording), (3, .summarizing), (4, .ready)] {
            rig.store.apply(PickyMeetingsSnapshot(
                revision: revision, meetings: [conversation(status)] + extra, settings: PickyMeetingSettings(transcriber: PickyMeetingTranscriber.apple)))
            rig.controller.refresh()
        }
    }

    @Test func aContinuedConversationsNotesSeenInTheHubLeaveTheDock() async throws {
        let seen = PassthroughSubject<String, Never>()
        let rig = makeRig([conversation(.ready)], notesSeenInHub: seen.eraseToAnyPublisher())
        continuedToReadyNotes(rig)
        guard case .ready? = rig.dockState.presentation?.phase else { Issue.record("expected the ready row"); return }

        seen.send("other")
        try await Task.sleep(for: .milliseconds(20))
        #expect(rig.dockState.presentation != nil)
        seen.send("v")
        for _ in 0..<200 where rig.dockState.presentation != nil {
            try await Task.sleep(for: .milliseconds(5))
        }
        #expect(rig.dockState.presentation == nil)
    }

    @Test func aContinuedConversationsNotesLeaveTheDockWhenTheCardMovesToAnotherMeeting() {
        let other = PickyMeetingSummary(
            id: "w", title: "다른 회의", source: .recorded, status: .ready, createdAt: Date(timeIntervalSince1970: 0), updatedAt: Date(timeIntervalSince1970: 50))
        let rig = makeRig([conversation(.ready), other])
        continuedToReadyNotes(rig, extra: [other])
        rig.controller.openCard("v")
        #expect(rig.dockState.presentation?.meetingID == "v")

        rig.controller.openCard("w")
        #expect(rig.dockState.presentation == nil)
    }

    /// "이어서 대화" on a finished card goes once while the Host has not answered, and a refusal is said in the app's words.
    @Test func continuingAFinishedConversationSendsOnceAndARefusalIsSaidInTheAppsWords() async throws {
        let problems = Problems()
        let rig = makeRig([conversation(.ready)], problems: problems, commandTimeout: .seconds(30))
        rig.controller.openCard("v")
        rig.callbacks.onContinueConversation()
        rig.callbacks.onContinueConversation()
        let sent = await commands(rig, .continueVirtualMeeting)
        try await Task.sleep(for: .milliseconds(20))
        await rig.store.settleForTesting()
        #expect(rig.sent.commands.filter { $0.type == .continueVirtualMeeting }.count == 1)

        let command = try #require(sent.first)
        #expect(rig.store.handleError(commandID: command.id, code: "meetingWrongState", message: "Meeting is not finished."))
        for _ in 0..<200 where !problems.said.contains(L10n.t("hub.meetings.error.wrongState")) {
            try await Task.sleep(for: .milliseconds(5))
        }
        #expect(problems.said.contains(L10n.t("hub.meetings.error.wrongState")))
        #expect(!problems.said.contains("Meeting is not finished."))

        // Answered: the button takes a press again.
        rig.callbacks.onContinueConversation()
        for _ in 0..<200 where rig.sent.commands.filter({ $0.type == .continueVirtualMeeting }).count < 2 {
            await rig.store.settleForTesting()
            try await Task.sleep(for: .milliseconds(5))
        }
        #expect(rig.sent.commands.filter { $0.type == .continueVirtualMeeting }.count == 2)
    }

    /// The audio device stopping has no place on the card's status line: it is said outside the card, once.
    @Test func theAudioStoppingIsSaidOnceOutsideTheCard() async throws {
        let problems = Problems()
        let engine = TalkingEngine()
        engine.activeMeetingID = "v"
        let rig = makeRig([conversation(.recording)], problems: problems, conversation: engine)
        engine.live.setFailure(.audioStopped("device changed"))
        let said = L10n.t("meeting.virtual.failure.audio")
        for _ in 0..<200 where !problems.said.contains(said) {
            try await Task.sleep(for: .milliseconds(5))
        }
        engine.live.setElapsed(3)
        rig.controller.refresh()
        try await Task.sleep(for: .milliseconds(20))
        #expect(problems.said.filter { $0 == said }.count == 1)
    }

    /// The audio stopping ends the conversation at once; the stop may be done before the HUD looks, and it is still said.
    @Test func theAudioStoppingIsSaidEvenWhenTheStopFinishedFirst() async throws {
        let problems = Problems()
        let engine = TalkingEngine()
        engine.activeMeetingID = "v"
        let rig = makeRig([conversation(.recording)], problems: problems, conversation: engine)
        engine.live.setFailure(.audioStopped("device changed"))
        engine.activeMeetingID = nil
        let said = L10n.t("meeting.virtual.failure.audio")
        for _ in 0..<200 where !problems.said.contains(said) {
            try await Task.sleep(for: .milliseconds(5))
        }
        rig.controller.refresh()
        #expect(problems.said.filter { $0 == said }.count == 1)
    }
}
