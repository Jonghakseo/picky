//
//  PickyConversationTracks.swift
//  Picky
//
//  Opens the two tracks a virtual meeting writes in `recording/`, with the meeting recording's writer and archive
//  (`PickyMeetingTrackWriter`, `PickyMeetingCaptureArchive`): the user's voice on the microphone track, the persona's voice in
//  the system track's place. A continued meeting's tracks start with the audio it already has, so the ADTS files always hold
//  the whole conversation: a clean stop archives them over the old m4a files, and recovery after a crash does the same
//  without losing the earlier part.
//

import AVFoundation
import Foundation

nonisolated enum PickyConversationTracks {
    /// Creates a writer for each captured role. With `offset` > 0, each track first gets the archived audio of the meeting
    /// (at most `offset` seconds of it, then silence up to `offset`), so new audio written at `offset` lines up with it.
    /// The prefilled file only takes its ADTS name when it is complete: a crash while copying leaves the old m4a as it was.
    /// A writer's `url` may name that staging file; the track is always `layout.adts(role)`.
    @concurrent
    static func open(_ layout: PickyMeetingFolderLayout, offset: TimeInterval) async throws -> [PickyMeetingTrackRole: PickyMeetingTrackWriter] {
        try openSynchronously(layout, offset: offset)
    }

    static func openSynchronously(_ layout: PickyMeetingFolderLayout, offset: TimeInterval) throws -> [PickyMeetingTrackRole: PickyMeetingTrackWriter] {
        let fileManager = FileManager.default
        if PickyMeetingFolderLayout.capturedRoles.contains(where: { fileManager.fileExists(atPath: layout.adts($0).path) }) {
            throw PickyMeetingCaptureError.folderUnavailable("an earlier recording was not finished; recover it first")
        }
        do {
            try fileManager.createDirectory(at: layout.recording, withIntermediateDirectories: true)
            try fileManager.createDirectory(at: layout.audio, withIntermediateDirectories: true)
        } catch {
            throw PickyMeetingCaptureError.folderUnavailable(error.localizedDescription)
        }
        removeLeftoverPrefills(layout)

        var writers: [PickyMeetingTrackRole: PickyMeetingTrackWriter] = [:]
        do {
            for role in PickyMeetingFolderLayout.capturedRoles {
                writers[role] = try openTrack(role, layout: layout, offset: offset)
            }
        } catch {
            for writer in writers.values { writer.close() }
            for role in PickyMeetingFolderLayout.capturedRoles {
                try? fileManager.removeItem(at: layout.adts(role))
            }
            removeLeftoverPrefills(layout)
            throw (error as? PickyMeetingCaptureError) ?? .folderUnavailable(error.localizedDescription)
        }
        return writers
    }

    /// The name a prefilled track has until it is complete. It ends in `.aac` so the writer still picks ADTS.
    static func prefillURL(_ role: PickyMeetingTrackRole, layout: PickyMeetingFolderLayout) -> URL {
        layout.recording.appendingPathComponent(".prefill-\(role.rawValue).aac")
    }

    private static func openTrack(_ role: PickyMeetingTrackRole, layout: PickyMeetingFolderLayout, offset: TimeInterval) throws -> PickyMeetingTrackWriter {
        let destination = layout.adts(role)
        guard offset > 0 else { return try PickyMeetingTrackWriter(url: destination) }
        let staging = prefillURL(role, layout: layout)
        let writer = try PickyMeetingTrackWriter(url: staging)
        let archived = layout.archived(role)
        if FileManager.default.fileExists(atPath: archived.path) {
            try copyAudio(from: archived, into: writer, limit: offset)
        }
        _ = try writer.pad(toSeconds: offset)
        // The open file follows the rename, so the writer keeps appending to the track under its real name (its `url` still
        // names the staging file; the track is `layout.adts(role)`).
        try FileManager.default.moveItem(at: staging, to: destination)
        return writer
    }

    private static func copyAudio(from source: URL, into writer: PickyMeetingTrackWriter, limit: TimeInterval) throws {
        let reader = try AVAudioFile(forReading: source)
        let format = reader.processingFormat
        let limitFrames = AVAudioFramePosition(limit * format.sampleRate)
        guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 16_384) else { return }
        var position: TimeInterval = 0
        while reader.framePosition < min(reader.length, limitFrames) {
            let remaining = AVAudioFrameCount(min(AVAudioFramePosition(buffer.frameCapacity), limitFrames - reader.framePosition))
            buffer.frameLength = 0
            try reader.read(into: buffer, frameCount: remaining)
            if buffer.frameLength == 0 { break }
            _ = try writer.append(buffer, position: position)
            position += Double(buffer.frameLength) / format.sampleRate
        }
    }

    private static func removeLeftoverPrefills(_ layout: PickyMeetingFolderLayout) {
        for role in PickyMeetingFolderLayout.capturedRoles {
            try? FileManager.default.removeItem(at: prefillURL(role, layout: layout))
        }
    }
}
