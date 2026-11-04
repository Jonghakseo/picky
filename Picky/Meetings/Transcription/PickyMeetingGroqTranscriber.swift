//
//  PickyMeetingGroqTranscriber.swift
//  Picky
//
//  The Groq final transcript (plan 3.2): the recording goes up whole when it fits the meeting's share of an hour,
//  otherwise in pieces cut at quiet points. Each finished piece is saved, so a pause for Groq's limit, a quit, or
//  a failure resumes after the last piece instead of paying for the audio again.
//

import Foundation

/// Where the Groq key, base URL, and language come from: the dictation settings. Read on every use so a key saved in
/// Settings applies to the next meeting without rebuilding anything.
nonisolated struct PickyMeetingGroqConfiguration: Sendable {
    var baseURL: URL
    var apiKey: @MainActor @Sendable () -> String?
    /// The Groq dictation language when set, else nil (the app language is used then).
    var languageSetting: @MainActor @Sendable () -> String?

    @MainActor
    static func live() -> PickyMeetingGroqConfiguration {
        let secretStore = PickySecretStore.shared
        let environment = ProcessInfo.processInfo.environment
        let settingsStore = PickySettingsStore()
        return PickyMeetingGroqConfiguration(
            baseURL: GroqTranscriptionDefaults.baseURL,
            apiKey: { BuddyTranscriptionProviderFactory.groqAPIKey(secretStore: secretStore, environment: environment) },
            languageSetting: { settingsStore.load().groqSTTLanguage }
        )
    }
}

/// What a Groq run has finished, kept on disk between attempts.
nonisolated struct PickyGroqTranscriptionProgress: Codable, Equatable, Sendable {
    struct Segment: Codable, Equatable, Sendable {
        var startMs: Int
        var endMs: Int
        var text: String
        var suspect: Bool
    }

    var model: String
    /// The planned pieces as `start-end` seconds; progress from a different plan (the audio changed) is not reused.
    var plan: [String]
    var finishedChunks: Int
    var sentSeconds: Double
    var segments: [Segment]

    static func signature(of chunks: [PickyGroqChunkPlanner.Chunk]) -> [String] {
        chunks.map { String(format: "%.1f-%.1f", $0.start, $0.end) }
    }

    /// Where the finished pieces end in the recording: the end of the last finished piece in the plan, else the last line's end.
    /// Zero when nothing finished.
    var finishedThroughMs: Int {
        guard finishedChunks > 0 else { return 0 }
        if finishedChunks <= plan.count,
           let end = plan[finishedChunks - 1].split(separator: "-").last.flatMap({ Double($0) }) {
            return Int((end * 1_000).rounded())
        }
        return segments.map(\.endMs).max() ?? 0
    }
}

