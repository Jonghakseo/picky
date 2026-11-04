// Meeting mode step 0 spike (docs/meeting-mode-plan.md section 6). Not product code.
//
//   meeting-spike record --seconds <n> --out <dir>          ScreenCaptureKit: system audio + microphone, two tracks
//   meeting-spike import <audio-or-video-file> --out <dir>  one file, e.g. a phone recording
//   meeting-spike transcribe <dir> --engine apple|groq [--model whisper-large-v3-turbo] [--prompt "names"] [--keychain]
//                            [--chunk-seconds 600] [--rpm 5]
//   meeting-spike analyze <dir>                             echo delay/leak between the tracks
//   meeting-spike score <dir> --reference <txt>             character error rate of every transcript in <dir>
//
// A meeting folder follows the planned layout (plan 5.1): audio/ holds the tracks, transcripts/ the results, meeting.json the facts.
// Groq needs GROQ_API_KEY, or --keychain to read the key Picky saved (macOS may ask to allow the access).

import AVFoundation
import CoreMedia
import Foundation
import ScreenCaptureKit
import Speech

let sampleRate = 16_000.0

struct SpikeError: Error, CustomStringConvertible { let description: String; init(_ d: String) { description = d } }

func log(_ s: String) { FileHandle.standardError.write((s + "\n").data(using: .utf8)!) }

func argValue(_ name: String, _ args: [String]) -> String? {
    guard let i = args.firstIndex(of: name), i + 1 < args.count else { return nil }
    return args[i + 1]
}

// MARK: - Meeting folder

struct MeetingInfo: Codable {
    var source: String // recorded | imported
    var createdAt: String
    var seconds: Double = 0
    var tracks: [String: Double] = [:] // track -> first sample host time (recorded only)
    var originalName: String?
    var sha256: String?
    var files: [String: Int] = [:] // relative path -> bytes
}

func readInfo(_ dir: URL) throws -> MeetingInfo {
    try JSONDecoder().decode(MeetingInfo.self, from: Data(contentsOf: dir.appendingPathComponent("meeting.json")))
}

func writeJSON<T: Encodable>(_ value: T, _ url: URL) throws {
    let enc = JSONEncoder(); enc.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
    try enc.encode(value).write(to: url)
}

func fileSize(_ url: URL) -> Int { (try? FileManager.default.attributesOfItem(atPath: url.path)[.size] as? Int) ?? 0 }

// MARK: - Audio helpers

/// Any file AVFoundation opens (audio or the first audio track of a video), as 16 kHz mono Float32.
func loadMono16k(_ url: URL) async throws -> [Float] {
    let asset = AVURLAsset(url: url)
    guard let track = try await asset.loadTracks(withMediaType: .audio).first else { throw SpikeError("no audio track: \(url.lastPathComponent)") }
    let reader = try AVAssetReader(asset: asset)
    let output = AVAssetReaderTrackOutput(track: track, outputSettings: [
        AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: sampleRate, AVNumberOfChannelsKey: 1,
        AVLinearPCMBitDepthKey: 32, AVLinearPCMIsFloatKey: true, AVLinearPCMIsNonInterleaved: false, AVLinearPCMIsBigEndianKey: false,
    ])
    reader.add(output)
    guard reader.startReading() else { throw SpikeError("cannot read \(url.lastPathComponent): \(reader.error.map { "\($0)" } ?? "?")") }
    var samples: [Float] = []
    while let buffer = output.copyNextSampleBuffer() {
        guard let block = buffer.dataBuffer else { continue }
        let length = CMBlockBufferGetDataLength(block)
        var chunk = [Float](repeating: 0, count: length / 4)
        chunk.withUnsafeMutableBytes { _ = CMBlockBufferCopyDataBytes(block, atOffset: 0, dataLength: length, destination: $0.baseAddress!) }
        samples += chunk
    }
    if reader.status == .failed { throw SpikeError("read failed: \(reader.error.map { "\($0)" } ?? "?")") }
    return samples
}

