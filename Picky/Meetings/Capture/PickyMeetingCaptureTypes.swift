//
//  PickyMeetingCaptureTypes.swift
//  Picky
//
//  The recording side of the meeting engine contract (docs/meeting-mode-implementation.md section 4).
//  The recorder knows nothing about the Host protocol; the app's meeting coordinator connects the two.
//

import Foundation

/// Which recorded track a file holds: the other side of the call (`system`), the user's microphone
/// (`mic`), or a single imported recording (`original`).
nonisolated enum PickyMeetingTrackRole: String, Codable, Sendable, CaseIterable {
    case system
    case mic
    case original
}

/// "Me" or "them", decided from which recorded track was louder. Imported single files have no speaker.
nonisolated enum PickyMeetingTrackSpeaker: String, Codable, Sendable {
    case me
    case them
}

nonisolated struct PickyMeetingTrackFile: Equatable, Sendable {
    var role: PickyMeetingTrackRole
    var url: URL
    var bytes: Int
    var durationMs: Int

    init(role: PickyMeetingTrackRole, url: URL, bytes: Int = 0, durationMs: Int = 0) {
        self.role = role
        self.url = url
        self.bytes = bytes
        self.durationMs = durationMs
    }
}

nonisolated struct PickyMeetingCaptureResult: Equatable, Sendable {
    /// The archived `audio/system.m4a` and `audio/mic.m4a` that exist.
    var files: [PickyMeetingTrackFile]
    var startedAt: Date
    var endedAt: Date
    /// Recorded audio, without paused time.
    var durationMs: Int
    /// Rebuilt from leftover ADTS tracks after the app quit or crashed.
    var interrupted: Bool
}

nonisolated enum PickyMeetingCaptureError: Error, Equatable, Sendable {
    /// Screen Recording is off for Picky, or its periodic re-approval was not given.
    case screenRecordingDenied
    case microphoneDenied
    case noDisplay
    case alreadyRecording(meetingID: String)
    case notRecording
    case notPaused
    case alreadyPaused
    case folderUnavailable(String)
    case captureFailed(String)
    case archiveFailed(String)
}

extension PickyMeetingCaptureError: LocalizedError {
    nonisolated var errorDescription: String? {
        switch self {
        case .screenRecordingDenied: "Screen Recording is off for Picky."
        case .microphoneDenied: "Microphone access is off for Picky."
        case .noDisplay: "No display is available to capture."
        case .alreadyRecording(let id): "Another meeting is already recording (\(id))."
        case .notRecording: "No meeting is recording."
        case .notPaused: "The recording is not paused."
        case .alreadyPaused: "The recording is already paused."
        case .folderUnavailable(let message): "The meeting folder is not usable: \(message)"
        case .captureFailed(let message): "Recording failed: \(message)"
        case .archiveFailed(let message): "Saving the recording failed: \(message)"
        }
    }
}

/// Where a meeting's audio lives (plan 5.1). The Host owns the folder; the app writes `recording/` while
/// capturing and `audio/` when it finishes.
nonisolated struct PickyMeetingFolderLayout: Equatable, Sendable {
    let folder: URL

    var recording: URL { folder.appendingPathComponent("recording", isDirectory: true) }
    var audio: URL { folder.appendingPathComponent("audio", isDirectory: true) }

    func adts(_ role: PickyMeetingTrackRole) -> URL {
        recording.appendingPathComponent("\(role.rawValue).aac")
    }

    func archived(_ role: PickyMeetingTrackRole) -> URL {
        audio.appendingPathComponent("\(role.rawValue).m4a")
    }

    /// The tracks a capture writes (the imported `original` is not one of them).
    static let capturedRoles: [PickyMeetingTrackRole] = [.system, .mic]
}

/// One capture at a time. All calls are on the main actor; audio work runs off it.
@MainActor
protocol PickyMeetingCapturing: AnyObject {
    var activeMeetingID: String? { get }
    var live: PickyMeetingLiveTranscript { get }
    /// The stream ended on its own (display change, the user stopped sharing in the menu bar). The tracks written so
    /// far are kept; `stop()` still archives them.
    var onUnexpectedStop: ((PickyMeetingCaptureError) -> Void)? { get set }
    func start(meetingID: String, folder: URL) async throws
    func pause() async throws
    func resume() async throws
    /// Archived m4a files, start and end time, duration.
    func stop() async throws -> PickyMeetingCaptureResult
}
