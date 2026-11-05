//
//  PickyMeetingStoreTests.swift
//  PickyTests
//
//  What the app does with the Host's meetings: keeps the newest snapshot, loads the meeting the user selects, gives every user
//  command an answer or the reason it has none, hands the Host's capture and transcription requests to the worker, and sends the
//  worker's reports. The Host is played by the test: it reads what the store sent and answers with the events the Host sends.
//

import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyMeetingStoreTests {
    private final class Sent {
        var commands: [PickyCommandEnvelope] = []
        var failure: Error?
        func types() -> [PickyCommandType] { commands.map(\.type) }
    }

    private struct SendFailure: Error {}

    private func makeStore(timeout: Duration = .seconds(30)) -> (PickyMeetingStore, Sent) {
        let sent = Sent()
        let store = PickyMeetingStore(environment: .init(
            send: { command in
                if let failure = sent.failure { throw failure }
                sent.commands.append(command)
            },
            log: { _ in },
            commandTimeout: timeout
        ))
        return (store, sent)
    }

    private func summary(_ id: String, _ status: PickyMeetingStatus = .ready, updatedAt: TimeInterval = 100, source: PickyMeetingSource = .recorded) -> PickyMeetingSummary {
        PickyMeetingSummary(id: id, title: "Meeting \(id)", source: source, status: status, createdAt: Date(timeIntervalSince1970: 0), updatedAt: Date(timeIntervalSince1970: updatedAt))
    }

    private func snapshot(_ revision: Int, _ meetings: [PickyMeetingSummary], transcriber: String = PickyMeetingTranscriber.apple) -> PickyMeetingsSnapshot {
        PickyMeetingsSnapshot(revision: revision, meetings: meetings, settings: PickyMeetingSettings(transcriber: transcriber))
    }

    /// Waits until the store handed a command to the connection, then returns it.
    private func nextCommand(_ store: PickyMeetingStore, _ sent: Sent, after count: Int) async throws -> PickyCommandEnvelope {
        for _ in 0..<200 {
            await store.settleForTesting()
            if sent.commands.count > count { return sent.commands[count] }
            await Task.yield()
        }
        throw Failure.nothingSent
    }

    private enum Failure: Error { case nothingSent }

    // MARK: - Snapshot

    @Test func aStaleSnapshotDoesNotReplaceANewerOne() {
        let (store, _) = makeStore()
        store.apply(snapshot(5, [summary("a")]))
        store.apply(snapshot(4, [summary("a"), summary("b")]))
        #expect(store.meetings.map(\.id) == ["a"])
        store.apply(snapshot(6, [summary("a"), summary("b")]))
        #expect(store.meetings.map(\.id) == ["a", "b"])
    }

    @Test func theRecordingMeetingIsTheOneBeingCaptured() {
        let (store, _) = makeStore()
        #expect(store.hasSnapshot == false && store.recordingMeeting == nil)
        store.apply(snapshot(1, [summary("a"), summary("b", .paused), summary("c", .planned)]))
        #expect(store.hasSnapshot)
        #expect(store.recordingMeeting?.id == "b")
        store.apply(snapshot(2, [summary("a"), summary("b", .transcribing)]))
        #expect(store.recordingMeeting == nil)
    }

    @Test func connectionLossForgetsEverythingTheHostSaid() {
        let (store, _) = makeStore()
        store.apply(snapshot(9, [summary("a")], transcriber: PickyMeetingTranscriber.groqTurbo))
        store.select("a")
        store.connectionLost()
        #expect(store.meetings.isEmpty && store.settings == nil && !store.hasSnapshot)
        // The Host numbers revisions again after a restart; its first snapshot must be taken.
        store.apply(snapshot(1, [summary("z")]))
        #expect(store.meetings.map(\.id) == ["z"])
    }

    // MARK: - Unread notes

    /// The menu bar and the Hub count finished notes the user has not opened; opening them sends one command, however often the
    /// card or the page looks again before the Host's next snapshot says they are read.
    @Test func unreadNotesAreCountedAndMarkedReadOnce() async throws {
        let (store, sent) = makeStore()
        func meeting(_ id: String, _ status: PickyMeetingStatus, unread: Bool) -> PickyMeetingSummary {
            PickyMeetingSummary(id: id, title: id, source: .recorded, status: status, notesUnread: unread, createdAt: Date(timeIntervalSince1970: 0))
        }
        store.apply(snapshot(1, [meeting("a", .ready, unread: true), meeting("b", .ready, unread: false), meeting("c", .summarizing, unread: true)]))
        #expect(store.unreadNotesCount == 1)

        store.markNotesRead("b")
        store.markNotesRead("a")
        store.markNotesRead("a")
        let command = try await nextCommand(store, sent, after: 0)
        #expect(command.type == .markMeetingNotesRead && command.meetingId == "a")
        await store.settleForTesting()
        #expect(sent.types() == [.markMeetingNotesRead])

        store.apply(snapshot(2, [meeting("a", .ready, unread: false), meeting("b", .ready, unread: false)]))
        #expect(store.unreadNotesCount == 0)
        // Notes written again are new again.
        store.apply(snapshot(3, [meeting("a", .ready, unread: true), meeting("b", .ready, unread: false)]))
        store.markNotesRead("a")
        _ = try await nextCommand(store, sent, after: 1)
    }

    // MARK: - Selection

    @Test func selectingAMeetingAsksForItInFullAndKeepsTheAnswer() async throws {
        let (store, sent) = makeStore()
        let ready = summary("a")
        store.apply(snapshot(1, [ready]))
        store.select("a")
        let ask = try await nextCommand(store, sent, after: 0)
        #expect(ask.type == .getMeeting && ask.meetingId == "a")
        store.apply(.commandResult(PickyMeetingCommandResult(commandId: ask.id, meeting: PickyMeetingDetail(summary: ready, folder: "/m/a"))))
        await Task.yield()
        #expect(store.selectedDetail?.folder == "/m/a")
        // The same snapshot again does not ask again; a meeting the Host changed (newer `updatedAt`) is asked for again.
        store.apply(snapshot(2, [ready]))
        await store.settleForTesting()
        #expect(sent.commands.count == 1)
        store.apply(snapshot(3, [summary("a", updatedAt: 200)]))
        let second = try await nextCommand(store, sent, after: 1)
        #expect(second.type == .getMeeting)
    }

    @Test func aMeetingTheHostDroppedIsNoLongerSelected() {
        let (store, _) = makeStore()
        store.apply(snapshot(1, [summary("a"), summary("b")]))
        store.select("a")
        store.apply(snapshot(2, [summary("b")]))
        #expect(store.selectedMeetingID == nil && store.selectedSummary == nil)
    }

    // MARK: - Commands and their answers

    @Test func aCommandReturnsWhatTheHostAnswered() async throws {
        let (store, sent) = makeStore()
        let call = Task { try await store.get("latest") }
        let command = try await nextCommand(store, sent, after: 0)
        #expect(command.type == .getMeeting && command.meetingId == "latest")
        let detail = PickyMeetingDetail(summary: summary("a"), folder: "/m/a")
        store.apply(.commandResult(PickyMeetingCommandResult(commandId: command.id, meeting: detail)))
        #expect(try await call.value == detail)
        #expect(store.details["a"] == detail)
    }

    @Test func eachCallGetsItsOwnAnswerWhateverTheOrder() async throws {
        let (store, sent) = makeStore()
        let first = Task { try await store.search("가격") }
        let second = Task { try await store.transcript("a") }
        let one = try await nextCommand(store, sent, after: 0)
        let two = try await nextCommand(store, sent, after: 1)
        let secondCommand = one.type == .getMeetingTranscript ? one : two
        let firstCommand = one.type == .searchMeetings ? one : two
        let segment = PickyMeetingSegment(startMs: 1000, endMs: 2000, text: "안녕")
        store.apply(.commandResult(PickyMeetingCommandResult(commandId: secondCommand.id, segments: [segment])))
        store.apply(.commandResult(PickyMeetingCommandResult(commandId: firstCommand.id, hits: [])))
        #expect(try await second.value == [segment])
        #expect(try await first.value.isEmpty)
    }

    @Test func aRefusalReachesTheCallerWithTheHostsCode() async throws {
        let (store, sent) = makeStore()
        let call = Task { try await store.startRecording(title: "주간 1:1") }
        let command = try await nextCommand(store, sent, after: 0)
        #expect(command.switchRecording == nil)
        #expect(store.handleError(commandID: command.id, code: "meetingRecordingBusy", message: "Another meeting is recording"))
        do {
            _ = try await call.value
            Issue.record("the call should have thrown")
        } catch let error as PickyMeetingCommandError {
            #expect(error == .refused(code: "meetingRecordingBusy", message: "Another meeting is recording"))
            #expect(error.isRecordingBusy)
        }
    }

    @Test func startingAgainWithSwitchRecordingAsksTheHostToHandTheRunningOneToTranscription() async throws {
        let (store, sent) = makeStore()
        let call = Task { try await store.startRecording(title: "다음 회의", switchRecording: true) }
        let command = try await nextCommand(store, sent, after: 0)
        #expect(command.type == .startMeetingRecording && command.switchRecording == true)
        store.apply(.commandResult(PickyMeetingCommandResult(commandId: command.id, meeting: PickyMeetingDetail(summary: summary("n", .recording)))))
        #expect(try await call.value.summary.status == .recording)
    }

    @Test func anErrorForACommandTheStoreDidNotSendIsLeftToOthers() {
        let (store, _) = makeStore()
        #expect(store.handleError(commandID: "cmd-other", code: "invalidCommand", message: "x") == false)
        #expect(store.handleError(commandID: nil, code: "invalidCommand", message: "x") == false)
        #expect(PickyMeetingCommandID.owns(PickyCommandEnvelope.getMeeting("a").id))
    }

    @Test func importingReportsAFileTheHostHadAlready() async throws {
        let (store, sent) = makeStore()
        let call = Task { try await store.importFile(path: "/Users/me/a.m4a") }
        let command = try await nextCommand(store, sent, after: 0)
        #expect(command.type == .importMeeting && command.path == "/Users/me/a.m4a")
        let existing = PickyMeetingDetail(summary: summary("old", .ready, source: .imported))
        store.apply(.commandResult(PickyMeetingCommandResult(commandId: command.id, meeting: existing, duplicate: true)))
        let result = try await call.value
        #expect(result.duplicate && result.meeting.id == "old")
    }

    @Test func handingOffReturnsThePicklesTheHostStarted() async throws {
        let (store, sent) = makeStore()
        let call = Task { try await store.handOff("a", numbers: [2, 3], mode: .group, cwd: "/work") }
        let command = try await nextCommand(store, sent, after: 0)
        #expect(command.numbers == [2, 3] && command.mode == .group && command.cwd == "/work")
        let pickles = [PickyMeetingHandedOffPickle(numbers: [2, 3], sessionId: "session-1")]
        store.apply(.commandResult(PickyMeetingCommandResult(commandId: command.id, pickles: pickles)))
        #expect(try await call.value == pickles)
    }

    /// The Host answers checking an action off with the meeting's actions and no meeting; the Hub showed "could not do it" for that.
    @Test func checkingAnActionOffSucceedsWithTheActionsTheHostAnswers() async throws {
        let (store, sent) = makeStore()
        let call = Task { try await store.setActionDone("a", number: 3, done: true) }
        let command = try await nextCommand(store, sent, after: 0)
        #expect(command.type == .setMeetingActionDone && command.meetingId == "a")
        let actions = [PickyMeetingAction(meetingId: "a", number: 3, title: "Check laptops", kind: .mine, status: .done, updatedAt: Date(timeIntervalSince1970: 0))]
        store.apply(.commandResult(PickyMeetingCommandResult(commandId: command.id, actions: actions)))
        #expect(try await call.value == actions)
    }

    @Test func aResultWithoutTheMeetingACommandIsForIsNotTakenForSuccess() async throws {
        let (store, sent) = makeStore()
        let call = Task { try await store.pauseRecording() }
        let command = try await nextCommand(store, sent, after: 0)
        store.apply(.commandResult(PickyMeetingCommandResult(commandId: command.id)))
        do {
            _ = try await call.value
            Issue.record("the call should have thrown")
        } catch {
            #expect(error as? PickyMeetingCommandError == .malformedResult)
        }
    }

    @Test func aCommandThatCouldNotBeSentFailsRatherThanWaiting() async {
        let (store, sent) = makeStore()
        sent.failure = SendFailure()
        do {
            _ = try await store.list()
            Issue.record("the call should have thrown")
        } catch {
            guard case .notSent = error as? PickyMeetingCommandError else { Issue.record("wrong error \(error)"); return }
        }
    }

    @Test func losingTheConnectionEndsEveryCallThatWasWaiting() async throws {
        let (store, sent) = makeStore()
        let call = Task { try await store.get("a") }
        _ = try await nextCommand(store, sent, after: 0)
        store.connectionLost()
        do {
            _ = try await call.value
            Issue.record("the call should have thrown")
        } catch {
            #expect(error as? PickyMeetingCommandError == .disconnected)
        }
    }

    @Test func aCommandTheHostNeverAnswersTimesOut() async {
        let (store, _) = makeStore(timeout: .milliseconds(50))
        do {
            _ = try await store.delete("a")
            Issue.record("the call should have thrown")
        } catch {
            #expect(error as? PickyMeetingCommandError == .timedOut)
        }
    }

    // MARK: - Settings

    @Test func theTranscriberChoiceShowsAtOnceAndComesBackWhenTheHostRefuses() async throws {
        let (store, sent) = makeStore()
        store.apply(snapshot(1, [], transcriber: PickyMeetingTranscriber.apple))
        store.setTranscriber(PickyMeetingTranscriber.groqTurbo)
        #expect(store.settings?.transcriber == PickyMeetingTranscriber.groqTurbo)
        let command = try await nextCommand(store, sent, after: 0)
        #expect(command.type == .setMeetingSettings && command.transcriber == PickyMeetingTranscriber.groqTurbo)
        #expect(store.handleError(commandID: command.id, code: "meetingInvalid", message: "bad"))
        for _ in 0..<100 where store.settings?.transcriber != PickyMeetingTranscriber.apple { await Task.yield() }
        #expect(store.settings?.transcriber == PickyMeetingTranscriber.apple)
        #expect(store.settingsChangeFailed)
    }

    @Test func theHostsSnapshotIsTheFinalWordOnTheTranscriber() async throws {
        let (store, sent) = makeStore()
        store.apply(snapshot(1, [], transcriber: PickyMeetingTranscriber.apple))
        store.setTranscriber(PickyMeetingTranscriber.groqAccurate)
        let command = try await nextCommand(store, sent, after: 0)
        store.apply(.commandResult(PickyMeetingCommandResult(commandId: command.id, settings: PickyMeetingSettings(transcriber: PickyMeetingTranscriber.groqAccurate))))
        store.apply(snapshot(2, [], transcriber: PickyMeetingTranscriber.groqAccurate))
        #expect(store.settings?.transcriber == PickyMeetingTranscriber.groqAccurate)
        #expect(!store.settingsChangeFailed)
    }

    // MARK: - The worker

    @MainActor
    private final class Worker: PickyMeetingWorkerHandling {
        var received: [String] = []
        func meetingCaptureRequested(_ request: PickyMeetingCaptureRequest) { received.append("capture:\(request.meetingId):\(request.action.rawValue):\(request.generation)") }
        func meetingTranscriptionRequested(_ request: PickyMeetingTranscriptionRequest) { received.append("transcribe:\(request.meetingId):\(request.runId)") }
        func meetingTranscriptionCancelled(_ request: PickyMeetingTranscriptionCancelRequest) { received.append("cancel:\(request.meetingId):\(request.runId ?? "all")") }
        func meetingRecoveryRequested(_ request: PickyMeetingRecoveryRequest) { received.append("recover:\(request.meetings.map(\.meetingId).joined(separator: ","))") }
    }

    private func captureRequest(_ id: String, _ action: PickyMeetingCaptureAction, generation: Int = 1) -> PickyMeetingEvent {
        .captureRequested(PickyMeetingCaptureRequest(meetingId: id, generation: generation, action: action, folder: "/m/\(id)", title: id))
    }

    @Test func requestsThatArriveBeforeTheWorkerIsSetAreDeliveredInOrderOnce() {
        let (store, _) = makeStore()
        store.apply(.recoveryRequested(PickyMeetingRecoveryRequest(meetings: [PickyMeetingRecoveryItem(meetingId: "a", generation: 1, folder: "/m/a")])))
        store.apply(captureRequest("b", .start, generation: 2))
        let worker = Worker()
        store.worker = worker
        #expect(worker.received == ["recover:a", "capture:b:start:2"])
        store.apply(captureRequest("b", .stop, generation: 2))
        #expect(worker.received.last == "capture:b:stop:2")
        // Setting the same worker again does not replay what it already got.
        store.worker = worker
        #expect(worker.received.count == 3)
    }

    @Test func aCancelledTranscriptionReachesTheWorkerAfterTheRequestItCancels() {
        let (store, _) = makeStore()
        let worker = Worker()
        store.worker = worker
        store.apply(.transcriptionCancelled(PickyMeetingTranscriptionCancelRequest(meetingId: "a", runId: "run-1")))
        store.apply(.transcriptionCancelled(PickyMeetingTranscriptionCancelRequest(meetingId: "b")))
        #expect(worker.received == ["cancel:a:run-1", "cancel:b:all"])
    }

    @Test func requestsFromAConnectionThatEndedAreNotReplayedToALaterWorker() {
        let (store, _) = makeStore()
        store.apply(captureRequest("a", .start))
        store.connectionLost()
        let worker = Worker()
        store.worker = worker
        #expect(worker.received.isEmpty)
    }

    @Test func theWorkersReportsGoToTheHostInTheOrderTheyWereMade() async throws {
        let (store, sent) = makeStore()
        let file = PickyMeetingAudioFile(role: .system, path: "/m/a/audio/system.m4a", bytes: 10)
        try await store.reportCapture("a", generation: 2, state: .started)
        try await store.reportCapture("a", generation: 2, state: .finished, files: [file], interrupted: true)
        try await store.submitTranscript("a", generation: 2, runID: "run-1", durationMs: 5000, segments: [PickyMeetingSegment(startMs: 0, endMs: 1000, text: "hi")])
        try await store.failTranscript("a", generation: 2, runID: "run-2", error: "budget", retryAt: Date(timeIntervalSince1970: 1000))
        #expect(sent.types() == [.reportMeetingCapture, .reportMeetingCapture, .submitMeetingTranscript, .failMeetingTranscript])
        #expect(sent.commands[0].state == .started && sent.commands[0].generation == 2)
        #expect(sent.commands[1].state == .finished && sent.commands[1].files == [file] && sent.commands[1].interrupted == true)
        #expect(sent.commands[2].runId == "run-1" && sent.commands[2].durationMs == 5000)
        #expect(sent.commands[3].runId == "run-2" && sent.commands[3].retryAt == Date(timeIntervalSince1970: 1000))
    }

    @Test func aReportTheConnectionCouldNotTakeThrowsSoTheWorkerCanKeepIt() async {
        let (store, sent) = makeStore()
        sent.failure = SendFailure()
        do {
            try await store.reportCapture("a", generation: 1, state: .failed, error: "no permission")
            Issue.record("the report should have thrown")
        } catch {
            #expect(error is SendFailure)
        }
    }

    // MARK: - Memos and the Apple remainder

    @Test func addingAMemoSendsItsWordsAndPositionAndReturnsTheMeetingWithIt() async throws {
        let (store, sent) = makeStore()
        let call = Task { try await store.addMemo("a", text: "가격표 다시", atMs: 12_000) }
        let command = try await nextCommand(store, sent, after: 0)
        #expect(command.type == .addMeetingMemo && command.meetingId == "a" && command.text == "가격표 다시" && command.atMs == 12_000)
        let detail = PickyMeetingDetail(summary: summary("a"), memo: "- 00:12 가격표 다시")
        store.apply(.commandResult(PickyMeetingCommandResult(commandId: command.id, meeting: detail)))
        #expect(try await call.value.memo == "- 00:12 가격표 다시")
        #expect(store.details["a"]?.memo == "- 00:12 가격표 다시")
    }

    @Test func savingTheMemoSendsTheTextAndTheMemoItWasEditedFrom() async throws {
        let (store, sent) = makeStore()
        let call = Task { try await store.setMemo("a", text: "- [x] 가격표", base: "- [ ] 가격표") }
        let command = try await nextCommand(store, sent, after: 0)
        #expect(command.type == .setMeetingMemo && command.meetingId == "a" && command.text == "- [x] 가격표" && command.base == "- [ ] 가격표")
        store.apply(.commandResult(PickyMeetingCommandResult(commandId: command.id, meeting: PickyMeetingDetail(summary: summary("a"), memo: "- [x] 가격표"))))
        #expect(try await call.value.memo == "- [x] 가격표")
    }

    @Test func finishingAWaitingGroqRunWithAppleIsOneCommandAndTheHostsRefusalReachesTheCaller() async throws {
        let (store, sent) = makeStore()
        let call = Task { try await store.finishTranscriptWithApple("a") }
        let command = try await nextCommand(store, sent, after: 0)
        #expect(command.type == .finishMeetingTranscriptWithApple && command.meetingId == "a")
        #expect(store.handleError(commandID: command.id, code: "meetingWrongState", message: "not waiting"))
        do {
            _ = try await call.value
            Issue.record("expected a refusal")
        } catch let error as PickyMeetingCommandError {
            #expect(error.meetingCode == .meetingWrongState)
        }
    }

    @Test func importingATextTranscriptSendsNoTranscriber() async throws {
        let (store, sent) = makeStore()
        let call = Task { try await store.importFile(path: "/Users/me/회의록.vtt") }
        let command = try await nextCommand(store, sent, after: 0)
        #expect(command.type == .importMeeting && command.path == "/Users/me/회의록.vtt" && command.transcriber == nil)
        store.apply(.commandResult(PickyMeetingCommandResult(commandId: command.id, meeting: PickyMeetingDetail(summary: summary("t", .summarizing, source: .imported)))))
        #expect(try await call.value.meeting.id == "t")
    }
}