func wavData(_ samples: ArraySlice<Float>) -> Data {
    var d = Data()
    func u32(_ v: UInt32) { var x = v.littleEndian; d.append(Data(bytes: &x, count: 4)) }
    func u16(_ v: UInt16) { var x = v.littleEndian; d.append(Data(bytes: &x, count: 2)) }
    let bytes = UInt32(samples.count * 2)
    d.append("RIFF".data(using: .ascii)!); u32(36 + bytes); d.append("WAVEfmt ".data(using: .ascii)!)
    u32(16); u16(1); u16(1); u32(UInt32(sampleRate)); u32(UInt32(sampleRate) * 2); u16(2); u16(16)
    d.append("data".data(using: .ascii)!); u32(bytes)
    var pcm = [Int16](repeating: 0, count: samples.count)
    for (i, s) in samples.enumerated() { pcm[i] = Int16(max(-1, min(1, s)) * 32767) }
    pcm.withUnsafeBytes { d.append(contentsOf: $0) }
    return d
}

/// The planned archive format: AAC, 16 kHz mono, 32 kbit/s.
func writeM4A(_ samples: [Float], _ url: URL) throws {
    try? FileManager.default.removeItem(at: url)
    let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: sampleRate, channels: 1, interleaved: false)!
    let file = try AVAudioFile(forWriting: url, settings: [
        AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: sampleRate, AVNumberOfChannelsKey: 1, AVEncoderBitRateKey: 32_000,
    ], commonFormat: .pcmFormatFloat32, interleaved: false)
    var offset = 0
    while offset < samples.count {
        let n = min(16_384, samples.count - offset)
        let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(n))!
        buffer.frameLength = AVAudioFrameCount(n)
        samples.withUnsafeBufferPointer { src in buffer.floatChannelData![0].update(from: src.baseAddress! + offset, count: n) }
        try file.write(from: buffer)
        offset += n
    }
}

/// 10 ms RMS envelope in dBFS.
func envelope(_ s: [Float], frame: Int = 160) -> [Float] {
    stride(from: 0, to: s.count, by: frame).map { start in
        let end = min(start + frame, s.count)
        var sum: Float = 0
        for i in start..<end { sum += s[i] * s[i] }
        return 10 * log10(max(sum / Float(max(1, end - start)), 1e-10))
    }
}

func rmsDB(_ s: [Float], _ from: Double, _ to: Double) -> Float {
    let a = max(0, Int(from * sampleRate)), b = min(s.count, Int(to * sampleRate))
    guard b > a else { return -100 }
    var sum: Float = 0
    for i in a..<b { sum += s[i] * s[i] }
    return 10 * log10(max(sum / Float(b - a), 1e-10))
}

// MARK: - record

final class Recorder: NSObject, SCStreamOutput, SCStreamDelegate {
    let queue = DispatchQueue(label: "meeting-spike.audio")
    let dir: URL
    var files: [String: AVAudioFile] = [:]
    var firstPTS: [String: Double] = [:]
    var failures: [String] = []
    init(dir: URL) { self.dir = dir }

    func stream(_ stream: SCStream, didOutputSampleBuffer sb: CMSampleBuffer, of type: SCStreamOutputType) {
        let name: String
        switch type { case .audio: name = "system"; case .microphone: name = "mic"; default: return }
        guard sb.isValid, let description = sb.formatDescription else { return }
        do {
            try sb.withAudioBufferList { list, _ in
                let format = AVAudioFormat(cmAudioFormatDescription: description)
                guard let pcm = AVAudioPCMBuffer(pcmFormat: format, bufferListNoCopy: list.unsafePointer) else { return }
                if files[name] == nil {
                    files[name] = try AVAudioFile(forWriting: dir.appendingPathComponent("audio/\(name).caf"), settings: format.settings,
                                                  commonFormat: format.commonFormat, interleaved: format.isInterleaved)
                    firstPTS[name] = sb.presentationTimeStamp.seconds
                }
                try files[name]!.write(from: pcm)
            }
        } catch { if failures.count < 5 { failures.append("\(name): \(error)") } }
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) { log("stream stopped: \(error)") }
}

