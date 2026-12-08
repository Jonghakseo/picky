//
//  PickyMeetingCoordinatorTests.swift
//  PickyTests
//
//  What the app does when the Host asks it to record, transcribe, or recover a meeting: it does the work in the order the
//  requests arrived and reports each outcome with the request's generation. The Host is played by the test, which reads
//  the reports the store sent; the recorder and the transcriber are fakes, because the real ones need the Mac's
//  permissions and audio hardware.
//

import Foundation
import Testing
@testable import Picky

@MainActor
struct PickyMeetingCoordinatorTests {
    private final class Sent {
        var commands: [PickyCommandEnvelope] = []
    }

    private final class FakeCapture: PickyMeetingCapturing {
        let live = PickyMeetingLiveTranscript()
        var onUnexpectedStop: ((PickyMeetingCaptureError) -> Void)?
        private(set) var activeMeetingID: String?
        var startError: Error?
        /// How long `stop()` takes, so a request queued behind it can be seen to wait.
        var stopDelay: Duration = .zero
        private(set) var folders: [String: URL] = [:]

        func start(meetingID: String, folder: URL) async throws {
            if let startError { throw startError }
            if let active = activeMeetingID { throw PickyMeetingCaptureError.alreadyRecording(meetingID: active) }
            activeMeetingID = meetingID
            folders[meetingID] = folder
        }

        func pause() async throws {}
        func resume() async throws {}

        func stop() async throws -> PickyMeetingCaptureResult {
            guard let id = activeMeetingID, let folder = folders[id] else { throw PickyMeetingCaptureError.notRecording }
            try await Task.sleep(for: stopDelay)
            activeMeetingID = nil
            return PickyMeetingCaptureResult(
                files: [PickyMeetingTrackFile(role: .system, url: folder.appendingPathComponent("audio/system.m4a"), bytes: 1_000, durationMs: 60_000)],
                startedAt: Date(timeIntervalSince1970: 1_000), endedAt: Date(timeIntervalSince1970: 1_060), durationMs: 60_000, interrupted: false
            )
        }
    }

    private struct FakeTranscriber: PickyMeetingTranscribing {
        let handler: @Sendable (PickyMeetingTranscriptionJob) async throws -> PickyMeetingTranscriptionOutput
        func transcribe(_ job: PickyMeetingTranscriptionJob) async throws -> PickyMeetingTranscriptionOutput { try await handler(job) }
    }

    private struct Rig {
        let store: PickyMeetingStore
        let sent: Sent
        let capture: FakeCapture
        let coordinator: PickyMeetingCoordinator
        let progress: PickyGroqProgressStore
    }

    private func makeRig(
        transcriber: @escaping @Sendable (PickyMeetingTranscriptionJob) async throws -> PickyMeetingTranscriptionOutput = { _ in throw PickyMeetingTranscriptionError.failed("unused") },
        now: @escaping () -> Date = { Date() },
        liveTextCheckInterval: Duration = .seconds(20)
    ) -> Rig {
        let sent = Sent()
        let store = PickyMeetingStore(environment: .init(send: { sent.commands.append($0) }, log: { _ in }))
        let capture = FakeCapture()
        let progress = PickyGroqProgressStore(directory: FileManager.default.temporaryDirectory.appendingPathComponent("PickyMeetingCoordinatorTests-\(UUID().uuidString)"))
        let coordinator = PickyMeetingCoordinator(
            store: store, capture: capture, transcriber: FakeTranscriber(handler: transcriber), groqProgress: progress,
            now: now, liveTextCheckInterval: liveTextCheckInterval
        )
        return Rig(store: store, sent: sent, capture: capture, coordinator: coordinator, progress: progress)
    }

    private func capture(_ meetingID: String, _ generation: Int, _ action: PickyMeetingCaptureAction, folder: String = "/tmp/picky-meetings/m") -> PickyMeetingCaptureRequest {
        PickyMeetingCaptureRequest(meetingId: meetingID, generation: generation, action: action, folder: folder, title: "Meeting")
    }

