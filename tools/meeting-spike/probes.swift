// Meeting mode technical probes (docs/meeting-mode-plan.md 8.6). Not product code.
//
//   probes write-forever <file>                 16 kHz mono in real time until killed: .m4a/.caf/.aac AAC, .wav/.pcm.caf LPCM
//   probes readable <file>...                   duration each file decodes to, or the error
//   probes live <audio-file> [--fast] [--context "a,b"]  stream a file in real time into SpeechAnalyzer, print result latency
//   probes vocab <audio-file> --context "a,b"   whole-file transcription with and without contextual strings
//   probes mic-users                            processes that are running audio input right now (Core Audio process objects)
//   probes engine-tap <seconds> [--vpio]        AVAudioEngine microphone tap like dictation (optionally voice processing), prints level

import AVFoundation
import CoreAudio
import Foundation
import Speech

func log(_ s: String) { FileHandle.standardError.write((s + "\n").data(using: .utf8)!) }
func argValue(_ name: String, _ args: [String]) -> String? {
    guard let i = args.firstIndex(of: name), i + 1 < args.count else { return nil }
    return args[i + 1]
}
let mono16k = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 16_000, channels: 1, interleaved: false)!

func readBuffer(_ url: URL, format: AVAudioFormat) throws -> AVAudioPCMBuffer {
    let file = try AVAudioFile(forReading: url)
    let input = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(file.length))!
    try file.read(into: input)
    let converter = AVAudioConverter(from: file.processingFormat, to: format)!
    let ratio = format.sampleRate / file.processingFormat.sampleRate
    let output = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(Double(input.frameLength) * ratio) + 4096)!
    var fed = false
    var error: NSError?
    converter.convert(to: output, error: &error) { _, status in
        if fed { status.pointee = .endOfStream; return nil }
        fed = true; status.pointee = .haveData; return input
    }
    if let error { throw error }
    return output
}

func slice(_ buffer: AVAudioPCMBuffer, from: Int, count: Int) -> AVAudioPCMBuffer {
    let out = AVAudioPCMBuffer(pcmFormat: buffer.format, frameCapacity: AVAudioFrameCount(count))!
    out.frameLength = AVAudioFrameCount(count)
    let bytes = buffer.format.streamDescription.pointee.mBytesPerFrame
    memcpy(out.audioBufferList.pointee.mBuffers.mData, buffer.audioBufferList.pointee.mBuffers.mData! + from * Int(bytes), count * Int(bytes))
    return out
}

// MARK: write-forever, readable

func writeForever(_ url: URL) throws -> Never {
    try? FileManager.default.removeItem(at: url)
    // .wav and *.pcm.caf are 16-bit LPCM; anything else (.m4a, .caf, .aac = ADTS) is AAC 32 kbit/s.
    let pcm = url.pathExtension == "wav" || url.lastPathComponent.hasSuffix(".pcm.caf")
    let settings: [String: Any] = pcm
        ? [AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: 16_000, AVNumberOfChannelsKey: 1, AVLinearPCMBitDepthKey: 16, AVLinearPCMIsFloatKey: false]
        : [AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 16_000, AVNumberOfChannelsKey: 1, AVEncoderBitRateKey: 32_000]
    let file = try AVAudioFile(forWriting: url, settings: settings, commonFormat: .pcmFormatFloat32, interleaved: false)
    var phase: Float = 0
    var written = 0
    while true {
        let buffer = AVAudioPCMBuffer(pcmFormat: mono16k, frameCapacity: 1_600)!
        buffer.frameLength = 1_600
        for i in 0..<1_600 { buffer.floatChannelData![0][i] = 0.2 * sin(phase); phase += 2 * .pi * 440 / 16_000 }
        try file.write(from: buffer)
        written += 1_600
        if written % 16_000 == 0 { log("written \(written / 16_000)s") }
        usleep(100_000)
    }
}

func readable(_ paths: [String]) {
    for path in paths {
        let url = URL(fileURLWithPath: path)
        let size = (try? FileManager.default.attributesOfItem(atPath: path)[.size] as? Int) ?? 0
        do {
            let file = try AVAudioFile(forReading: url)
            let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: AVAudioFrameCount(max(file.length, 1)))!
            try file.read(into: buffer)
            print("\(url.lastPathComponent): \(size) bytes, readable, \(String(format: "%.1f", Double(buffer.frameLength) / file.processingFormat.sampleRate))s decoded")
        } catch {
            print("\(url.lastPathComponent): \(size) bytes, NOT readable: \(error.localizedDescription)")
        }
    }
}