func record(seconds: Double, dir: URL) async throws {
    try FileManager.default.createDirectory(at: dir.appendingPathComponent("audio"), withIntermediateDirectories: true)
    let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
    guard let display = content.displays.first else { throw SpikeError("no display") }
    let config = SCStreamConfiguration()
    config.width = 2; config.height = 2
    config.minimumFrameInterval = CMTime(value: 1, timescale: 1)
    config.capturesAudio = true
    config.sampleRate = 48_000
    config.channelCount = 2
    config.excludesCurrentProcessAudio = true
    config.captureMicrophone = true
    let recorder = Recorder(dir: dir)
    let stream = SCStream(filter: SCContentFilter(display: display, excludingWindows: []), configuration: config, delegate: recorder)
    for type in [SCStreamOutputType.screen, .audio, .microphone] { try stream.addStreamOutput(recorder, type: type, sampleHandlerQueue: recorder.queue) }
    let started = Date()
    try await stream.startCapture()
    log("recording \(Int(seconds))s ...")
    try await Task.sleep(nanoseconds: UInt64(seconds * 1e9))
    try await stream.stopCapture()
    let (pts, failures) = recorder.queue.sync { () -> ([String: Double], [String]) in recorder.files = [:]; return (recorder.firstPTS, recorder.failures) }
    failures.forEach { log("write error: \($0)") }
    var info = MeetingInfo(source: "recorded", createdAt: ISO8601DateFormatter().string(from: started))
    info.tracks = pts
    try await finalize(dir: dir, info: &info)
}

/// Aligns the recorded tracks, writes the AAC archive per track and audio/mix.wav (the transcription input).
func finalize(dir: URL, info: inout MeetingInfo) async throws {
    let audio = dir.appendingPathComponent("audio")
    var tracks: [String: [Float]] = [:]
    if info.source == "recorded" {
        let base = info.tracks.values.min() ?? 0
        for (name, pts) in info.tracks {
            let raw = try await loadMono16k(audio.appendingPathComponent("\(name).caf"))
            tracks[name] = [Float](repeating: 0, count: Int((pts - base) * sampleRate)) + raw
            try writeM4A(tracks[name]!, audio.appendingPathComponent("\(name).m4a"))
        }
        if tracks["mic"] == nil { log("warning: no microphone samples (permission, or macOS < 15)") }
        if tracks["system"] == nil { log("warning: no system audio samples") }
    } else {
        tracks["original"] = try await loadMono16k(audio.appendingPathComponent(info.originalName!))
    }
    let length = tracks.values.map(\.count).max() ?? 0
    var mix = [Float](repeating: 0, count: length)
    for t in tracks.values { for i in t.indices { mix[i] += t[i] } }
    try wavData(mix[...]).write(to: audio.appendingPathComponent("mix.wav"))
    info.seconds = Double(length) / sampleRate
    for name in (try? FileManager.default.contentsOfDirectory(atPath: audio.path)) ?? [] {
        info.files["audio/\(name)"] = fileSize(audio.appendingPathComponent(name))
    }
    try writeJSON(info, dir.appendingPathComponent("meeting.json"))
    log(String(format: "%.1fs, files: %@", info.seconds, info.files.sorted { $0.key < $1.key }.map { "\($0.key)=\($0.value)" }.joined(separator: ", ")))
}

func importFile(_ source: URL, dir: URL) async throws {
    let audio = dir.appendingPathComponent("audio")
    try FileManager.default.createDirectory(at: audio, withIntermediateDirectories: true)
    let name = "original." + (source.pathExtension.isEmpty ? "bin" : source.pathExtension.lowercased())
    try? FileManager.default.removeItem(at: audio.appendingPathComponent(name))
    try FileManager.default.copyItem(at: source, to: audio.appendingPathComponent(name))
    var info = MeetingInfo(source: "imported", createdAt: ISO8601DateFormatter().string(from: Date()))
    info.originalName = name
    let shasum = Process(); let pipe = Pipe()
    shasum.executableURL = URL(fileURLWithPath: "/usr/bin/shasum"); shasum.arguments = ["-a", "256", source.path]; shasum.standardOutput = pipe
    try shasum.run(); shasum.waitUntilExit()
    info.sha256 = String(data: pipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8)?.split(separator: " ").first.map(String.init)
    try await finalize(dir: dir, info: &info)
}

// MARK: - transcribe

struct Segment: Codable { var start: Double; var end: Double; var text: String; var speaker: String?; var noSpeechProb: Double?; var suspect: Bool? }
struct TranscriptRun: Codable {
    var engine: String; var language: String; var elapsedSeconds: Double; var audioSeconds: Double
    var sentSeconds: Double?; var billedSeconds: Double?; var requests: Int?; var segments: [Segment]
}

