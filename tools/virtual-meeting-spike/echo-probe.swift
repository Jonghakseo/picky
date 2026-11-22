// Virtual meeting stage 0 probe (docs/virtual-meeting-plan.md section 4). Not product code.
//
//   echo-probe <speech-file> [--out <dir>] [--only plain|vpio] [--external]
//
// Plays the file through the default output and records the default microphone from the same AVAudioEngine, once
// as dictation does today (`plain`) and once with voice processing on (`vpio`). It prints how loud the microphone
// was before and during playback in each run, and writes what the microphone heard (`mic-plain.wav`, `mic-vpio.wav`).
// The difference between the two playback levels is how much of Picky's own voice voice processing removes.
// With `--external` another process (`afplay`) plays the file and the engine only listens: that tells whether
// voice processing also removes sound the engine did not play.
// It makes sound and opens the microphone: run it only when the user expects it.

import AVFoundation
import CoreAudio
import Foundation

func log(_ s: String) { FileHandle.standardError.write((s + "\n").data(using: .utf8)!) }
func argValue(_ name: String, _ args: [String]) -> String? {
    guard let i = args.firstIndex(of: name), i + 1 < args.count else { return nil }
    return args[i + 1]
}

/// Mean power in dBFS, floored at -100.
func level(_ samples: ArraySlice<Float>) -> Double {
    guard !samples.isEmpty else { return -100 }
    var sum = 0.0
    for v in samples { sum += Double(v) * Double(v) }
    return max(10 * log10(max(sum / Double(samples.count), 1e-10)), -100)
}

func defaultDeviceName(_ selector: AudioObjectPropertySelector) -> String {
    var device = AudioDeviceID(0)
    var size = UInt32(MemoryLayout<AudioDeviceID>.size)
    var address = AudioObjectPropertyAddress(mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
    guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &address, 0, nil, &size, &device) == noErr else { return "unknown" }
    var name: Unmanaged<CFString>?
    size = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
    address.mSelector = kAudioObjectPropertyName
    guard AudioObjectGetPropertyData(device, &address, 0, nil, &size, &name) == noErr, let name else { return "unknown" }
    return name.takeRetainedValue() as String
}

struct RunResult {
    var name: String
    var sampleRate: Double
    var channels: UInt32
    var ambientDB: Double
    var playbackDB: Double
    /// Playback level of every microphone channel. Voice processing turns a MacBook's microphone into 9 channels.
    var channelPlaybackDB: [Double]
    var file: URL
}

/// Seconds of microphone recorded before the playback starts. The first part is left out of the ambient level:
/// voice processing settles for a moment after the engine starts.
let leadSeconds = 2.0
let settleSeconds = 0.8
let tailSeconds = 0.6