// MARK: live, vocab

nonisolated(unsafe) var fastResults = CommandLine.arguments.contains("--fast")
func makeTranscriber(volatile: Bool) async throws -> SpeechTranscriber {
    guard let locale = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: "ko-KR")) else { fatalError("no Korean") }
    return SpeechTranscriber(locale: locale, transcriptionOptions: [], reportingOptions: volatile ? (fastResults ? [.volatileResults, .fastResults] : [.volatileResults]) : [], attributeOptions: [.audioTimeRange])
}

func context(_ args: [String]) -> AnalysisContext? {
    guard let words = argValue("--context", args) else { return nil }
    let c = AnalysisContext()
    c.contextualStrings[.general] = words.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }
    return c
}

func live(_ url: URL, args: [String]) async throws {
    let transcriber = try await makeTranscriber(volatile: true)
    let analyzer = SpeechAnalyzer(modules: [transcriber])
    if let c = context(args) { try await analyzer.setContext(c) }
    guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber]) else { fatalError("no format") }
    log("analyzer format: \(format)")
    let all = try readBuffer(url, format: format)
    let (stream, builder) = AsyncStream.makeStream(of: AnalyzerInput.self)
    let clock = Date()
    let collector = Task {
        var finals = 0, volatiles = 0, finalChars = 0, volatileChars = 0
        var latencies: [Double] = []
        for try await result in transcriber.results {
            let audioEnd = result.range.end.seconds
            let wall = Date().timeIntervalSince(clock)
            let lag = wall - audioEnd
            let chars = String(result.text.characters).filter { $0.isLetter || $0.isNumber }.count
            if result.isFinal { finals += 1; latencies.append(lag); finalChars += chars; volatileChars = 0 } else { volatiles += 1; volatileChars = chars }
            // "visible": letters a live view would show now (finished results plus the current volatile one)
            print(String(format: "%6.2fs wall, audio to %6.2fs, %@ visible %d", wall, audioEnd, result.isFinal ? "FINAL   " : "volatile", finalChars + volatileChars))
        }
        let sorted = latencies.sorted()
        print("finals \(finals), volatiles \(volatiles), final lag median \(sorted.isEmpty ? 0 : sorted[sorted.count / 2])s max \(sorted.last ?? 0)s")
    }
    try await analyzer.start(inputSequence: stream)
    let step = Int(format.sampleRate / 10) // 100 ms, like a capture callback
    var offset = 0
    while offset < Int(all.frameLength) {
        let n = min(step, Int(all.frameLength) - offset)
        builder.yield(AnalyzerInput(buffer: slice(all, from: offset, count: n)))
        offset += n
        let due = Double(offset) / format.sampleRate
        let ahead = due - Date().timeIntervalSince(clock)
        if ahead > 0 { try await Task.sleep(nanoseconds: UInt64(ahead * 1e9)) }
    }
    builder.finish()
    try await analyzer.finalizeAndFinishThroughEndOfInput()
    try await collector.value
}

func vocab(_ url: URL, args: [String]) async throws {
    for (useContext, dictation) in [(false, false), (true, false), (false, true), (true, true)] {
        let module: any SpeechModule
        let results: AsyncThrowingStream<String, Error>
        if dictation {
            guard let locale = await DictationTranscriber.supportedLocale(equivalentTo: Locale(identifier: "ko-KR")) else { print("DictationTranscriber has no Korean"); continue }
            let t = DictationTranscriber(locale: locale, preset: .longDictation)
            if let request = try await AssetInventory.assetInstallationRequest(supporting: [t]) { log("installing dictation assets"); try await request.downloadAndInstall() }
            module = t
            results = AsyncThrowingStream { c in Task { do { for try await r in t.results { c.yield(String(r.text.characters)) }; c.finish() } catch { c.finish(throwing: error) } } }
        } else {
            let t = try await makeTranscriber(volatile: false)
            module = t
            results = AsyncThrowingStream { c in Task { do { for try await r in t.results { c.yield(String(r.text.characters)) }; c.finish() } catch { c.finish(throwing: error) } } }
        }
        let analyzer = SpeechAnalyzer(modules: [module])
        if useContext, let c = context(args) { try await analyzer.setContext(c) }
        let collector = Task { () -> String in
            var text = ""
            for try await r in results { text += r }
            return text
        }
        let file = try AVAudioFile(forReading: url)
        if let last = try await analyzer.analyzeSequence(from: file) { try await analyzer.finalizeAndFinish(through: last) } else { await analyzer.cancelAndFinishNow() }
        print((dictation ? "Dictation" : "Speech   ") + (useContext ? " with context:    " : " without context: ") + (try await collector.value))
    }
}

