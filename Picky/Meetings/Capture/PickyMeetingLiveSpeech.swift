//
//  PickyMeetingLiveSpeech.swift
//  Picky
//
//  The live view's recognizer: macOS 26 SpeechAnalyzer on the mixed stream with `.volatileResults` and
//  `.fastResults` (plan 3.2, 8.6: without `.fastResults` the text trails the audio by 10 s or more). Below macOS 26
//  there is no live view.
//

import AVFoundation
import Foundation
import Speech

nonisolated struct PickyMeetingLiveSpeechResult: Sendable {
    var text: String
    var isFinal: Bool
    /// Seconds on the recognizer's own clock, which starts at the first sample fed to it.
    var start: TimeInterval?
    var end: TimeInterval?
}

/// Hands the mixed stream to the recognizer once it is ready. It keeps a minute of audio while the recognizer
/// starts (the first run may download the language model) and remembers where on the recording's timeline the
/// recognizer's clock starts, so a result's time maps back to a recording position.
nonisolated final class PickyMeetingLiveFeed: @unchecked Sendable {
    /// What a not-yet-installed recognizer can miss at most.
    static let maximumPendingSeconds = 60.0

    private let lock = NSLock()
    private var sink: (@Sendable ([Float]) -> Void)?
    private var pending: [(start: Int, samples: [Float])] = []
    private var pendingCount = 0
    private var originSamples: Int?
    private var latestSamples = 0
    private var closed = false

    /// Recording position of the recognizer's time zero, seconds.
    var originSeconds: TimeInterval {
        lock.lock(); defer { lock.unlock() }
        return Double(originSamples ?? 0) / PickyMeetingAudio.sampleRate
    }

    /// Recording position of the end of the latest audio handed in, seconds: "now" on the recording's timeline.
    var latestSeconds: TimeInterval {
        lock.lock(); defer { lock.unlock() }
        return Double(latestSamples) / PickyMeetingAudio.sampleRate
    }

    func feed(start: Int, samples: [Float]) {
        lock.lock()
        guard !closed else { lock.unlock(); return }
        latestSamples = max(latestSamples, start + samples.count)
        if let sink {
            if originSamples == nil { originSamples = start }
            lock.unlock()
            sink(samples)
            return
        }
        pending.append((start, samples))
        pendingCount += samples.count
        let limit = Int(Self.maximumPendingSeconds * PickyMeetingAudio.sampleRate)
        while pendingCount > limit, pending.count > 1 {
            pendingCount -= pending.removeFirst().samples.count
        }
        lock.unlock()
    }

    /// Replays what was kept, then hands over live. The sink is only set once nothing is waiting, and until then `feed`
    /// keeps queuing, so the sink never runs on two threads at once and sees the samples in order (the recognizer's
    /// converter is not thread-safe). False when the recording already ended.
    func install(_ newSink: @escaping @Sendable ([Float]) -> Void) -> Bool {
        while true {
            lock.lock()
            guard !closed else { lock.unlock(); return false }
            let backlog = pending
            pending = []
            pendingCount = 0
            if backlog.isEmpty {
                sink = newSink
                lock.unlock()
                return true
            }
            if originSamples == nil { originSamples = backlog.first?.start }
            lock.unlock()
            for chunk in backlog { newSink(chunk.samples) }
        }
    }

    func close() {
        lock.lock()
        closed = true
        sink = nil
        pending = []
        lock.unlock()
    }
}

