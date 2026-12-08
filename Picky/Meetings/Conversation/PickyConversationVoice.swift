//
//  PickyConversationVoice.swift
//  Picky
//
//  The persona's voice (docs/virtual-meeting-plan.md 3.8). Whatever the provider in Settings, the sound goes through the
//  meeting's engine, so voice processing removes it from the microphone and the system track records what was played:
//
//  - ElevenLabs, OpenAI, Azure already stream PCM. They get a player that hands their samples to the engine.
//  - Edge returns compressed audio; it is decoded to PCM.
//  - The system voice is synthesized to a file, then read.
//
//  With spoken replies off in Settings the system voice still speaks: a virtual meeting is a spoken conversation. A provider
//  that fails falls back to the system voice for the rest of the reply, as in the rest of the app.
//

import AppKit
import AVFoundation
import Foundation

/// Plays the persona's sentences, one at a time.
@MainActor
protocol PickyConversationSpeaking: AnyObject {
    /// Speaks `text` through the meeting's audio. `onStarted` runs when its first sound is out; `onFinish(true)` once it
    /// played to the end, `onFinish(false)` when no voice could play it; `onCut` instead of either when the audio dropped its
    /// sound before the end (the output device changed). None runs after `stop()`.
    func speak(_ text: String, turn: Int, onStarted: @escaping () -> Void, onCut: @escaping () -> Void, onFinish: @escaping (Bool) -> Void)
    /// Warms the voice for a sentence that plays after the current one.
    func prefetch(_ text: String)
    func stop()
}

/// Mono samples and their rate.
nonisolated struct PickyPCMClip: Sendable {
    var samples: [Float]
    var sampleRate: Double

    /// Channel 0 of an audio file, in its own sample rate.
    @concurrent
    static func read(_ url: URL) async throws -> PickyPCMClip {
        let file = try AVAudioFile(forReading: url)
        let format = file.processingFormat
        guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(max(file.length, 1))) else {
            throw PickyMeetingCaptureError.captureFailed("no audio buffer")
        }
        try file.read(into: buffer)
        guard let channel = buffer.floatChannelData?[0] else { return PickyPCMClip(samples: [], sampleRate: format.sampleRate) }
        return PickyPCMClip(samples: Array(UnsafeBufferPointer(start: channel, count: Int(buffer.frameLength))), sampleRate: format.sampleRate)
    }

    /// Compressed audio in memory (Edge's MP3), decoded through a temporary file.
    @concurrent
    static func decode(_ data: Data, fileExtension: String) async throws -> PickyPCMClip {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("picky-conversation-\(UUID().uuidString).\(fileExtension)")
        try data.write(to: url)
        defer { try? FileManager.default.removeItem(at: url) }
        return try await read(url)
    }

    /// Buffers of at most `seconds`, so a cut drops little and the engine's queue stays short.
    func buffers(seconds: TimeInterval = 0.1) -> [AVAudioPCMBuffer] {
        guard sampleRate > 0, let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: sampleRate, channels: 1, interleaved: false) else { return [] }
        let size = max(1, Int(seconds * sampleRate))
        return stride(from: 0, to: samples.count, by: size).compactMap { start in
            let count = min(size, samples.count - start)
            guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(count)) else { return nil }
            buffer.frameLength = AVAudioFrameCount(count)
            samples.withUnsafeBufferPointer { source in
                buffer.floatChannelData![0].update(from: source.baseAddress! + start, count: count)
            }
            return buffer
        }
    }
}

/// The player a streaming provider writes its 16-bit PCM to: it goes to the meeting's engine instead of an engine of its own.
@MainActor
final class PickyConversationStreamPlayer: PickyPCMStreamPlaying {
    private let output: PickyConversationOutput
    private var format: AVAudioFormat?
    private var generation = 0
    private var unheard = 0
    private var inputFinished = false
    private var onPlaybackFinished: (() -> Void)?

    init(output: PickyConversationOutput) {
        self.output = output
    }