// MARK: mic-users

func property<T>(_ object: AudioObjectID, _ selector: AudioObjectPropertySelector, _ initial: T) -> T? {
    var address = AudioObjectPropertyAddress(mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
    var value = initial
    var size = UInt32(MemoryLayout<T>.size)
    return AudioObjectGetPropertyData(object, &address, 0, nil, &size, &value) == noErr ? value : nil
}

func micUsers() {
    var address = AudioObjectPropertyAddress(mSelector: kAudioHardwarePropertyProcessObjectList, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
    var size: UInt32 = 0
    guard AudioObjectGetPropertyDataSize(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size) == noErr else { print("process list unavailable"); return }
    var ids = [AudioObjectID](repeating: 0, count: Int(size) / MemoryLayout<AudioObjectID>.size)
    AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size, &ids)
    var input = 0
    for id in ids {
        let running: UInt32 = property(id, kAudioProcessPropertyIsRunningInput, UInt32(0)) ?? 0
        guard running != 0 else { continue }
        input += 1
        let pid: pid_t = property(id, kAudioProcessPropertyPID, pid_t(0)) ?? 0
        let bundle: CFString? = property(id, kAudioProcessPropertyBundleID, nil as CFString?) ?? nil
        print("input running: pid \(pid) \(bundle.map { $0 as String } ?? "(no bundle id)")")
    }
    var defaultInput: AudioObjectID = 0
    var a = AudioObjectPropertyAddress(mSelector: kAudioHardwarePropertyDefaultInputDevice, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
    var s = UInt32(MemoryLayout<AudioObjectID>.size)
    AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &a, 0, nil, &s, &defaultInput)
    let somewhere: UInt32 = property(defaultInput, kAudioDevicePropertyDeviceIsRunningSomewhere, UInt32(0)) ?? 0
    print("\(ids.count) audio processes, \(input) running input; default input device running somewhere: \(somewhere != 0)")
}

// MARK: engine-tap

func engineTap(seconds: Double, vpio: Bool) throws {
    let engine = AVAudioEngine()
    if vpio { try engine.inputNode.setVoiceProcessingEnabled(true) }
    let format = engine.inputNode.outputFormat(forBus: 0)
    var peak: Float = -100, frames = 0
    let lock = NSLock()
    engine.inputNode.installTap(onBus: 0, bufferSize: 1_024, format: format) { buffer, _ in
        var sum: Float = 0
        let n = Int(buffer.frameLength)
        for i in 0..<n { let v = buffer.floatChannelData![0][i]; sum += v * v }
        let db = 10 * log10(max(sum / Float(max(n, 1)), 1e-10))
        lock.lock(); peak = max(peak, db); frames += n; lock.unlock()
    }
    try engine.start()
    log("engine tap started (voice processing \(vpio)), format \(format)")
    let end = Date().addingTimeInterval(seconds)
    while Date() < end {
        Thread.sleep(forTimeInterval: 1)
        lock.lock(); log(String(format: "tap: %d frames, peak %.1f dBFS", frames, peak)); peak = -100; lock.unlock()
    }
    engine.stop()
}

let args = Array(CommandLine.arguments.dropFirst())
do {
    switch args.first {
    case "write-forever": try writeForever(URL(fileURLWithPath: args[1]))
    case "readable": readable(Array(args.dropFirst()))
    case "live": try await live(URL(fileURLWithPath: args[1]), args: args)
    case "vocab": try await vocab(URL(fileURLWithPath: args[1]), args: args)
    case "mic-users": micUsers()
    case "engine-tap": try engineTap(seconds: Double(args[1]) ?? 10, vpio: args.contains("--vpio"))
    default: print("usage: see the header of probes.swift")
    }
} catch {
    log("error: \(error)")
    exit(1)
}
