//
//  PickyMeetingAppleTranscriber.swift
//  Picky
//
//  The on-device final transcript (plan 3.2). macOS 26 and later run SpeechAnalyzer over the whole file (59 minutes in
//  23 s, plan 8.3); older systems use SFSpeechRecognizer on-device in pieces of about 50 s, which is as much audio as
//  it takes in one request.
//

import AVFoundation
import Foundation
import Speech

nonisolated enum PickyMeetingAppleTranscriber {
    /// A phrase from the legacy recognizer is cut after this long a silence or this many seconds, so a transcript line
    /// stays short enough to read and to attribute to one speaker.
    static let legacyPieceSeconds = 50.0
    static let legacyPhraseGap = 1.0
    static let legacyPhraseSeconds = 12.0

    /// `PickyMeetingTranscribedSegment`s without speakers.
    @concurrent
    static func transcribe(mix: PickyMeetingMixdown, locale: Locale) async throws -> [PickyMeetingTranscribedSegment] {
        if #available(macOS 26.0, *) {
            return try await transcribeWithSpeechAnalyzer(mix: mix, locale: locale)
        }
        return try await transcribeWithRecognizer(mix: mix, locale: locale)
    }

    // MARK: macOS 26

    @available(macOS 26.0, *)
    private static func transcribeWithSpeechAnalyzer(mix: PickyMeetingMixdown, locale: Locale) async throws -> [PickyMeetingTranscribedSegment] {
        guard let supported = await SpeechTranscriber.supportedLocale(equivalentTo: locale) else {
            throw PickyMeetingTranscriptionError.failed("On-device transcription does not support \(locale.identifier) on this Mac.")
        }
        let transcriber = SpeechTranscriber(locale: supported, transcriptionOptions: [], reportingOptions: [], attributeOptions: [.audioTimeRange])
        do {
            if let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
                try await request.downloadAndInstall()
            }
        } catch {
            throw PickyMeetingTranscriptionError.failed("The on-device language model could not be installed: \(error.localizedDescription)")
        }
        let analyzer = SpeechAnalyzer(modules: [transcriber])
        let collector = Task { () -> [PickyMeetingTranscribedSegment] in
            var segments: [PickyMeetingTranscribedSegment] = []
            for try await result in transcriber.results {
                let text = String(result.text.characters).trimmingCharacters(in: .whitespacesAndNewlines)
                guard !text.isEmpty else { continue }
                let start = result.range.start.isNumeric ? result.range.start.seconds : 0
                let end = result.range.end.isNumeric ? result.range.end.seconds : start
                segments.append(PickyMeetingTranscribedSegment(
                    startMs: max(0, Int((start * 1_000).rounded())),
                    endMs: max(0, Int((end * 1_000).rounded())),
                    text: text,
                    words: timedWords(result.text, trimmedTo: text)
                ))
            }
            return segments
        }
        do {
            let file = try AVAudioFile(forReading: mix.url)
            if let last = try await analyzer.analyzeSequence(from: file) {
                try await analyzer.finalizeAndFinish(through: last)
            } else {
                await analyzer.cancelAndFinishNow()
            }
            return try await collector.value
        } catch is CancellationError {
            collector.cancel()
            await analyzer.cancelAndFinishNow()
            throw CancellationError()
        } catch {
            collector.cancel()
            throw PickyMeetingTranscriptionError.failed("On-device transcription failed: \(error.localizedDescription)")
        }
    }

    /// The result's runs that carry a time, as words. A run without one (punctuation) joins the word before it, so the words still
    /// join to the whole text. Empty when they would not join to `trimmed` (then the line is diarized as a whole).
    @available(macOS 26.0, *)
    private static func timedWords(_ text: AttributedString, trimmedTo trimmed: String) -> [PickyMeetingTimedWord] {
        var words: [PickyMeetingTimedWord] = []
        var pending = ""
        for run in text.runs {
            let piece = String(text[run.range].characters)
            if let range = run.audioTimeRange, range.start.isNumeric, range.end.isNumeric {
                words.append(PickyMeetingTimedWord(
                    startMs: max(0, Int((range.start.seconds * 1_000).rounded())),
                    endMs: max(0, Int((range.end.seconds * 1_000).rounded())),
                    text: pending + piece
                ))
                pending = ""
            } else if words.isEmpty {
                pending += piece
            } else {
                words[words.count - 1].text += piece
            }
        }
        guard !words.isEmpty else { return [] }
        words[words.count - 1].text += pending
        // The line's text is trimmed; trim the words' ends the same way.
        words[0].text = String(words[0].text.drop(while: \.isWhitespace))
        while let last = words.last?.text, last.last?.isWhitespace == true { words[words.count - 1].text = String(last.dropLast()) }
        return words.map(\.text).joined() == trimmed ? words : []
    }

    // MARK: Before macOS 26

    private static func transcribeWithRecognizer(mix: PickyMeetingMixdown, locale: Locale) async throws -> [PickyMeetingTranscribedSegment] {
        try await requireSpeechAuthorization()
        guard let recognizer = SFSpeechRecognizer(locale: locale), recognizer.isAvailable else {
            throw PickyMeetingTranscriptionError.failed("On-device transcription does not support \(locale.identifier) on this Mac.")
        }
        guard recognizer.supportsOnDeviceRecognition else {
            throw PickyMeetingTranscriptionError.failed("The on-device language model for \(locale.identifier) is not installed.")
        }
        let file = try AVAudioFile(forReading: mix.url)
        let pieceFrames = AVAudioFrameCount(legacyPieceSeconds * PickyMeetingAudio.sampleRate)
        var segments: [PickyMeetingTranscribedSegment] = []
        var position: AVAudioFramePosition = 0
        while position < file.length {
            try Task.checkCancellation()
            let frames = AVAudioFrameCount(min(AVAudioFramePosition(pieceFrames), file.length - position))
            guard let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: frames) else { break }
            file.framePosition = position
            try file.read(into: buffer, frameCount: frames)
            let offset = Double(position) / PickyMeetingAudio.sampleRate
            position += AVAudioFramePosition(frames)
            guard PickyMeetingAudio.rmsDB(Array(UnsafeBufferPointer(start: buffer.floatChannelData![0], count: Int(buffer.frameLength))))
                    > PickyGroqChunkPlanner.speechDB - 10 else { continue } // a silent piece has nothing to recognize
            segments += try await recognize(buffer, offset: offset, with: recognizer)
        }
        return segments
    }

    private static func recognize(_ buffer: AVAudioPCMBuffer, offset: TimeInterval, with recognizer: SFSpeechRecognizer) async throws -> [PickyMeetingTranscribedSegment] {
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.requiresOnDeviceRecognition = true
        request.shouldReportPartialResults = false
        request.append(buffer)
        request.endAudio()
        let words: [(text: String, start: TimeInterval, end: TimeInterval)] = try await withCheckedThrowingContinuation { continuation in
            var finished = false
            recognizer.recognitionTask(with: request) { result, error in
                guard !finished else { return }
                if let result, result.isFinal {
                    finished = true
                    continuation.resume(returning: result.bestTranscription.segments.map {
                        ($0.substring, $0.timestamp, $0.timestamp + $0.duration)
                    })
                } else if let error {
                    finished = true
                    // A piece with no speech makes the recognizer fail; that is an empty piece, not a failed meeting.
                    let code = (error as NSError).code
                    if code == 1110 || code == 203 { continuation.resume(returning: []) } else { continuation.resume(throwing: error) }
                }
            }
        }
        return phrases(from: words, offset: offset)
    }

    /// Joins recognized words into short lines, cutting at a pause or when a line gets long.
    static func phrases(from words: [(text: String, start: TimeInterval, end: TimeInterval)], offset: TimeInterval) -> [PickyMeetingTranscribedSegment] {
        var segments: [PickyMeetingTranscribedSegment] = []
        var texts: [String] = []
        var start = 0.0
        var end = 0.0
        func flush() {
            guard !texts.isEmpty else { return }
            segments.append(PickyMeetingTranscribedSegment(
                startMs: Int(((offset + start) * 1_000).rounded()),
                endMs: Int(((offset + end) * 1_000).rounded()),
                text: texts.joined(separator: " ")
            ))
            texts = []
        }
        for word in words {
            let text = word.text.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !text.isEmpty else { continue }
            if !texts.isEmpty, word.start - end > legacyPhraseGap || word.end - start > legacyPhraseSeconds { flush() }
            if texts.isEmpty { start = word.start }
            texts.append(text)
            end = word.end
        }
        flush()
        return segments
    }

    private static func requireSpeechAuthorization() async throws {
        switch SFSpeechRecognizer.authorizationStatus() {
        case .authorized:
            return
        case .notDetermined:
            let status = try? await PickySystemPermissionGateway.shared.requestSpeechRecognitionAuthorization()
            if status != .authorized { throw PickyMeetingTranscriptionError.speechPermissionDenied }
        default:
            throw PickyMeetingTranscriptionError.speechPermissionDenied
        }
    }
}
