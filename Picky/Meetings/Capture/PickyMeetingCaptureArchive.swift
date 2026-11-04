//
//  PickyMeetingCaptureArchive.swift
//  Picky
//
//  Turns the ADTS tracks a recording leaves in `recording/` into the m4a files kept in `audio/`, both for a clean
//  stop and for recovery after the app quit or crashed (plan 5.1).
//

import AVFoundation
import Foundation

nonisolated enum PickyMeetingCaptureArchive {
    /// Decodes `adts` (a truncated last frame is fine) and writes it as AAC 16 kHz mono 32 kbit/s m4a at `destination`,
    /// replacing it atomically. Returns the duration of what was kept.
    @concurrent
    static func convert(adts: URL, to destination: URL) async throws -> TimeInterval {
        try convertSynchronously(adts: adts, to: destination)
    }

    static func convertSynchronously(adts: URL, to destination: URL) throws -> TimeInterval {
        let fileManager = FileManager.default
        try fileManager.createDirectory(at: destination.deletingLastPathComponent(), withIntermediateDirectories: true)
        // AVAudioFile picks the container from the extension, so the temporary name still ends in .m4a.
        let temporary = destination.deletingLastPathComponent()
            .appendingPathComponent(".\(UUID().uuidString)-\(destination.lastPathComponent)")
        defer { try? fileManager.removeItem(at: temporary) }

        let reader = try AVAudioFile(forReading: adts)
        var frames: AVAudioFramePosition = 0
        do {
            let writer = try AVAudioFile(
                forWriting: temporary,
                settings: [
                    AVFormatIDKey: kAudioFormatMPEG4AAC,
                    AVSampleRateKey: PickyMeetingAudio.sampleRate,
                    AVNumberOfChannelsKey: 1,
                    AVEncoderBitRateKey: PickyMeetingAudio.archiveBitRate,
                ],
                commonFormat: .pcmFormatFloat32,
                interleaved: false
            )
            guard let buffer = AVAudioPCMBuffer(pcmFormat: reader.processingFormat, frameCapacity: 16_384) else {
                throw PickyMeetingCaptureError.archiveFailed("no audio buffer")
            }
            while true {
                buffer.frameLength = 0
                do {
                    try reader.read(into: buffer)
                } catch {
                    // The cut-off last frame of a crashed recording fails to decode; keep what was read before it.
                    if frames > 0 { break }
                    throw error
                }
                if buffer.frameLength == 0 { break }
                try writer.write(from: buffer)
                frames += AVAudioFramePosition(buffer.frameLength)
            }
        } catch let error as PickyMeetingCaptureError {
            throw error
        } catch {
            throw PickyMeetingCaptureError.archiveFailed(error.localizedDescription)
        }
        guard frames > 0 else { throw PickyMeetingCaptureError.archiveFailed("\(adts.lastPathComponent) has no audio") }
        if fileManager.fileExists(atPath: destination.path) { try fileManager.removeItem(at: destination) }
        try fileManager.moveItem(at: temporary, to: destination)
        return Double(frames) / PickyMeetingAudio.sampleRate
    }

    /// Archives every ADTS track in `layout.recording`, removes each after its m4a exists, and removes `recording/`
    /// when nothing is left. An empty ADTS file (the app died right after creating it) is dropped. Returns the
    /// tracks that exist afterwards.
    @concurrent
    static func archiveRecording(_ layout: PickyMeetingFolderLayout) async throws -> [PickyMeetingTrackFile] {
        let fileManager = FileManager.default
        var files: [PickyMeetingTrackFile] = []
        for role in PickyMeetingFolderLayout.capturedRoles {
            let source = layout.adts(role)
            let destination = layout.archived(role)
            var duration: TimeInterval?
            if fileManager.fileExists(atPath: source.path) {
                let size = (try? fileManager.attributesOfItem(atPath: source.path)[.size] as? Int) ?? 0
                if size > 0 {
                    duration = try convertSynchronously(adts: source, to: destination)
                }
                try? fileManager.removeItem(at: source)
            }
            guard fileManager.fileExists(atPath: destination.path) else { continue }
            let seconds = try duration ?? Self.duration(of: destination)
            let bytes = (try? fileManager.attributesOfItem(atPath: destination.path)[.size] as? Int) ?? 0
            files.append(PickyMeetingTrackFile(role: role, url: destination, bytes: bytes, durationMs: Int((seconds * 1_000).rounded())))
        }
        let leftovers = (try? fileManager.contentsOfDirectory(atPath: layout.recording.path)) ?? []
        if leftovers.isEmpty { try? fileManager.removeItem(at: layout.recording) }
        return files
    }

    static func duration(of url: URL) throws -> TimeInterval {
        let file = try AVAudioFile(forReading: url)
        return Double(file.length) / file.processingFormat.sampleRate
    }
}

/// Finishes a recording the app never stopped: the ADTS tracks in `folder/recording/` become `folder/audio/*.m4a`.
nonisolated enum PickyMeetingCaptureRecovery {
    /// Nil when there is nothing to recover. The times come from the files themselves: the first sample was written
    /// when the track file was created, the last one when it was last modified.
    @concurrent
    static func recover(folder: URL) async throws -> PickyMeetingCaptureResult? {
        let layout = PickyMeetingFolderLayout(folder: folder)
        let fileManager = FileManager.default
        let leftovers = PickyMeetingFolderLayout.capturedRoles.filter { fileManager.fileExists(atPath: layout.adts($0).path) }
        guard !leftovers.isEmpty else { return nil }

        var startedAt = Date.distantFuture
        var endedAt = Date.distantPast
        for role in leftovers {
            let attributes = try? fileManager.attributesOfItem(atPath: layout.adts(role).path)
            if let created = attributes?[.creationDate] as? Date { startedAt = min(startedAt, created) }
            if let modified = attributes?[.modificationDate] as? Date { endedAt = max(endedAt, modified) }
        }
        let files = try await PickyMeetingCaptureArchive.archiveRecording(layout)
        guard !files.isEmpty else { return nil }
        let durationMs = files.map(\.durationMs).max() ?? 0
        if startedAt == .distantFuture { startedAt = Date().addingTimeInterval(-Double(durationMs) / 1_000) }
        if endedAt == .distantPast || endedAt < startedAt { endedAt = startedAt.addingTimeInterval(Double(durationMs) / 1_000) }
        return PickyMeetingCaptureResult(files: files, startedAt: startedAt, endedAt: endedAt, durationMs: durationMs, interrupted: true)
    }
}