    func start(sampleRate: Double, onFailure: @escaping () -> Void) {
        generation += 1
        unheard = 0
        inputFinished = false
        onPlaybackFinished = nil
        format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: sampleRate, channels: 1, interleaved: false)
        if format == nil { onFailure() }
    }

    func enqueue(_ samples: Data) {
        guard let format, let buffer = Self.makeBuffer(samples, format: format) else { return }
        unheard += 1
        let generation = generation
        output.schedule(buffer) { [weak self] in self?.played(generation: generation) }
    }

    func finishInput(onPlaybackFinished: @escaping () -> Void) {
        inputFinished = true
        self.onPlaybackFinished = onPlaybackFinished
        finishIfDrained()
    }

    func stop() {
        if unheard > 0 { output.interrupt() }
        generation += 1
        unheard = 0
        inputFinished = false
        onPlaybackFinished = nil
    }

    private func played(generation: Int) {
        guard generation == self.generation, unheard > 0 else { return }
        unheard -= 1
        finishIfDrained()
    }

    private func finishIfDrained() {
        guard inputFinished, unheard == 0, let callback = onPlaybackFinished else { return }
        onPlaybackFinished = nil
        callback()
    }

    private static func makeBuffer(_ samples: Data, format: AVAudioFormat) -> AVAudioPCMBuffer? {
        let frameCount = samples.count / 2
        guard frameCount > 0,
              let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(frameCount)),
              let channel = buffer.floatChannelData?[0] else { return nil }
        buffer.frameLength = AVAudioFrameCount(frameCount)
        samples.withUnsafeBytes { raw in
            for index in 0..<frameCount {
                channel[index] = Float(Int16(littleEndian: raw.loadUnaligned(fromByteOffset: index * 2, as: Int16.self))) / 32_768
            }
        }
        return buffer
    }
}

/// A voice that synthesizes a whole sentence, then plays it through the meeting's engine (Edge, the system voice).
@MainActor
final class PickyConversationClipVoice: PickySpeechPlaybackProvider {
    static let maximumPrefetches = 3

    let displayName: String
    let supportsIncrementalPlayback = true
    var isSpeaking: Bool { active != nil }

    private let output: PickyConversationOutput
    private let synthesize: @MainActor (String) async throws -> PickyPCMClip
    private var prefetched: [(key: String, task: Task<PickyPCMClip, Error>)] = []
    private var active: Active?

    private final class Active {
        let id = UUID()
        var task: Task<Void, Never>?
        var unheard = 0
        var scheduled = false
        var onFinish: ((Bool) -> Void)?
    }

    init(displayName: String, output: PickyConversationOutput, synthesize: @escaping @MainActor (String) async throws -> PickyPCMClip) {
        self.displayName = displayName
        self.output = output
        self.synthesize = synthesize
    }

    @discardableResult
    func speak(_ utterance: String, onFinish: @escaping (Bool) -> Void) -> Bool {
        let key = utterance.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !key.isEmpty else { return false }
        let synthesis = takePrefetched(key) ?? makeSynthesis(key)
        stopActive()
        let active = Active()
        active.onFinish = onFinish
        self.active = active
        let id = active.id
        active.task = Task { [weak self] in
            do {
                let clip = try await synthesis.value
                self?.play(clip, id: id)
            } catch {
                guard !Task.isCancelled else { return }
                print("🔊 \(self?.displayName ?? "voice") failed: \(error.localizedDescription)")
                self?.finish(id: id, played: false)
            }
        }
        return true
    }

    func prefetch(_ utterance: String) {
        let key = utterance.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !key.isEmpty, !prefetched.contains(where: { $0.key == key }) else { return }
        if prefetched.count >= Self.maximumPrefetches { prefetched.removeFirst().task.cancel() }
        prefetched.append((key, makeSynthesis(key)))
    }

    func stopSpeaking() {
        stopActive()
        for entry in prefetched { entry.task.cancel() }
        prefetched = []
    }

    private func makeSynthesis(_ key: String) -> Task<PickyPCMClip, Error> {
        let synthesize = synthesize
        return Task { try await synthesize(key) }
    }

    private func takePrefetched(_ key: String) -> Task<PickyPCMClip, Error>? {
        guard let index = prefetched.firstIndex(where: { $0.key == key }) else { return nil }
        return prefetched.remove(at: index).task
    }

    private func play(_ clip: PickyPCMClip, id: UUID) {
        guard let active, active.id == id else { return }
        let buffers = clip.buffers()
        guard !buffers.isEmpty else {
            finish(id: id, played: false)
            return
        }
        active.scheduled = true
        active.unheard = buffers.count
        for buffer in buffers {
            output.schedule(buffer) { [weak self] in
                guard let self, let current = self.active, current.id == id else { return }
                current.unheard -= 1
                if current.unheard == 0 { self.finish(id: id, played: true) }
            }
        }
    }