func transcribeApple(_ mix: URL) async throws -> [Segment] {
    guard let locale = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: "ko-KR")) else { throw SpikeError("SpeechTranscriber has no Korean") }
    let transcriber = SpeechTranscriber(locale: locale, transcriptionOptions: [], reportingOptions: [], attributeOptions: [.audioTimeRange])
    if let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
        log("downloading the Korean speech model ...")
        try await request.downloadAndInstall()
    }
    let analyzer = SpeechAnalyzer(modules: [transcriber])
    let collector = Task { () -> [Segment] in
        var out: [Segment] = []
        for try await result in transcriber.results {
            let text = String(result.text.characters).trimmingCharacters(in: .whitespacesAndNewlines)
            if !text.isEmpty { out.append(Segment(start: result.range.start.seconds, end: result.range.end.seconds, text: text)) }
        }
        return out
    }
    let file = try AVAudioFile(forReading: mix)
    if let last = try await analyzer.analyzeSequence(from: file) { try await analyzer.finalizeAndFinish(through: last) } else { await analyzer.cancelAndFinishNow() }
    return try await collector.value
}

/// Cuts near `target` seconds at the quietest 100 ms of the last minute before it, so a cut rarely splits a word. 16 kHz 16-bit
/// WAV is 32 KB/s, so the target stays under 700 s to fit Groq's 25 MB free-tier upload. Silent chunks are skipped, and silence
/// at a chunk's ends is not sent (it is billed and confuses Whisper). A target of 0 sends the whole recording as one chunk.
func groqChunks(_ mix: [Float], target: Double) -> [(start: Int, end: Int)] {
    let env = envelope(mix, frame: 1_600)
    let window = min(60, target / 3)
    var chunks: [(Int, Int)] = []
    var start = 0
    while start < mix.count {
        var end = mix.count
        if target > 0, mix.count - start > Int((target + window / 2) * sampleRate) {
            let lo = (start + Int((target - window) * sampleRate)) / 1_600, hi = (start + Int(target * sampleRate)) / 1_600
            let quietest = (lo..<hi).min { env[$0] < env[$1] }!
            end = quietest * 1_600
        }
        // Trim silence at both ends, keeping 300 ms: whisper-large-v3 dropped a whole chunk that began with 3.6 s of silence (plan 8.2).
        let frames = Array((start / 1_600)..<min(env.count, max(start / 1_600 + 1, end / 1_600)))
        if let first = frames.first(where: { env[$0] > -45 }), let last = frames.last(where: { env[$0] > -45 }) {
            chunks.append((max(start, (first - 3) * 1_600), min(end, (last + 4) * 1_600)))
        }
        start = end
    }
    return chunks
}