func run(speech: URL, vpio: Bool, external: Bool, out: URL) throws -> RunResult {
    let name = vpio ? "vpio" : "plain"
    let engine = AVAudioEngine()
    let input = engine.inputNode
    // Turning it on for the input turns it on for the output of the same engine: the output is the reference
    // the echo canceller subtracts.
    if vpio { try input.setVoiceProcessingEnabled(true) }
    let player = AVAudioPlayerNode()
    let file = try AVAudioFile(forReading: speech)
    if !external {
        engine.attach(player)
        engine.connect(player, to: engine.mainMixerNode, format: file.processingFormat)
    }
    if vpio, !external {
        // With voice processing the output unit fails to initialize (-10875) on the mixer's default stereo
        // connection, although the output node still reports stereo. A mono connection starts (MacBook Pro
        // speakers, macOS 27, 2026-11-21).
        log("vpio: output format \(engine.outputNode.outputFormat(forBus: 0)), microphone format \(input.outputFormat(forBus: 0))")
        let mono = AVAudioFormat(standardFormatWithSampleRate: input.outputFormat(forBus: 0).sampleRate, channels: 1)!
        engine.connect(engine.mainMixerNode, to: engine.outputNode, format: mono)
    }

    let format = input.outputFormat(forBus: 0)
    let channelCount = Int(format.channelCount)
    let lock = NSLock()
    var samples: [Float] = []
    var others = [[Float]](repeating: [], count: max(channelCount - 1, 0))
    input.installTap(onBus: 0, bufferSize: 4_096, format: format) { buffer, _ in
        guard let data = buffer.floatChannelData else { return }
        let count = Int(buffer.frameLength)
        lock.lock()
        samples.append(contentsOf: UnsafeBufferPointer(start: data[0], count: count))
        for channel in 1..<max(channelCount, 1) { others[channel - 1].append(contentsOf: UnsafeBufferPointer(start: data[channel], count: count)) }
        lock.unlock()
    }
    try engine.start()
    log("\(name): engine started, microphone format \(format)")
    Thread.sleep(forTimeInterval: leadSeconds)
    lock.lock(); let playbackStart = samples.count; lock.unlock()

    if external {
        let afplay = Process()
        afplay.executableURL = URL(fileURLWithPath: "/usr/bin/afplay")
        afplay.arguments = [speech.path]
        try afplay.run()
        afplay.waitUntilExit()
    } else {
        let done = DispatchSemaphore(value: 0)
        player.scheduleFile(file, at: nil, completionCallbackType: .dataPlayedBack) { _ in done.signal() }
        player.play()
        done.wait()
    }
    lock.lock(); let playbackEnd = samples.count; lock.unlock()
    Thread.sleep(forTimeInterval: tailSeconds)
    input.removeTap(onBus: 0)
    engine.stop()
    if vpio { try? input.setVoiceProcessingEnabled(false) }

    lock.lock(); let heard = samples; let otherChannels = others; lock.unlock()
    let settle = min(Int(settleSeconds * format.sampleRate), playbackStart)
    let url = out.appendingPathComponent("mic-\(name).wav")
    let mono = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: format.sampleRate, channels: 1, interleaved: false)!
    let buffer = AVAudioPCMBuffer(pcmFormat: mono, frameCapacity: AVAudioFrameCount(max(heard.count, 1)))!
    buffer.frameLength = AVAudioFrameCount(heard.count)
    heard.withUnsafeBufferPointer { source in
        if let base = source.baseAddress { buffer.floatChannelData![0].update(from: base, count: heard.count) }
    }
    let writer = try AVAudioFile(forWriting: url, settings: mono.settings, commonFormat: .pcmFormatFloat32, interleaved: false)
    try writer.write(from: buffer)

    return RunResult(
        name: name, sampleRate: format.sampleRate, channels: format.channelCount,
        ambientDB: level(heard[settle..<playbackStart]),
        playbackDB: level(heard[playbackStart..<min(playbackEnd, heard.count)]),
        channelPlaybackDB: ([heard] + otherChannels).map { level($0[min(playbackStart, $0.count)..<min(playbackEnd, $0.count)]) },
        file: url
    )
}

let args = Array(CommandLine.arguments.dropFirst())
guard let first = args.first, !first.hasPrefix("--") else {
    print("usage: echo-probe <speech-file> [--out <dir>] [--only plain|vpio] [--external]")
    exit(2)
}
let out = URL(fileURLWithPath: argValue("--out", args) ?? FileManager.default.currentDirectoryPath)
let only = argValue("--only", args)
do {
    try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
    log("output: \(defaultDeviceName(kAudioHardwarePropertyDefaultOutputDevice)), input: \(defaultDeviceName(kAudioHardwarePropertyDefaultInputDevice))")
    var results: [RunResult] = []
    for vpio in [false, true] where only == nil || only == (vpio ? "vpio" : "plain") {
        results.append(try run(speech: URL(fileURLWithPath: first), vpio: vpio, external: args.contains("--external"), out: out))
        Thread.sleep(forTimeInterval: 1)
    }
    for r in results {
        print(String(format: "%@: ambient %.1f dBFS, during playback %.1f dBFS (%.0f Hz, %d ch) -> %@",
                     r.name, r.ambientDB, r.playbackDB, r.sampleRate, r.channels, r.file.path))
        if r.channelPlaybackDB.count > 1 {
            print("  channels during playback: " + r.channelPlaybackDB.map { String(format: "%.1f", $0) }.joined(separator: ", "))
        }
    }
    if results.count == 2 {
        print(String(format: "voice processing lowered the playback level by %.1f dB; it sits %.1f dB above its own ambient level",
                     results[0].playbackDB - results[1].playbackDB, results[1].playbackDB - results[1].ambientDB))
    }
} catch {
    log("error: \(error)")
    exit(1)
}