@available(macOS 26.0, *)
nonisolated final class PickyMeetingLiveSpeech: @unchecked Sendable {
    enum Failure: Error, Equatable {
        case languageUnsupported
    }

    private let analyzer: SpeechAnalyzer
    private let input: AsyncStream<AnalyzerInput>.Continuation
    private let converter: AVAudioConverter?
    private let analyzerFormat: AVAudioFormat
    private let inputFormat: AVAudioFormat
    private var resultsTask: Task<Void, Never>?

    /// Installs the language model when it is missing (a one-time download), then starts listening.
    ///
    /// `skipsNonSpeech` puts Apple's voice detector in front of the recognizer, so sound that is not a voice is mostly not
    /// transcribed at all. A virtual meeting asks for it: on its echo-cancelled microphone the recognizer answered what
    /// was left of the other side's voice with a lone "." (2026-11-22; replayed with
    /// tools/virtual-meeting-spike/listen-probe.swift: two without the detector, one at medium, none at high). The level is
    /// medium, the one Apple recommends, by the user's choice: high can drop quiet speech, and what medium lets through
    /// is punctuation the turn detector ignores. It is used from macOS 27, where that was measured; on macOS 26 the
    /// recognizer runs alone as before.
    static func start(
        locale: Locale,
        skipsNonSpeech: Bool = false,
        onResult: @escaping @Sendable (PickyMeetingLiveSpeechResult) -> Void,
        onFailure: @escaping @Sendable (Error) -> Void
    ) async throws -> PickyMeetingLiveSpeech {
        guard let supported = await SpeechTranscriber.supportedLocale(equivalentTo: locale) else { throw Failure.languageUnsupported }
        let transcriber = SpeechTranscriber(
            locale: supported,
            transcriptionOptions: [],
            reportingOptions: [.volatileResults, .fastResults],
            attributeOptions: [.audioTimeRange]
        )
        var modules: [any SpeechModule] = [transcriber]
        if skipsNonSpeech, #available(macOS 27.0, *) {
            modules.append(SpeechDetector(detectionOptions: .init(sensitivityLevel: .medium), reportResults: false))
        }
        if let request = try await AssetInventory.assetInstallationRequest(supporting: modules) {
            try await request.downloadAndInstall()
        }
        let analyzer = SpeechAnalyzer(modules: modules)
        guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: modules) else {
            throw Failure.languageUnsupported
        }
        let (stream, continuation) = AsyncStream.makeStream(of: AnalyzerInput.self)
        let speech = PickyMeetingLiveSpeech(analyzer: analyzer, input: continuation, analyzerFormat: format)
        speech.resultsTask = Task {
            do {
                for try await result in transcriber.results {
                    onResult(PickyMeetingLiveSpeechResult(
                        text: String(result.text.characters),
                        isFinal: result.isFinal,
                        start: result.range.start.isNumeric ? result.range.start.seconds : nil,
                        end: result.range.end.isNumeric ? result.range.end.seconds : nil
                    ))
                }
            } catch {
                onFailure(error)
            }
        }
        try await analyzer.start(inputSequence: stream)
        return speech
    }

    private init(analyzer: SpeechAnalyzer, input: AsyncStream<AnalyzerInput>.Continuation, analyzerFormat: AVAudioFormat) {
        self.analyzer = analyzer
        self.input = input
        self.analyzerFormat = analyzerFormat
        inputFormat = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: PickyMeetingAudio.sampleRate, channels: 1, interleaved: false)!
        converter = inputFormat == analyzerFormat ? nil : AVAudioConverter(from: inputFormat, to: analyzerFormat)
    }

    /// 16 kHz mono samples, in order. Called from one queue.
    func feed(_ samples: [Float]) {
        guard !samples.isEmpty,
              let buffer = AVAudioPCMBuffer(pcmFormat: inputFormat, frameCapacity: AVAudioFrameCount(samples.count)) else { return }
        buffer.frameLength = AVAudioFrameCount(samples.count)
        samples.withUnsafeBufferPointer { buffer.floatChannelData![0].update(from: $0.baseAddress!, count: samples.count) }
        guard let converter else {
            input.yield(AnalyzerInput(buffer: buffer))
            return
        }
        let ratio = analyzerFormat.sampleRate / inputFormat.sampleRate
        guard let output = AVAudioPCMBuffer(pcmFormat: analyzerFormat, frameCapacity: AVAudioFrameCount(Double(samples.count) * ratio) + 64) else { return }
        var supplied = false
        var conversionError: NSError?
        let status = converter.convert(to: output, error: &conversionError) { _, inputStatus in
            if supplied {
                inputStatus.pointee = .noDataNow
                return nil
            }
            supplied = true
            inputStatus.pointee = .haveData
            return buffer
        }
        if status != .error, output.frameLength > 0 { input.yield(AnalyzerInput(buffer: output)) }
    }

    /// Lets the recognizer settle what it has heard, then stops.
    func finish() async {
        input.finish()
        try? await analyzer.finalizeAndFinishThroughEndOfInput()
        await resultsTask?.value
    }

    func cancel() async {
        input.finish()
        await analyzer.cancelAndFinishNow()
    }
}