    /// Waits until the store sent `count` commands.
    private func waitForReports(_ rig: Rig, _ count: Int) async throws -> [PickyCommandEnvelope] {
        for _ in 0..<500 {
            await rig.store.settleForTesting()
            if rig.sent.commands.count >= count { return rig.sent.commands }
            try await Task.sleep(for: .milliseconds(5))
        }
        throw WaitFailure(count: rig.sent.commands.count)
    }

    private struct WaitFailure: Error { let count: Int }

    // MARK: - Live text for the Host's candidate finder

    private final class TestClock {
        var date = Date(timeIntervalSince1970: 5_000)
        var reads = 0
    }

    private func settingsSnapshot(liveCandidates: Bool) -> PickyMeetingsSnapshot {
        PickyMeetingsSnapshot(revision: 1, meetings: [], settings: PickyMeetingSettings(transcriber: "apple", liveCandidates: liveCandidates))
    }

    @Test func whileRecordingTheFinalLiveLinesGoToTheHostAboutEveryTwoMinutes() async throws {
        let clock = TestClock()
        let rig = makeRig(now: { clock.reads += 1; return clock.date }, liveTextCheckInterval: .milliseconds(10))
        rig.store.apply(settingsSnapshot(liveCandidates: true))
        rig.coordinator.meetingCaptureRequested(capture("a", 7, .start))
        _ = try await waitForReports(rig, 1)

        rig.capture.live.updateElapsed(61, now: 61)
        rig.capture.live.apply(text: "가격표는 제가 보낼게요", isFinal: true, speaker: .me, now: 61)
        // Less than two minutes in: nothing goes out yet.
        let readsBeforeFirstWindow = clock.reads
        try await waitUntil { clock.reads >= readsBeforeFirstWindow + 2 }
        #expect(rig.sent.commands.map(\.type) == [.reportMeetingCapture])

        clock.date.addTimeInterval(125)
        let commands = try await waitForReports(rig, 2)
        let report = commands[1]
        #expect(report.type == .reportMeetingLiveText && report.meetingId == "a" && report.generation == 7)
        #expect(report.lines == .meetingLive([PickyMeetingLiveTextLine(atMs: 61_000, speaker: .me, text: "가격표는 제가 보낼게요")]))

        // The same line is not sent twice.
        clock.date.addTimeInterval(125)
        let readsAfterReport = clock.reads
        try await waitUntil { clock.reads >= readsAfterReport + 2 }
        #expect(rig.sent.commands.count == 2)
    }

    @Test func withCandidatesTurnedOffNothingIsReportedAndNothingWaitsForTheHost() async throws {
        let clock = TestClock()
        let rig = makeRig(now: { clock.date }, liveTextCheckInterval: .milliseconds(10))
        rig.store.apply(settingsSnapshot(liveCandidates: false))
        rig.coordinator.meetingCaptureRequested(capture("a", 1, .start))
        _ = try await waitForReports(rig, 1)
        rig.capture.live.apply(text: "약속", isFinal: true, speaker: .them, now: 10)
        clock.date.addTimeInterval(300)
        try await Task.sleep(for: .milliseconds(120))
        #expect(rig.sent.commands.map(\.type) == [.reportMeetingCapture])
    }

    @Test func endingTheRecordingStopsTheLiveReports() async throws {
        let clock = TestClock()
        let rig = makeRig(now: { clock.date }, liveTextCheckInterval: .milliseconds(10))
        rig.store.apply(settingsSnapshot(liveCandidates: true))
        rig.coordinator.meetingCaptureRequested(capture("a", 1, .start))
        _ = try await waitForReports(rig, 1)
        rig.coordinator.meetingCaptureRequested(capture("a", 1, .stop))
        _ = try await waitForReports(rig, 2)
        rig.capture.live.apply(text: "끝난 뒤의 말", isFinal: true, speaker: .them, now: 10)
        clock.date.addTimeInterval(300)
        try await Task.sleep(for: .milliseconds(120))
        #expect(rig.sent.commands.map(\.type) == [.reportMeetingCapture, .reportMeetingCapture])
    }

    // MARK: - Recording