    private func finish(id: UUID, played: Bool) {
        guard let active, active.id == id else { return }
        self.active = nil
        let callback = active.onFinish
        active.onFinish = nil
        callback?(played)
    }

    private func stopActive() {
        guard let active else { return }
        self.active = nil
        active.onFinish = nil
        active.task?.cancel()
        if active.scheduled, active.unheard > 0 { output.interrupt() }
    }
}

/// The system voice written to a file instead of the speakers. One synthesizer per sentence, so the next one can be made
/// while the current one plays.
///
/// NSSpeechSynthesizer is deprecated but stays (see `PickyNSSpeechSynthesizing`), so its deprecation warnings are
/// silenced for this type.
@diagnose(DeprecatedDeclaration, as: ignored)
@MainActor
enum PickyConversationSystemSynthesis {
    static func synthesize(_ text: String) async throws -> PickyPCMClip {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("picky-conversation-\(UUID().uuidString).aiff")
        defer { try? FileManager.default.removeItem(at: url) }
        let synthesizer = NSSpeechSynthesizer()
        // The synthesizer holds its delegate weakly.
        var delegate: FileDelegate?
        let finished = try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Bool, Error>) in
            let made = FileDelegate { continuation.resume(returning: $0) }
            delegate = made
            synthesizer.delegate = made
            guard synthesizer.startSpeaking(text, to: url) else {
                synthesizer.delegate = nil
                made.cancel()
                continuation.resume(throwing: PickyMeetingCaptureError.captureFailed("the system voice did not start"))
                return
            }
        }
        synthesizer.delegate = nil
        withExtendedLifetime(delegate) {}
        guard finished else { throw PickyMeetingCaptureError.captureFailed("the system voice stopped early") }
        return try await PickyPCMClip.read(url)
    }

    private final class FileDelegate: NSObject, NSSpeechSynthesizerDelegate {
        private var done: ((Bool) -> Void)?

        init(done: @escaping (Bool) -> Void) {
            self.done = done
        }

        func cancel() {
            done = nil
        }

        func speechSynthesizer(_ sender: NSSpeechSynthesizer, didFinishSpeaking finishedSpeaking: Bool) {
            let callback = done
            done = nil
            callback?(finishedSpeaking)
        }
    }
}

/// Edge through the primary daemon (the same request `EdgeTTSSpeechPlaybackProvider` sends), decoded to PCM.
@MainActor
enum PickyConversationEdgeSynthesis {
    static func synthesize(
        _ text: String,
        voice: String,
        connectionInfoStore: (any PickyAgentdConnectionInfoReading)? = nil,
        urlSession: URLSession = .shared
    ) async throws -> PickyPCMClip {
        let connection = try (connectionInfoStore ?? PickyAgentdConnectionInfoStore()).readConnectionInfo()
        let request = try EdgeTTSSpeechPlaybackProvider.makeSpeechRequest(input: text, voice: voice, connection: connection)
        let (data, response) = try await urlSession.data(for: request)
        guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
            throw EdgeTTSError.httpError((response as? HTTPURLResponse)?.statusCode ?? 0)
        }
        guard !data.isEmpty else { throw EdgeTTSError.emptyResponse }
        return try await PickyPCMClip.decode(data, fileExtension: "mp3")
    }
}

/// The conversation's voice: a provider playing through the meeting's output, with a sentence's first sound reported.
@MainActor
final class PickyConversationVoice: PickyConversationSpeaking {
    private let provider: any PickySpeechPlaybackProvider
    private let output: PickyConversationOutput
    private var token = 0
    private var awaitingSound: (() -> Void)?
    /// The sentence being spoken, told when the audio drops its sound.
    private var awaitingCut: (() -> Void)?

    init(provider: any PickySpeechPlaybackProvider, output: PickyConversationOutput) {
        self.provider = provider
        self.output = output
        output.onAudio = { [weak self] in self?.soundStarted() }
        output.onDropped = { [weak self] in self?.soundDropped() }
    }