func groqKey(useKeychain: Bool) throws -> String {
    if let key = ProcessInfo.processInfo.environment["GROQ_API_KEY"], !key.isEmpty { return key }
    guard useKeychain else { throw SpikeError("set GROQ_API_KEY, or pass --keychain to read the key saved in Picky") }
    let p = Process(); let pipe = Pipe()
    p.executableURL = URL(fileURLWithPath: "/usr/bin/security")
    p.arguments = ["find-generic-password", "-s", "com.jonghakseo.picky.secrets", "-a", "GROQ_STT_API_KEY", "-w"]
    p.standardOutput = pipe
    try p.run(); p.waitUntilExit()
    let key = String(data: pipe.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    guard p.terminationStatus == 0, !key.isEmpty else { throw SpikeError("no Groq key in the Keychain") }
    return key
}

struct GroqProgress: Codable { var model: String; var chunkSeconds: Double; var doneUntil: Int; var segments: [Segment]; var sent: Double; var billed: Double; var requests: Int }

/// Paced so a meeting never takes the whole organization limit that dictation shares (plan 3.2): at most `rpm` requests a
/// minute, and a 429 waits at least 10 s, doubling up to 2 minutes. Progress is saved after every chunk, and a rerun with
/// the same model and chunk size continues from it.
func transcribeGroq(_ mix: [Float], model: String, prompt: String?, key: String, chunkSeconds: Double, rpm: Double,
                    progressURL: URL, run: inout TranscriptRun) async throws -> [Segment] {
    struct Response: Decodable { struct S: Decodable { let start: Double; let end: Double; let text: String; let no_speech_prob: Double? }; let segments: [S]? ; let text: String? }
    var progress = GroqProgress(model: model, chunkSeconds: chunkSeconds, doneUntil: 0, segments: [], sent: 0, billed: 0, requests: 0)
    if let saved = try? JSONDecoder().decode(GroqProgress.self, from: Data(contentsOf: progressURL)), saved.model == model, saved.chunkSeconds == chunkSeconds {
        progress = saved
        log(String(format: "resuming at %.1fs", Double(saved.doneUntil) / sampleRate))
    }
    let interval = 60 / max(rpm, 0.1)
    var lastRequest = Date.distantPast
    for (start, end) in groqChunks(mix, target: chunkSeconds) where end > progress.doneUntil {
        let seconds = Double(end - start) / sampleRate
        let boundary = "spike-\(UUID().uuidString)"
        var body = Data()
        func field(_ name: String, _ value: String) { body.append("--\(boundary)\r\nContent-Disposition: form-data; name=\"\(name)\"\r\n\r\n\(value)\r\n".data(using: .utf8)!) }
        field("model", model); field("language", "ko"); field("response_format", "verbose_json"); field("temperature", "0")
        if let prompt { field("prompt", prompt) }
        // A whole recording goes as AAC (about 17 MB an hour, so up to about 85 minutes), a chunk as WAV. Both must fit the 25 MB
        // free-tier upload.
        let file: Data, fileName: String, contentType: String
        if chunkSeconds <= 0 {
            let temporary = FileManager.default.temporaryDirectory.appendingPathComponent("meeting-spike-\(UUID().uuidString).m4a")
            try writeM4A(Array(mix[start..<end]), temporary)
            file = try Data(contentsOf: temporary); fileName = "meeting.m4a"; contentType = "audio/mp4"
            try? FileManager.default.removeItem(at: temporary)
        } else {
            file = wavData(mix[start..<end]); fileName = "chunk.wav"; contentType = "audio/wav"
        }
        guard file.count <= 25 * 1_000_000 else { throw SpikeError("upload is \(file.count / 1_000_000) MB, over 25 MB; use a smaller --chunk-seconds") }
        body.append("--\(boundary)\r\nContent-Disposition: form-data; name=\"file\"; filename=\"\(fileName)\"\r\nContent-Type: \(contentType)\r\n\r\n".data(using: .utf8)!)
        body.append(file); body.append("\r\n--\(boundary)--\r\n".data(using: .utf8)!)
        var request = URLRequest(url: URL(string: "https://api.groq.com/openai/v1/audio/transcriptions")!)
        request.httpMethod = "POST"; request.httpBody = body; request.timeoutInterval = 300
        request.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization")
        request.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        var backoff = 10.0
        while true {
            let pause = interval - Date().timeIntervalSince(lastRequest)
            if pause > 0 { try await Task.sleep(nanoseconds: UInt64(pause * 1e9)) }
            lastRequest = Date()
            progress.requests += 1
            let (data, response) = try await URLSession.shared.data(for: request)
            let http = response as! HTTPURLResponse
            if http.statusCode == 429 {
                let wait = max(Double(http.value(forHTTPHeaderField: "retry-after") ?? "") ?? 0, backoff)
                backoff = min(backoff * 2, 120)
                log("429, waiting \(Int(wait))s: \(String(data: data, encoding: .utf8)?.prefix(160) ?? "")")
                try await Task.sleep(nanoseconds: UInt64(wait * 1e9)); continue
            }
            guard http.statusCode == 200 else { throw SpikeError("Groq HTTP \(http.statusCode): \(String(data: data, encoding: .utf8) ?? "")") }
            let decoded = try JSONDecoder().decode(Response.self, from: data)
            let offset = Double(start) / sampleRate
            for s in decoded.segments ?? [] {
                let text = s.text.trimmingCharacters(in: .whitespacesAndNewlines)
                guard !text.isEmpty else { continue }
                let suspect = (s.no_speech_prob ?? 0) > 0.6
                progress.segments.append(Segment(start: offset + s.start, end: offset + s.end, text: text, noSpeechProb: s.no_speech_prob, suspect: suspect ? true : nil))
            }
            break
        }
        progress.sent += seconds; progress.billed += max(10, seconds); progress.doneUntil = end
        try writeJSON(progress, progressURL)
        log(String(format: "chunk %.1f-%.1fs done", Double(start) / sampleRate, Double(end) / sampleRate))
    }
    run.sentSeconds = progress.sent; run.billedSeconds = progress.billed; run.requests = progress.requests
    try? FileManager.default.removeItem(at: progressURL)
    return progress.segments
}

/// "me" or "them" from which recorded track was louder over the segment; nothing for an imported single file.
func attributeSpeakers(_ segments: inout [Segment], dir: URL) async throws {
    let audio = dir.appendingPathComponent("audio")
    guard FileManager.default.fileExists(atPath: audio.appendingPathComponent("system.m4a").path),
          FileManager.default.fileExists(atPath: audio.appendingPathComponent("mic.m4a").path) else { return }
    let system = try await loadMono16k(audio.appendingPathComponent("system.m4a"))
    let mic = try await loadMono16k(audio.appendingPathComponent("mic.m4a"))
    for i in segments.indices {
        let s = rmsDB(system, segments[i].start, segments[i].end), m = rmsDB(mic, segments[i].start, segments[i].end)
        segments[i].speaker = max(s, m) < -50 ? nil : (m - s > 6 ? "me" : "them")
    }
}

func transcribe(dir: URL, engine: String, args: [String]) async throws {
    let mixURL = dir.appendingPathComponent("audio/mix.wav")
    let mix = try await loadMono16k(mixURL)
    let clock = Date()
    var run = TranscriptRun(engine: engine, language: "ko", elapsedSeconds: 0, audioSeconds: Double(mix.count) / sampleRate, segments: [])
    var name = engine
    switch engine {
    case "apple": run.segments = try await transcribeApple(mixURL)
    case "groq":
        let model = argValue("--model", args) ?? "whisper-large-v3-turbo"
        run.engine = "groq:\(model)"; name = "groq-\(model)"
        let chunk = min(Double(argValue("--chunk-seconds", args) ?? "600") ?? 600, 700)
        if argValue("--chunk-seconds", args) != nil { name += chunk <= 0 ? "-whole" : "-\(Int(chunk))s" }
        let progressURL = dir.appendingPathComponent("transcripts/\(name).progress.json")
        try FileManager.default.createDirectory(at: progressURL.deletingLastPathComponent(), withIntermediateDirectories: true)
        run.segments = try await transcribeGroq(mix, model: model, prompt: argValue("--prompt", args), key: groqKey(useKeychain: args.contains("--keychain")),
                                                chunkSeconds: chunk, rpm: Double(argValue("--rpm", args) ?? "5") ?? 5, progressURL: progressURL, run: &run)
    default: throw SpikeError("unknown engine \(engine)")
    }
    run.elapsedSeconds = Date().timeIntervalSince(clock)
    try await attributeSpeakers(&run.segments, dir: dir)
    let out = dir.appendingPathComponent("transcripts")
    try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
    try writeJSON(run, out.appendingPathComponent("\(name).json"))
    let md = run.segments.map { s in
        String(format: "[%02d:%05.2f] ", Int(s.start) / 60, s.start.truncatingRemainder(dividingBy: 60)) + (s.speaker.map { "\($0): " } ?? "") + s.text + (s.suspect == true ? "  (환각 후보)" : "")
    }.joined(separator: "\n")
    try (md + "\n").write(to: out.appendingPathComponent("\(name).md"), atomically: true, encoding: .utf8)
    log(String(format: "%@: %d segments, %.1fs for %.1fs of audio", run.engine, run.segments.count, run.elapsedSeconds, run.audioSeconds)
        + (run.billedSeconds.map { String(format: ", sent %.1fs, billed %.1fs, %d requests", run.sentSeconds!, $0, run.requests!) } ?? ""))
    print(md)
}

// MARK: - analyze, score

struct EchoReport: Codable { var lagMs: Int; var correlation: Double; var micDBWhileSystemTalks: Double; var micDBWhileSystemQuiet: Double; var systemActiveFrames: Int }

func analyze(dir: URL) async throws {
    let audio = dir.appendingPathComponent("audio")
    let system = envelope(try await loadMono16k(audio.appendingPathComponent("system.m4a")))
    let mic = envelope(try await loadMono16k(audio.appendingPathComponent("mic.m4a")))
    let n = min(system.count, mic.count)
    let active = (0..<n).filter { system[$0] > -45 }
    func median(_ v: [Float]) -> Double { v.isEmpty ? -100 : Double(v.sorted()[v.count / 2]) }
    var best = (lag: 0, r: -1.0)
    for lag in 0...50 { // 0..500 ms: how much later the system audio shows up in the microphone
        let idx = active.filter { $0 + lag < n }
        guard idx.count > 20 else { continue }
        let xs = idx.map { Double(system[$0]) }, ys = idx.map { Double(mic[$0 + lag]) }
        let mx = xs.reduce(0, +) / Double(xs.count), my = ys.reduce(0, +) / Double(ys.count)
        var sxy = 0.0, sxx = 0.0, syy = 0.0
        for k in xs.indices { sxy += (xs[k] - mx) * (ys[k] - my); sxx += (xs[k] - mx) * (xs[k] - mx); syy += (ys[k] - my) * (ys[k] - my) }
        let r = sxy / max(sqrt(sxx * syy), 1e-9)
        if r > best.r { best = (lag, r) }
    }
    let quiet = (0..<n).filter { system[$0] < -60 }
    let report = EchoReport(lagMs: best.lag * 10, correlation: (best.r * 1000).rounded() / 1000,
                            micDBWhileSystemTalks: median(active.map { mic[$0] }), micDBWhileSystemQuiet: median(quiet.map { mic[$0] }), systemActiveFrames: active.count)
    try writeJSON(report, dir.appendingPathComponent("echo.json"))
    print(String(data: try JSONEncoder().encode(report), encoding: .utf8)!)
}

func normalized(_ s: String) -> [Character] { Array(s.filter { $0.isLetter || $0.isNumber }.lowercased()) }

func cer(_ ref: [Character], _ hyp: [Character]) -> Double {
    guard !ref.isEmpty else { return hyp.isEmpty ? 0 : 1 }
    var prev = Array(0...hyp.count), cur = [Int](repeating: 0, count: hyp.count + 1)
    for i in 1...ref.count {
        cur[0] = i
        for j in stride(from: 1, through: hyp.count, by: 1) { cur[j] = min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ref[i - 1] == hyp[j - 1] ? 0 : 1)) }
        swap(&prev, &cur)
    }
    return Double(prev[hyp.count]) / Double(ref.count)
}

