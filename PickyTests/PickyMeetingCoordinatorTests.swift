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
    }

    private func makeRig(
        transcriber: @escaping @Sendable (PickyMeetingTranscriptionJob) async throws -> PickyMeetingTranscriptionOutput = { _ in throw PickyMeetingTranscriptionError.failed("unused") }
    ) -> Rig {
        let sent = Sent()
        let store = PickyMeetingStore(environment: .init(send: { sent.commands.append($0) }, log: { _ in }))
        let capture = FakeCapture()
        let progress = PickyGroqProgressStore(directory: FileManager.default.temporaryDirectory.appendingPathComponent("PickyMeetingCoordinatorTests-\(UUID().uuidString)"))
        let coordinator = PickyMeetingCoordinator(store: store, capture: capture, transcriber: FakeTranscriber(handler: transcriber), groqProgress: progress)
        return Rig(store: store, sent: sent, capture: capture, coordinator: coordinator)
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

    private func request(transcriber: String = PickyMeetingTranscriber.apple) -> PickyMeetingTranscriptionRequest {
        PickyMeetingTranscriptionRequest(
            meetingId: "a", generation: 6, runId: "run-1", transcriber: transcriber,
            audio: [PickyMeetingAudioFile(role: .system, path: "/tmp/picky-meetings/a/audio/system.m4a", bytes: 10, durationMs: 60_000)],
            vocabulary: ["Maya"]
        )
    }

    @Test func aFinishedTranscriptGoesToTheHostWithItsSpeakersAndTheUsage() async throws {
        let rig = makeRig(transcriber: { job in
            #expect(job.runID == "run-1" && job.vocabulary == ["Maya"] && job.files.first?.role == .system)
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
}
