//
//  listen-probe.swift
//
//  Replays a recorded microphone track (a virtual meeting's audio/mic.m4a) through SpeechAnalyzer the way the hands-free
//  listener sets it up, with or without Apple's voice detector, and prints every settled result and every result that has
//  no words in it. It answers "what would the listener have heard" without a microphone.
//
//    swiftc -parse-as-library -O tools/virtual-meeting-spike/listen-probe.swift -o /tmp/vmspike/listen-probe
//    /tmp/vmspike/listen-probe <mic.m4a> [none|low|medium|high] [speed, default 8] [locale, default ko-KR]
//

import AVFoundation
import Speech

@main
struct Probe {
    static func main() async throws {
        let args = CommandLine.arguments
        let url = URL(fileURLWithPath: args[1])
        let level = args.count > 2 ? args[2] : "none"
        let speed = args.count > 3 ? Double(args[3])! : 8
        let identifier = args.count > 4 ? args[4] : "ko-KR"
        guard let locale = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: identifier)) else { fatalError("locale") }
        let transcriber = SpeechTranscriber(locale: locale, transcriptionOptions: [], reportingOptions: [.volatileResults, .fastResults], attributeOptions: [.audioTimeRange])
        var modules: [any SpeechModule] = [transcriber]
        if level != "none" {
            let sensitivity: SpeechDetector.SensitivityLevel = level == "low" ? .low : level == "high" ? .high : .medium
            modules.append(SpeechDetector(detectionOptions: .init(sensitivityLevel: sensitivity), reportResults: false))
        }
        if let request = try await AssetInventory.assetInstallationRequest(supporting: modules) { try await request.downloadAndInstall() }
        let analyzer = SpeechAnalyzer(modules: modules)
        guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: modules) else { fatalError("format") }
        let file = try AVAudioFile(forReading: url)
        let converter = AVAudioConverter(from: file.processingFormat, to: format)!
        let (stream, cont) = AsyncStream.makeStream(of: AnalyzerInput.self)
        let t0 = Date()
        let tr = Task {
            for try await r in transcriber.results {
                let text = String(r.text.characters)
                let words = text.unicodeScalars.contains { CharacterSet.alphanumerics.contains($0) }
                let tag = r.isFinal ? "FINAL" : "vol  "
                if r.isFinal || !words {
                    print(String(format: "%@ %6.2f-%6.2f wall=%5.1f %@ [%@]", tag, r.range.start.seconds, r.range.end.seconds, Date().timeIntervalSince(t0) * speed, words ? "words" : "NOWORDS", text))
                }
            }
        }
        try await analyzer.start(inputSequence: stream)
        let chunk = AVAudioFrameCount(file.processingFormat.sampleRate / 10)
        while file.framePosition < file.length {
            let inBuf = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: chunk)!
            try file.read(into: inBuf, frameCount: chunk)
            if inBuf.frameLength == 0 { break }
            let cap = AVAudioFrameCount(Double(inBuf.frameLength) * format.sampleRate / file.processingFormat.sampleRate) + 32
            let out = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: cap)!
            var fed = false
            var err: NSError?
            converter.convert(to: out, error: &err) { _, status in
                if fed { status.pointee = .noDataNow; return nil }
                fed = true; status.pointee = .haveData; return inBuf
            }
            if out.frameLength > 0 { cont.yield(AnalyzerInput(buffer: out)) }
            try await Task.sleep(for: .milliseconds(Int(100 / speed)))
        }
        cont.finish()
        try await analyzer.finalizeAndFinishThroughEndOfInput()
        try? await Task.sleep(for: .seconds(1))
        tr.cancel()
    }
}