func score(dir: URL, reference: URL) throws {
    let ref = normalized(try String(contentsOf: reference, encoding: .utf8))
    let out = dir.appendingPathComponent("transcripts")
    for name in try FileManager.default.contentsOfDirectory(atPath: out.path).sorted() where name.hasSuffix(".json") {
        let run = try JSONDecoder().decode(TranscriptRun.self, from: Data(contentsOf: out.appendingPathComponent(name)))
        let hyp = normalized(run.segments.map(\.text).joined())
        print(String(format: "%@: CER %.1f%% (%d ref chars, %d hyp chars)", run.engine, cer(ref, hyp) * 100, ref.count, hyp.count))
    }
}

// MARK: - main

let args = Array(CommandLine.arguments.dropFirst())
do {
    switch args.first {
    case "record":
        guard let out = argValue("--out", args) else { throw SpikeError("--out <dir>") }
        try await record(seconds: Double(argValue("--seconds", args) ?? "30") ?? 30, dir: URL(fileURLWithPath: out))
    case "import":
        guard args.count > 1, let out = argValue("--out", args) else { throw SpikeError("import <file> --out <dir>") }
        try await importFile(URL(fileURLWithPath: args[1]), dir: URL(fileURLWithPath: out))
    case "transcribe":
        guard args.count > 1 else { throw SpikeError("transcribe <dir> --engine apple|groq") }
        try await transcribe(dir: URL(fileURLWithPath: args[1]), engine: argValue("--engine", args) ?? "apple", args: args)
    case "analyze":
        guard args.count > 1 else { throw SpikeError("analyze <dir>") }
        try await analyze(dir: URL(fileURLWithPath: args[1]))
    case "score":
        guard args.count > 1, let ref = argValue("--reference", args) else { throw SpikeError("score <dir> --reference <txt>") }
        try score(dir: URL(fileURLWithPath: args[1]), reference: URL(fileURLWithPath: ref))
    default:
        print("usage: meeting-spike record|import|transcribe|analyze|score (see the header of meeting-spike.swift)")
    }
} catch {
    log("error: \(error)")
    exit(1)
}