    @Test func switchingRecordingSavesTheFirstMeetingBeforeTheSecondStarts() async throws {
        let rig = makeRig()
        rig.capture.stopDelay = .milliseconds(60)
        rig.coordinator.meetingCaptureRequested(capture("a", 3, .start, folder: "/tmp/picky-meetings/a"))
        _ = try await waitForReports(rig, 1)
        // The Host sends stop for the old meeting and then start for the new one, back to back.
        rig.coordinator.meetingCaptureRequested(capture("a", 3, .stop, folder: "/tmp/picky-meetings/a"))
        rig.coordinator.meetingCaptureRequested(capture("b", 1, .start, folder: "/tmp/picky-meetings/b"))
        let reports = try await waitForReports(rig, 3)

        #expect(reports.map(\.state) == [.started, .finished, .started])
        #expect(reports.map(\.meetingId) == ["a", "a", "b"])
        #expect(reports.map(\.generation) == [3, 3, 1])
        let finished = reports[1]
        #expect(finished.interrupted == false)
        #expect(finished.files?.map(\.path) == ["/tmp/picky-meetings/a/audio/system.m4a"])
        #expect(finished.startedAt == Date(timeIntervalSince1970: 1_000) && finished.endedAt == Date(timeIntervalSince1970: 1_060))
    }

    @Test func aRecordingThatCannotStartIsReportedFailedInPlainWords() async throws {
        let rig = makeRig()
        rig.capture.startError = PickyMeetingCaptureError.screenRecordingDenied
        rig.coordinator.meetingCaptureRequested(capture("a", 2, .start))
        let report = try await waitForReports(rig, 1)[0]

        #expect(report.state == .failed && report.generation == 2 && report.meetingId == "a")
        let text = try #require(report.error)
        #expect(text.contains("Screen Recording") && text.contains("System Settings"))
    }

    @Test func aRecordingThatEndsOnItsOwnIsSavedAndReportedAsInterrupted() async throws {
        let rig = makeRig()
        rig.coordinator.meetingCaptureRequested(capture("a", 4, .start, folder: "/tmp/picky-meetings/a"))
        _ = try await waitForReports(rig, 1)
        rig.capture.onUnexpectedStop?(.captureFailed("The display went away."))
        let reports = try await waitForReports(rig, 2)

        #expect(reports[1].state == .finished && reports[1].interrupted == true && reports[1].generation == 4)
        #expect(reports[1].files?.count == 1)
        // The user's stop arrives afterwards; the meeting was already reported, so nothing more goes out.
        rig.coordinator.meetingCaptureRequested(capture("a", 4, .stop, folder: "/tmp/picky-meetings/a"))
        try await Task.sleep(for: .milliseconds(50))
        await rig.store.settleForTesting()
        #expect(rig.sent.commands.count == 2)
    }

    // MARK: - Recovery