    func speak(_ text: String, turn: Int, onStarted: @escaping () -> Void, onCut: @escaping () -> Void, onFinish: @escaping (Bool) -> Void) {
        token += 1
        let token = token
        awaitingSound = onStarted
        awaitingCut = onCut
        var finished = false
        let complete: (Bool) -> Void = { [weak self] played in
            guard let self, self.token == token, !finished else { return }
            finished = true
            self.awaitingSound = nil
            self.awaitingCut = nil
            onFinish(played)
        }
        // One reply keeps one voice: a provider that fails falls back for the rest of this turn only.
        provider.setCurrentReply("virtual-meeting-turn-\(turn)")
        let started = provider.speak(text) { played in complete(played) }
        if !started { complete(false) }
    }

    func prefetch(_ text: String) {
        provider.prefetch(text)
    }

    func stop() {
        token += 1
        awaitingSound = nil
        awaitingCut = nil
        provider.stopSpeaking()
    }

    /// The buffers of the sentence that never played will not call back, so the provider would wait for them forever: it is
    /// stopped, and the sentence ends where the sound did.
    private func soundDropped() {
        guard let cut = awaitingCut else { return }
        token += 1
        awaitingSound = nil
        awaitingCut = nil
        provider.stopSpeaking()
        cut()
    }

    private func soundStarted() {
        guard let callback = awaitingSound else { return }
        awaitingSound = nil
        callback()
    }
}

enum PickyConversationVoiceFactory {
    /// The provider in Settings, playing through `output`, falling back to the system voice. With spoken replies off, the
    /// system voice.
    @MainActor
    static func make(
        output: PickyConversationOutput,
        settings loaded: PickySettings? = nil,
        environment: [String: String] = ProcessInfo.processInfo.environment,
        secretStore givenStore: PickySecretStoring? = nil
    ) -> any PickySpeechPlaybackProvider {
        let settings = loaded ?? PickySettingsStore().load()
        let secretStore = givenStore ?? PickySecretStore.shared
        let system = PickyConversationClipVoice(displayName: "macOS Speech", output: output) { text in
            try await PickyConversationSystemSynthesis.synthesize(text)
        }
        guard settings.ttsEnabled else { return system }
        let player: () -> any PickyPCMStreamPlaying = { PickyConversationStreamPlayer(output: output) }
        let primary: any PickySpeechPlaybackProvider
        switch settings.ttsProvider {
        case .openai:
            primary = OpenAISpeechPlaybackProvider(
                configuration: PickySpeechPlaybackProviderFactory.makeOpenAITTSConfiguration(settings: settings, environment: environment, secretStore: secretStore),
                voice: PickySpeechPlaybackProviderFactory.openAITTSVoice(settings: settings, environment: environment),
                instructions: AzureOpenAIKeychainStore.value(for: "OPENAI_TTS_INSTRUCTIONS", environment: environment),
                modelName: PickySpeechPlaybackProviderFactory.openAITTSModel(settings: settings, environment: environment),
                makePlayer: player
            )
        case .azure:
            primary = AzureOpenAISpeechPlaybackProvider(
                configuration: PickySpeechPlaybackProviderFactory.makeAzureOpenAITTSConfiguration(settings: settings, environment: environment, secretStore: secretStore),
                voice: PickySpeechPlaybackProviderFactory.azureOpenAITTSVoice(settings: settings, environment: environment),
                instructions: AzureOpenAIKeychainStore.value(for: "AZURE_OPENAI_TTS_INSTRUCTIONS", environment: environment),
                modelName: AzureOpenAIKeychainStore.value(for: "AZURE_OPENAI_TTS_MODEL", environment: environment),
                makePlayer: player
            )
        case .elevenLabs:
            primary = ElevenLabsSpeechPlaybackProvider(
                configuration: PickySpeechPlaybackProviderFactory.makeElevenLabsTTSConfiguration(settings: settings, environment: environment, secretStore: secretStore),
                makePlayer: player
            )
        case .edge:
            let voice = settings.edgeTTSVoice.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "ko-KR-SunHiNeural" : settings.edgeTTSVoice
            primary = PickyConversationClipVoice(displayName: "Edge", output: output) { text in
                try await PickyConversationEdgeSynthesis.synthesize(text, voice: voice)
            }
        case .local, .groq:
            return system
        }
        return PickyFallbackSpeechPlaybackProvider(primary: primary, fallback: system)
    }
}