nonisolated struct PickyGroqProgressStore: Sendable {
    let directory: URL

    private func url(_ runID: String) -> URL {
        let safe = runID.map { $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" ? String($0) : "_" }.joined()
        return directory.appendingPathComponent("groq-\(safe).json")
    }

    func load(runID: String, model: String, plan: [String]) -> PickyGroqTranscriptionProgress? {
        guard let data = try? Data(contentsOf: url(runID)),
              let progress = try? JSONDecoder().decode(PickyGroqTranscriptionProgress.self, from: data),
              progress.model == model, progress.plan == plan else { return nil }
        return progress
    }

    /// What the run finished so far, whatever its plan (the audio is the same; the caller only reads what is done).
    func savedProgress(runID: String) -> PickyGroqTranscriptionProgress? {
        guard let data = try? Data(contentsOf: url(runID)) else { return nil }
        return try? JSONDecoder().decode(PickyGroqTranscriptionProgress.self, from: data)
    }

    /// How far into the recording the finished pieces reach, for the card's "first N minutes done". Nil without saved progress.
    func finishedMilliseconds(runID: String) -> Int? {
        guard let data = try? Data(contentsOf: url(runID)),
              let progress = try? JSONDecoder().decode(PickyGroqTranscriptionProgress.self, from: data),
              progress.finishedChunks > 0 else { return nil }
        return progress.segments.map(\.endMs).max()
    }

    func save(_ progress: PickyGroqTranscriptionProgress, runID: String) {
        try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        if let data = try? JSONEncoder().encode(progress) { try? data.write(to: url(runID), options: .atomic) }
    }

    func clear(runID: String) {
        try? FileManager.default.removeItem(at: url(runID))
    }

    @MainActor static func defaultDirectory() -> URL {
        PickyAppSupport.defaultRoot().appendingPathComponent("Meetings", isDirectory: true)
            .appendingPathComponent("transcription-progress", isDirectory: true)
    }
}

nonisolated final class PickyMeetingGroqTranscriber: Sendable {
    private let configuration: PickyMeetingGroqConfiguration
    private let budget: PickyGroqAudioBudget
    private let client: PickyGroqTranscriptionClient
    private let progress: PickyGroqProgressStore
    private let workDirectory: URL
    private let now: @Sendable () -> Date

    /// The app's own wiring: the shared budget, the real Groq endpoint, progress under the app support folder.
    @MainActor
    convenience init(configuration: PickyMeetingGroqConfiguration) {
        self.init(
            configuration: configuration,
            budget: .shared,
            client: PickyGroqTranscriptionClient(),
            progress: PickyGroqProgressStore(directory: PickyGroqProgressStore.defaultDirectory()),
            workDirectory: FileManager.default.temporaryDirectory.appendingPathComponent("PickyMeetingTranscription", isDirectory: true),
            now: { Date() }
        )
    }

    init(
        configuration: PickyMeetingGroqConfiguration,
        budget: PickyGroqAudioBudget,
        client: PickyGroqTranscriptionClient,
        progress: PickyGroqProgressStore,
        workDirectory: URL,
        now: @escaping @Sendable () -> Date
    ) {
        self.configuration = configuration
        self.budget = budget
        self.client = client
        self.progress = progress
        self.workDirectory = workDirectory
        self.now = now
    }

    func transcribe(model: String, job: PickyMeetingTranscriptionJob) async throws -> PickyMeetingTranscriptionOutput {
        guard let apiKey = await configuration.apiKey(), !apiKey.isEmpty else { throw PickyMeetingTranscriptionError.groqKeyMissing }
        let language = PickyMeetingLanguage.groqLanguage(setting: await configuration.languageSetting())
        let prompt = PickyMeetingGroqPrompt.make(vocabulary: job.vocabulary)

        let mix = try await PickyMeetingAudioMixer.mix(job.files, in: workDirectory)
        defer { mix.delete() }

        let chunks = PickyGroqChunkPlanner.plan(frameDBs: mix.mixEnvelope.frameDBs)
        let plan = PickyGroqTranscriptionProgress.signature(of: chunks)
        var state = progress.load(runID: job.runID, model: model, plan: plan)
            ?? PickyGroqTranscriptionProgress(model: model, plan: plan, finishedChunks: 0, sentSeconds: 0, segments: [])

        for (index, chunk) in chunks.enumerated() where index >= state.finishedChunks {
            try Task.checkCancellation()
            let billed = PickyGroqAudioBudget.billedSeconds(forAudioSeconds: chunk.seconds)
            try requireBudget(forSeconds: billed)

            let file = workDirectory.appendingPathComponent("chunk-\(UUID().uuidString).m4a")
            defer { try? FileManager.default.removeItem(at: file) }
            try await PickyMeetingAudioMixer.encodeAAC(mix, from: chunk.start, to: chunk.end, into: file)
            let audio = try Data(contentsOf: file)
            guard audio.count <= PickyGroqChunkPlanner.maximumUploadBytes else {
                throw PickyMeetingTranscriptionError.failed("A piece of audio is \(audio.count / 1_000_000) MB, over Groq's 25 MB upload limit.")
            }

            let segments: [PickyMeetingTranscribedSegment]
            do {
                segments = try await client.transcribe(
                    PickyGroqTranscriptionClient.Request(
                        apiKey: apiKey, baseURL: configuration.baseURL, model: model, language: language, prompt: prompt,
                        audio: audio, fileName: "meeting.m4a", contentType: "audio/mp4"
                    ),
                    offset: chunk.start,
                    duration: chunk.seconds
                )
            } catch PickyMeetingTranscriptionError.groqBudget(let resumeAt) {
                progress.save(state, runID: job.runID)
                throw PickyMeetingTranscriptionError.groqBudget(resumeAt: resumeAt)
            }
            budget.record(seconds: billed, kind: .meeting, at: now())
            state.sentSeconds += chunk.seconds
            state.segments += segments.map { .init(startMs: $0.startMs, endMs: $0.endMs, text: $0.text, suspect: $0.suspect) }
            state.finishedChunks = index + 1
            progress.save(state, runID: job.runID)
        }
        progress.clear(runID: job.runID)

        let segments = state.segments.map { stored in
            PickyMeetingTranscribedSegment(
                startMs: stored.startMs,
                endMs: stored.endMs,
                speaker: PickyMeetingSpeakerAttribution.speaker(
                    from: Double(stored.startMs) / 1_000,
                    to: Double(stored.endMs) / 1_000,
                    envelopes: mix.speakerEnvelopes
                ),
                text: stored.text,
                suspect: stored.suspect
            )
        }
        return PickyMeetingTranscriptionOutput(durationMs: mix.durationMs, sentSeconds: state.sentSeconds, segments: segments)
    }

    /// Throws `.groqBudget` when the meeting's share cannot take `seconds` now.
    private func requireBudget(forSeconds seconds: TimeInterval) throws {
        let current = now()
        if case .available(let allowed) = budget.meetingAllowance(now: current), allowed >= seconds { return }
        let resumeAt = budget.meetingResumeTime(forSeconds: seconds, now: current) ?? current.addingTimeInterval(3_600)
        throw PickyMeetingTranscriptionError.groqBudget(resumeAt: resumeAt)
    }
}