    @Test func aMeetingWithNothingToRecoverIsReportedFailedWithItsGeneration() async throws {
        let rig = makeRig()
        let empty = FileManager.default.temporaryDirectory.appendingPathComponent("PickyMeetingRecovery-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: empty, withIntermediateDirectories: true)
        rig.coordinator.meetingRecoveryRequested(PickyMeetingRecoveryRequest(meetings: [PickyMeetingRecoveryItem(meetingId: "a", generation: 5, folder: empty.path)]))
        let report = try await waitForReports(rig, 1)[0]

        #expect(report.state == .failed && report.generation == 5 && report.meetingId == "a")
    }

    // MARK: - Transcription

    private func request(
        meetingId: String = "a", runId: String = "run-1", transcriber: String = PickyMeetingTranscriber.apple, remainder: PickyMeetingTranscriptionRemainder? = nil
    ) -> PickyMeetingTranscriptionRequest {
        PickyMeetingTranscriptionRequest(
            meetingId: meetingId, generation: 6, runId: runId, transcriber: transcriber,
            audio: [PickyMeetingAudioFile(role: .system, path: "/tmp/picky-meetings/a/audio/system.m4a", bytes: 10, durationMs: 60_000)],
            vocabulary: ["Maya"], remainder: remainder, speakerCount: 3
        )
    }

    @Test func aFinishedTranscriptGoesToTheHostWithItsSpeakersAndTheUsage() async throws {
        let rig = makeRig(transcriber: { job in
            #expect(job.runID == "run-1" && job.vocabulary == ["Maya"] && job.files.first?.role == .system)
            #expect(job.speakerCount == 3)
            return PickyMeetingTranscriptionOutput(durationMs: 60_000, sentSeconds: 58, segments: [
                PickyMeetingTranscribedSegment(startMs: 0, endMs: 2_000, speaker: .them, text: "Hello"),
                PickyMeetingTranscribedSegment(startMs: 2_000, endMs: 3_000, text: "um", suspect: true),
            ])
        })
        rig.coordinator.meetingTranscriptionRequested(request(transcriber: PickyMeetingTranscriber.groqTurbo))
        let report = try await waitForReports(rig, 1)[0]

        #expect(report.type == .submitMeetingTranscript && report.generation == 6 && report.runId == "run-1")
        #expect(report.durationMs == 60_000 && report.sentSeconds == 58)
        #expect(report.segments == [
            PickyMeetingSegment(startMs: 0, endMs: 2_000, speaker: .them, text: "Hello"),
            PickyMeetingSegment(startMs: 2_000, endMs: 3_000, text: "um", suspect: true),
        ])
    }

    /// Lets a test see whether a fake transcriber started and whether its work was cancelled.
    private nonisolated final class RunProbe: @unchecked Sendable {
        private let lock = NSLock()
        private var started: Set<String> = []
        private var cancelled: Set<String> = []
        func didStart(_ run: String) { lock.withLock { _ = started.insert(run) } }
        func didCancel(_ run: String) { lock.withLock { _ = cancelled.insert(run) } }
        func hasStarted(_ run: String) -> Bool { lock.withLock { started.contains(run) } }
        func wasCancelled(_ run: String) -> Bool { lock.withLock { cancelled.contains(run) } }
    }

    private func waitUntil(_ condition: () -> Bool) async throws {
        for _ in 0..<500 where !condition() { try await Task.sleep(for: .milliseconds(5)) }
        #expect(condition())
    }

    @Test func aCancelledTranscriptionStopsAndNothingIsReportedForIt() async throws {
        let probe = RunProbe()
        let rig = makeRig(transcriber: { job in
            probe.didStart(job.runID)
            do { try await Task.sleep(for: .seconds(60)) } catch { probe.didCancel(job.runID); throw error }
            return PickyMeetingTranscriptionOutput(durationMs: 1, sentSeconds: 0, segments: [])
        })
        rig.coordinator.meetingTranscriptionRequested(request(transcriber: PickyMeetingTranscriber.groqTurbo))
        try await waitUntil { probe.hasStarted("run-1") }

        rig.coordinator.meetingTranscriptionCancelled(PickyMeetingTranscriptionCancelRequest(meetingId: "a", runId: "run-1"))
        try await waitUntil { probe.wasCancelled("run-1") }
        try await Task.sleep(for: .milliseconds(50))
        await rig.store.settleForTesting()

        #expect(rig.sent.commands.isEmpty)
    }

    @Test func aCancelWithoutARunStopsEveryRunOfTheMeetingIncludingOneStillWaiting() async throws {
        let probe = RunProbe()
        let rig = makeRig(transcriber: { job in
            probe.didStart(job.runID)
            do { try await Task.sleep(for: .seconds(60)) } catch { probe.didCancel(job.runID); throw error }
            return PickyMeetingTranscriptionOutput(durationMs: 1, sentSeconds: 0, segments: [])
        })
        rig.coordinator.meetingTranscriptionRequested(request(runId: "run-1"))
        try await waitUntil { probe.hasStarted("run-1") }
        // Different meeting, so the first run is not replaced; it waits in line behind run-1.
        rig.coordinator.meetingTranscriptionRequested(request(meetingId: "b", runId: "run-b"))
        // Both cancels arrive before run-1 unwinds, so run-b is stopped while it is still queued.
        rig.coordinator.meetingTranscriptionCancelled(PickyMeetingTranscriptionCancelRequest(meetingId: "a"))
        rig.coordinator.meetingTranscriptionCancelled(PickyMeetingTranscriptionCancelRequest(meetingId: "b"))
        try await waitUntil { probe.wasCancelled("run-1") }
        try await Task.sleep(for: .milliseconds(100))
        await rig.store.settleForTesting()

        #expect(!probe.hasStarted("run-b"))
        #expect(rig.sent.commands.isEmpty)
    }

    @Test func aNewRequestForTheMeetingCancelsTheRunItReplaces() async throws {
        let probe = RunProbe()
        let rig = makeRig(transcriber: { job in
            probe.didStart(job.runID)
            if job.runID == "run-1" {
                do { try await Task.sleep(for: .seconds(60)) } catch { probe.didCancel(job.runID); throw error }
            }
            return PickyMeetingTranscriptionOutput(durationMs: 5, sentSeconds: 0, segments: [])
        })
        rig.coordinator.meetingTranscriptionRequested(request(runId: "run-1"))
        try await waitUntil { probe.hasStarted("run-1") }
        rig.coordinator.meetingTranscriptionRequested(request(runId: "run-2"))
        let reports = try await waitForReports(rig, 1)
        try await Task.sleep(for: .milliseconds(50))
        await rig.store.settleForTesting()

        #expect(probe.wasCancelled("run-1"))
        #expect(rig.sent.commands.count == 1)
        #expect(reports[0].type == .submitMeetingTranscript && reports[0].runId == "run-2")
    }

    @Test func anExhaustedGroqShareAsksTheHostToTryAgainWhenItRenews() async throws {
        let resumeAt = Date(timeIntervalSince1970: 5_000)
        let rig = makeRig(transcriber: { _ in throw PickyMeetingTranscriptionError.groqBudget(resumeAt: resumeAt) })
        rig.coordinator.meetingTranscriptionRequested(request(transcriber: PickyMeetingTranscriber.groqTurbo))
        let report = try await waitForReports(rig, 1)[0]

        #expect(report.type == .failMeetingTranscript && report.generation == 6 && report.runId == "run-1")
        #expect(report.retryAt == resumeAt)
    }

    @Test func aMissingGroqKeyIsAPlainFailureWithNoRetry() async throws {
        let rig = makeRig(transcriber: { _ in throw PickyMeetingTranscriptionError.groqKeyMissing })
        rig.coordinator.meetingTranscriptionRequested(request(transcriber: PickyMeetingTranscriber.groqTurbo))
        let report = try await waitForReports(rig, 1)[0]

        #expect(report.type == .failMeetingTranscript && report.retryAt == nil)
        #expect(report.error?.contains("Groq API key") == true)
    }

    // MARK: - Finishing a waiting Groq run with Apple

    /// What a fake transcriber saw, read after it ran.
    private nonisolated final class JobBox: @unchecked Sendable {
        private let lock = NSLock()
        private var jobs: [PickyMeetingTranscriptionJob] = []
        func add(_ job: PickyMeetingTranscriptionJob) { lock.withLock { jobs.append(job) } }
        var all: [PickyMeetingTranscriptionJob] { lock.withLock { jobs } }
    }

    /// Two of three planned pieces done: the first 20 minutes, 1190 audio seconds sent.
    private func savedGroqProgress(finishedChunks: Int = 2) -> PickyGroqTranscriptionProgress {
        PickyGroqTranscriptionProgress(
            model: "whisper-large-v3-turbo",
            plan: ["0.0-600.0", "600.0-1200.0", "1200.0-1800.0"],
            finishedChunks: finishedChunks, sentSeconds: 1_190,
            segments: [
                .init(startMs: 1_000, endMs: 5_000, text: "첫 줄", suspect: false),
                .init(startMs: 700_000, endMs: 710_000, text: "스무 분 안의 줄", suspect: true),
            ]
        )
    }

    @Test func theAppleRemainderKeepsWhatGroqDidAndHandsAppleOnlyTheRestInOneRun() async throws {
        let seen = JobBox()
        let rig = makeRig(transcriber: { job in
            seen.add(job)
            // The real transcriber returns the kept lines and Apple's for the rest as one transcript.
            let kept = job.remainder?.keptSegments ?? []
            return PickyMeetingTranscriptionOutput(
                durationMs: 1_800_000, sentSeconds: job.remainder?.sentSeconds ?? 0,
                segments: kept + [PickyMeetingTranscribedSegment(startMs: 1_300_000, endMs: 1_310_000, text: "Apple이 받아쓴 줄")]
            )
        })
        rig.progress.save(savedGroqProgress(), runID: "run-1")
        rig.coordinator.meetingTranscriptionRequested(request(transcriber: PickyMeetingTranscriber.groqTurbo, remainder: .apple))
        let reports = try await waitForReports(rig, 1)
        try await Task.sleep(for: .milliseconds(50))
        await rig.store.settleForTesting()

        let job = try #require(seen.all.first)
        #expect(seen.all.count == 1 && job.transcriber == PickyMeetingTranscriber.apple && job.runID == "run-1")
        #expect(job.remainder?.startMs == 1_200_000)
        #expect(job.remainder?.keptSegments.map(\.text) == ["첫 줄", "스무 분 안의 줄"])
        #expect(job.remainder?.keptSegments.map(\.suspect) == [false, true])
        #expect(job.remainder?.sentSeconds == 1_190)

        // One run goes to the Host: Groq's lines, then Apple's, with the usage Groq already had.
        #expect(rig.sent.commands.count == 1)
        let report = reports[0]
        #expect(report.type == .submitMeetingTranscript && report.runId == "run-1" && report.generation == 6)
        #expect(report.segments?.map(\.text) == ["첫 줄", "스무 분 안의 줄", "Apple이 받아쓴 줄"])
        #expect(report.sentSeconds == 1_190)
        // The kept pieces are used up once the run is whole.
        #expect(rig.progress.savedProgress(runID: "run-1") == nil)
    }

    @Test func theAppleRemainderWithNothingSavedLetsAppleDoTheWholeRecording() async throws {
        let seen = JobBox()
        let rig = makeRig(transcriber: { job in
            seen.add(job)
            return PickyMeetingTranscriptionOutput(durationMs: 60_000, sentSeconds: 0, segments: [])
        })
        rig.coordinator.meetingTranscriptionRequested(request(transcriber: PickyMeetingTranscriber.groqTurbo, remainder: .apple))
        _ = try await waitForReports(rig, 1)

        let job = try #require(seen.all.first)
        #expect(job.transcriber == PickyMeetingTranscriber.apple)
        #expect(job.remainder?.startMs == 0 && job.remainder?.keptSegments.isEmpty == true && job.remainder?.sentSeconds == 0)
    }

    @Test func aRequestWithoutARemainderRunsTheRequestedTranscriberOverTheWholeRecording() async throws {
        let seen = JobBox()
        let rig = makeRig(transcriber: { job in
            seen.add(job)
            return PickyMeetingTranscriptionOutput(durationMs: 60_000, sentSeconds: 0, segments: [])
        })
        // Progress from the same run is Groq's own to resume, not the coordinator's to hand to Apple.
        rig.progress.save(savedGroqProgress(), runID: "run-1")
        rig.coordinator.meetingTranscriptionRequested(request(transcriber: PickyMeetingTranscriber.groqTurbo))
        _ = try await waitForReports(rig, 1)

        let job = try #require(seen.all.first)
        #expect(job.transcriber == PickyMeetingTranscriber.groqTurbo && job.remainder == nil)
        #expect(rig.progress.savedProgress(runID: "run-1") != nil)
    }

    @Test func anAppleRemainderThatFailsKeepsGroqsPiecesForANewTry() async throws {
        let rig = makeRig(transcriber: { _ in throw PickyMeetingTranscriptionError.speechPermissionDenied })
        rig.progress.save(savedGroqProgress(), runID: "run-1")
        rig.coordinator.meetingTranscriptionRequested(request(transcriber: PickyMeetingTranscriber.groqTurbo, remainder: .apple))
        let report = try await waitForReports(rig, 1)[0]

        #expect(report.type == .failMeetingTranscript && report.retryAt == nil)
        #expect(rig.progress.savedProgress(runID: "run-1")?.finishedChunks == 2)
    }
}
