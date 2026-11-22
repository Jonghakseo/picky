//
//  PickyMeetingCoordinator.swift
//  Picky
//
//  The app's side of the Host's meeting worker. The Host decides what happens to a meeting; this class does the
//  Mac-only work it asks for (docs/meeting-mode-implementation.md, unit S4): it records with `PickyMeetingCapture`,
//  turns the saved audio into text with the transcriber, rebuilds a recording an earlier run never finished, and
//  reports each outcome back through `PickyMeetingStore` with the generation the request named.
//
//  Requests that touch the recorder run one after another in the order they arrived: a "switch recording" is a stop
//  followed by a start, and the start must not begin until the stop has saved its files. Transcription has its own
//  line, so a long transcript never holds up the controls. The Host cancels a run it no longer wants (a deleted meeting, a replaced run);
//  a cancelled run reports nothing. The Host drops reports of an older generation (a deleted or
//  re-transcribed meeting); this class does not second-guess that.
//
//  A capture request that carries `conversation` is a virtual meeting's (docs/virtual-meeting-implementation.md 6.6): it goes to the
//  conversation engine instead of the recorder, on the same line, and is reported the same way. The Host's reply sentences join
//  that line too, so a sentence never reaches an engine that has not started yet. What the engine hears and plays goes back to the
//  Host in the order the engine produced it, and before the `finished` report (the model's `TranscriptInOrder` and `HeardIsWritten`).
//  The Host lets one meeting use the microphone at a time; the coordinator still refuses a recording while a conversation runs and the
//  other way round.
//
//  A conversation never outlives what the Host knows of it. When a step fails, the engine stops and keeps its tracks (`finished`,
//  interrupted) or the meeting fails. When the connection to the Host ends, the engine stops at once, so the microphone is not open while
//  nobody answers, and keeps the result for the Host's recovery request once it is back: a lost connection is the app dying
//  (docs/virtual-meeting-implementation.md 3).
//

import Combine
import Foundation

@MainActor
final class PickyMeetingCoordinator: ObservableObject, PickyMeetingWorkerHandling {
    /// See `PickyCoreSettingsMirror.deinit`: every `@MainActor` class an XCTest suite releases inline opts out of the
    /// synthesized isolated deinit (swiftlang/swift#87316, #88036).
    nonisolated deinit {}

    let capture: any PickyMeetingCapturing
    /// The virtual meeting's conversation engine.
    let conversation: any PickyMeetingConversing

    /// Where the running conversation's recording began, by meeting id: more than zero when a finished conversation was continued,
    /// and the card shows the transcript's lines before it.
    @Published private(set) var conversationOffsets: [String: Int] = [:]
    /// How the running conversation talks; nil while none runs.
    private(set) var conversationMode: PickyConversationMode?
    /// The engine's utterances, heard sentences, and cancels on their way to the Host, one after another.
    private var conversationReports: Task<Void, Never>?
    /// Conversations stopped because the connection to the Host ended, by meeting id, with the generation they ran as. Their tracks are
    /// archived; the result is reported when the Host asks to recover that meeting.
    private var disconnectedConversations: [String: (generation: Int, result: PickyMeetingCaptureResult)] = [:]

    /// How far Groq got before its share ran out, by meeting id, for the card's "first N minutes done".
    @Published private(set) var groqFinishedMilliseconds: [String: Int] = [:]

    private let store: PickyMeetingStore
    private let transcriber: any PickyMeetingTranscribing
    private let groqProgress: PickyGroqProgressStore
    private let log: (String) -> Void
    private let now: () -> Date
    /// How often the live lines are looked at while recording; a report goes out when two minutes have passed (`PickyMeetingLiveTextBatcher`).
    private let liveTextCheckInterval: Duration
    private var liveTextTask: Task<Void, Never>?
    private var captureQueue: Task<Void, Never>?
    private var transcriptionQueue: Task<Void, Never>?
    /// The transcription runs that are queued or running, so the Host can cancel one (a deleted meeting, a replaced run).
    private var transcriptionRuns: [TranscriptionRunKey: (token: UUID, task: Task<Void, Never>)] = [:]
    /// The generation each recording the app started was asked for, so an unexpected stop reports the right one.
    private var generations: [String: Int] = [:]
    /// Recordings already reported as finished; a late stop for one of them must not report again.
    private var finished: Set<String> = []

    init(
        store: PickyMeetingStore,
        capture: any PickyMeetingCapturing,
        transcriber: any PickyMeetingTranscribing,
        groqProgress: PickyGroqProgressStore,
        conversation: (any PickyMeetingConversing)? = nil,
        log: @escaping (String) -> Void = { _ in },
        now: @escaping () -> Date = { Date() },
        liveTextCheckInterval: Duration = .seconds(20)
    ) {
        self.store = store
        self.capture = capture
        self.conversation = conversation ?? PickyMeetingConversation()
        self.transcriber = transcriber
        self.groqProgress = groqProgress
        self.log = log
        self.now = now
        self.liveTextCheckInterval = liveTextCheckInterval
        capture.onUnexpectedStop = { [weak self] error in self?.captureStoppedUnexpectedly(error) }
        wireConversation()
        store.worker = self
    }

    /// The app's own wiring: the real recorder and transcribers.
    static func live(store: PickyMeetingStore, log: @escaping (String) -> Void) -> PickyMeetingCoordinator {
        PickyMeetingCoordinator(
            store: store,
            capture: PickyMeetingCapture(),
            transcriber: PickyMeetingDiarizingTranscriber(transcriber: PickyMeetingAudioTranscriber.live(), diarizer: PickyMeetingSpeakerKitDiarizer.live()),
            groqProgress: PickyGroqProgressStore(directory: PickyGroqProgressStore.defaultDirectory()),
            log: log
        )
    }

    // MARK: - PickyMeetingWorkerHandling

    func meetingCaptureRequested(_ request: PickyMeetingCaptureRequest) {
        if request.conversation != nil {
            enqueueCapture { [self] in await handleConversation(request) }
        } else {
            enqueueCapture { [self] in await handle(request) }
        }
    }

    /// Waits behind the capture requests, so the sentences of a reply that started with a `start` or a `resume` reach the engine after it.
    func meetingReplyChunk(_ chunk: PickyMeetingReplyChunk) {
        enqueueCapture { [self] in
            guard conversation.activeMeetingID == chunk.meetingId else { return }
            conversation.receive(PickyConversationReplyChunk(
                generation: chunk.generation, turn: chunk.turn, index: chunk.index, kind: PickyConversationReplyChunk.Kind(chunk.kind), text: chunk.text))
        }
    }

    func meetingTranscriptionRequested(_ request: PickyMeetingTranscriptionRequest) {
        // A newer request for the meeting replaces whatever it still has in flight.
        cancelTranscriptions(meetingID: request.meetingId, runID: nil)
        let key = TranscriptionRunKey(meetingID: request.meetingId, runID: request.runId)
        let token = UUID()
        let previous = transcriptionQueue
        let task = Task { @MainActor [self] in
            await previous?.value
            if Task.isCancelled {
                log("meeting transcription cancelled before it started meeting=\(request.meetingId) run=\(request.runId)")
            } else {
                await handle(request)
            }
            if transcriptionRuns[key]?.token == token { transcriptionRuns[key] = nil }
        }
        transcriptionRuns[key] = (token, task)
        transcriptionQueue = task
    }

    func meetingTranscriptionCancelled(_ request: PickyMeetingTranscriptionCancelRequest) {
        cancelTranscriptions(meetingID: request.meetingId, runID: request.runId)
    }

    /// `runID` nil cancels every run of the meeting. A cancelled run sends nothing back.
    private func cancelTranscriptions(meetingID: String, runID: String?) {
        for (key, run) in transcriptionRuns where key.meetingID == meetingID && (runID == nil || key.runID == runID) {
            run.task.cancel()
            transcriptionRuns[key] = nil
        }
    }

    func meetingRecoveryRequested(_ request: PickyMeetingRecoveryRequest) {
        for item in request.meetings {
            enqueueCapture { [self] in await recover(item) }
        }
    }

    /// The Host stopped the reply it was writing and hears nothing from here until it reconnects: a conversation would wait forever with
    /// the microphone open. It stops now; what it sends meanwhile (the cut sentence, an utterance) is lost with the connection.
    func meetingWorkerDisconnected() {
        guard let id = conversation.activeMeetingID, let generation = generations[id] else { return }
        log("meeting conversation stopped, the connection to the Host ended meeting=\(id)")
        enqueueCapture { [self] in
            guard conversation.activeMeetingID == id else { return }
            generations[id] = nil
            do {
                defer { endConversation(id) }
                var result = try await conversation.stop()
                result.interrupted = true
                disconnectedConversations[id] = (generation, result)
            } catch {
                // The tracks stay in `recording/`; the Host's recovery request rebuilds them.
                log("meeting conversation could not be archived after the connection ended meeting=\(id): \(error)")
            }
        }
    }

    // MARK: - Capture

    private func enqueueCapture(_ work: @escaping @MainActor () async -> Void) {
        let previous = captureQueue
        captureQueue = Task { @MainActor in
            await previous?.value
            await work()
        }
    }

    private func handle(_ request: PickyMeetingCaptureRequest) async {
        let id = request.meetingId
        do {
            switch request.action {
            case .start:
                if let talking = conversation.activeMeetingID { throw PickyMeetingCaptureError.alreadyRecording(meetingID: talking) }
                finished.remove(Self.key(id, request.generation))
                try await capture.start(meetingID: id, folder: URL(fileURLWithPath: request.folder, isDirectory: true))
                generations[id] = request.generation
                startLiveTextReporting(meetingID: id, generation: request.generation)
                try await report(id, request.generation, .started)
            case .pause:
                try await capture.pause()
                try await report(id, request.generation, .paused)
            case .resume:
                try await capture.resume()
                try await report(id, request.generation, .resumed)
            case .stop:
                try await stop(request)
            }
        } catch {
            log("meeting capture \(request.action.rawValue) failed meeting=\(id): \(error)")
            await reportFailure(id, request.generation, error)
        }
    }

    private func stop(_ request: PickyMeetingCaptureRequest) async throws {
        let id = request.meetingId
        guard !finished.contains(Self.key(id, request.generation)) else {
            log("meeting stop ignored, already finished meeting=\(id)")
            return
        }
        let result: PickyMeetingCaptureResult
        if capture.activeMeetingID == id {
            result = try await capture.stop()
        } else if let rebuilt = try await Self.recoverable(folder: URL(fileURLWithPath: request.folder, isDirectory: true)) {
            // The recording ended some other way (the app was restarted); keep what the folder holds.
            result = rebuilt
        } else {
            throw PickyMeetingCaptureError.notRecording
        }
        try await reportFinished(id, request.generation, result)
    }

    /// The stream ended on its own (the display changed, or the user stopped sharing from the menu bar). Keep what was
    /// written and tell the Host the recording ended early.
    private func captureStoppedUnexpectedly(_ error: PickyMeetingCaptureError) {
        guard let id = capture.activeMeetingID, let generation = generations[id] else { return }
        log("meeting capture stopped unexpectedly meeting=\(id): \(error)")
        enqueueCapture { [self] in
            guard capture.activeMeetingID == id else { return }
            do {
                var result = try await capture.stop()
                result.interrupted = true
                try await reportFinished(id, generation, result)
            } catch {
                log("meeting capture could not be saved after stopping early meeting=\(id): \(error)")
                await reportFailure(id, generation, error)
            }
        }
    }

    private func reportFinished(_ id: String, _ generation: Int, _ result: PickyMeetingCaptureResult) async throws {
        finished.insert(Self.key(id, generation))
        generations[id] = nil
        stopLiveTextReporting(meetingID: id)
        try await store.reportCapture(
            id, generation: generation, state: .finished,
            files: Self.audioFiles(result), interrupted: result.interrupted,
            startedAt: result.startedAt, endedAt: result.endedAt
        )
    }

    private func report(_ id: String, _ generation: Int, _ state: PickyMeetingCaptureState) async throws {
        try await store.reportCapture(id, generation: generation, state: state)
    }

    private func reportFailure(_ id: String, _ generation: Int, _ error: Error) async {
        generations[id] = nil
        stopLiveTextReporting(meetingID: id)
        do {
            try await store.reportCapture(id, generation: generation, state: .failed, error: Self.plainText(error))
        } catch {
            log("meeting failure report not sent meeting=\(id): \(error)")
        }
    }

    // MARK: - Virtual meetings

    private func handleConversation(_ request: PickyMeetingCaptureRequest) async {
        guard let talk = request.conversation else { return }
        let id = request.meetingId
        do {
            switch request.action {
            case .start:
                if let recording = capture.activeMeetingID { throw PickyMeetingCaptureError.alreadyRecording(meetingID: recording) }
                finished.remove(Self.key(id, request.generation))
                disconnectedConversations[id] = nil
                let mode = PickyConversationMode(talk.mode)
                try await conversation.start(PickyConversationStart(
                    meetingID: id, generation: request.generation, folder: URL(fileURLWithPath: request.folder, isDirectory: true), mode: mode,
                    personaName: talk.personaName, turn: talk.turn, replyPending: talk.replyPending, offsetMs: talk.offsetMs))
                generations[id] = request.generation
                conversationMode = mode
                conversationOffsets[id] = talk.offsetMs
                try await report(id, request.generation, .started)
            case .pause:
                guard conversation.activeMeetingID == id else { throw PickyMeetingCaptureError.notRecording }
                await conversation.pause()
                await conversationReports?.value
                try await report(id, request.generation, .paused)
            case .resume:
                guard conversation.activeMeetingID == id else { throw PickyMeetingCaptureError.notRecording }
                try await conversation.resume(turn: talk.turn, replyPending: talk.replyPending)
                try await report(id, request.generation, .resumed)
            case .stop:
                try await stopConversation(request)
            }
        } catch {
            log("meeting conversation \(request.action.rawValue) failed meeting=\(id): \(error)")
            await endConversationEarly(id, request.generation, failure: error)
        }
    }

    /// The conversation cannot go on: the engine stops and its tracks are archived as `finished` (interrupted), after the engine's
    /// reports; if even that fails, the meeting fails. Either way the engine, its microphone, and the shortcut's route are released, so
    /// the next meeting can start. With no conversation of this meeting running, only the failure is reported.
    private func endConversationEarly(_ id: String, _ generation: Int, failure: Error) async {
        guard conversation.activeMeetingID == id else {
            await conversationReports?.value
            await reportFailure(id, generation, failure)
            return
        }
        do {
            defer { endConversation(id) }
            var result = try await conversation.stop()
            result.interrupted = true
            await conversationReports?.value
            try await reportFinished(id, generation, result)
        } catch {
            log("meeting conversation could not be saved after it ended early meeting=\(id): \(error)")
            await conversationReports?.value
            await reportFailure(id, generation, failure)
        }
    }

    private func stopConversation(_ request: PickyMeetingCaptureRequest) async throws {
        let id = request.meetingId
        guard !finished.contains(Self.key(id, request.generation)) else {
            log("meeting conversation stop ignored, already finished meeting=\(id)")
            return
        }
        // Stopped when the connection ended: the folder holds the archived tracks.
        disconnectedConversations[id] = nil
        let result: PickyMeetingCaptureResult
        if conversation.activeMeetingID == id {
            defer { endConversation(id) }
            result = try await conversation.stop()
        } else if let rebuilt = try await Self.recoverable(folder: URL(fileURLWithPath: request.folder, isDirectory: true)) {
            result = rebuilt
        } else {
            throw PickyMeetingCaptureError.notRecording
        }
        // The sentence cut by the stop is reported before the Host hears that the recording ended.
        await conversationReports?.value
        try await reportFinished(id, request.generation, result)
    }

    /// The audio stopped and could not start again: keep what was recorded and end the meeting early, as a recording that lost its stream.
    private func conversationStoppedUnexpectedly(_ error: Error) {
        guard let id = conversation.activeMeetingID, let generation = generations[id] else { return }
        log("meeting conversation stopped unexpectedly meeting=\(id): \(error)")
        enqueueCapture { [self] in
            guard conversation.activeMeetingID == id else { return }
            await endConversationEarly(id, generation, failure: error)
        }
    }

    private func endConversation(_ id: String) {
        conversationMode = nil
        conversationOffsets[id] = nil
    }

    private func wireConversation() {
        conversation.onUtterance = { [weak self] utterance in
            guard let self, let id = conversation.activeMeetingID else { return }
            sendConversationReport("utterance") {
                try await $0.submitUtterance(
                    id, generation: utterance.generation, turn: utterance.turn, text: utterance.text,
                    startMs: utterance.startMs, endMs: utterance.endMs, typed: utterance.typed)
            }
        }
        conversation.onSpoken = { [weak self] spoken in
            guard let self, let id = conversation.activeMeetingID else { return }
            sendConversationReport("spoken sentence") {
                try await $0.reportSpoken(
                    id, generation: spoken.generation, turn: spoken.turn, text: spoken.text,
                    startMs: spoken.startMs, endMs: spoken.endMs, interrupted: spoken.interrupted)
            }
        }
        conversation.onCancelReply = { [weak self] cancel in
            guard let self, let id = conversation.activeMeetingID else { return }
            sendConversationReport("cancel") { try await $0.cancelReply(id, generation: cancel.generation, turn: cancel.turn) }
        }
        // The engine never pauses by itself: it asks the Host, whose pause comes back as a capture request (`AgreeAtRest`). It is
        // not queued behind the engine's messages: it waits for the Host's answer, and the Host may answer only once the capture
        // request it sends has been reported. Five quiet minutes leave nothing of the engine's on its way.
        conversation.onSilence = { [weak self] in
            guard let self, let id = conversation.activeMeetingID else { return }
            Task { @MainActor [store, log] in
                do { try await store.pauseRecording(id, reason: .silence) } catch { log("meeting conversation silence pause refused meeting=\(id): \(error)") }
            }
        }
        conversation.onUnexpectedStop = { [weak self] error in self?.conversationStoppedUnexpectedly(error) }
    }

    /// Sends one of the engine's messages after the ones before it.
    private func sendConversationReport(_ what: String, _ work: @escaping @MainActor (PickyMeetingStore) async throws -> Void) {
        let previous = conversationReports
        conversationReports = Task { @MainActor [store, log] in
            await previous?.value
            do { try await work(store) } catch { log("meeting conversation \(what) not sent: \(error)") }
        }
    }

    /// A sentence typed on the conversation card. Ignored unless that meeting's conversation runs here.
    func submitTyped(meetingID: String, text: String) {
        guard conversation.activeMeetingID == meetingID else { return }
        conversation.submitTyped(text)
    }

    /// What the voice shortcut may do with the conversation now: a push-to-talk one takes the key, a hands-free one stops listening
    /// while the main Picky has it. Nothing while none runs here or it is paused.
    var shortcutConversation: PickyVoiceShortcutRoutePolicy.Conversation {
        guard conversation.activeMeetingID != nil, let conversationMode else { return .none }
        switch conversation.live.floor {
        case .off, .paused: return .none
        case .listening, .waitingForKey, .thinking, .speaking: return conversationMode == .pushToTalk ? .pushToTalk : .handsFree
        }
    }

    func conversationPushToTalk(_ isDown: Bool) { conversation.pushToTalk(isDown) }

    func conversationHoldListening(_ held: Bool) { conversation.holdListening(held) }

    // MARK: - Live text for the Host's candidate finder

    private var liveTextMeetingID: String?

    /// While the meeting records, sends the Host the final live lines about every two minutes, when "회의 중 할 일 후보 찾기" is on.
    /// The Host looks for promises in them; capture never waits for this, and a report that does not go out is only logged.
    private func startLiveTextReporting(meetingID: String, generation: Int) {
        liveTextTask?.cancel()
        liveTextMeetingID = meetingID
        var batcher = PickyMeetingLiveTextBatcher(startedAt: now())
        let interval = liveTextCheckInterval
        liveTextTask = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: interval)
                guard !Task.isCancelled, let self, self.capture.activeMeetingID == meetingID else { return }
                // Off: the lines stay unreported, so turning it on later starts from what is still on the card.
                guard self.store.settings?.liveCandidates == true else { continue }
                guard let lines = batcher.nextBatch(lines: self.capture.live.lines, now: self.now()) else { continue }
                do {
                    try await self.store.reportLiveText(meetingID, generation: generation, lines: lines)
                } catch {
                    self.log("meeting live text not sent meeting=\(meetingID): \(error)")
                }
            }
        }
    }

    private func stopLiveTextReporting(meetingID: String) {
        guard liveTextMeetingID == meetingID else { return }
        liveTextTask?.cancel()
        liveTextTask = nil
        liveTextMeetingID = nil
    }

    // MARK: - Recovery

    private func recover(_ item: PickyMeetingRecoveryItem) async {
        let id = item.meetingId
        if let stopped = disconnectedConversations.removeValue(forKey: id), stopped.generation == item.generation {
            do {
                try await reportFinished(id, item.generation, stopped.result)
            } catch {
                log("meeting conversation recovery not reported meeting=\(id): \(error)")
                await reportFailure(id, item.generation, error)
            }
            return
        }
        if conversation.activeMeetingID == id {
            // The Host lost this conversation (its connection ended, unseen here) and asks for it back: it ends as if the app had died.
            guard generations[id] == item.generation else { return }
            await endConversationEarly(id, item.generation, failure: PickyMeetingCaptureError.captureFailed("the connection to the Host ended"))
            return
        }
        guard capture.activeMeetingID != id else { return }
        do {
            guard let result = try await Self.recoverable(folder: URL(fileURLWithPath: item.folder, isDirectory: true)) else {
                try await store.reportCapture(item.meetingId, generation: item.generation, state: .failed, error: PickyMeetingFailureCopy.AppReason.nothingRecovered)
                return
            }
            var interrupted = result
            interrupted.interrupted = true
            try await reportFinished(item.meetingId, item.generation, interrupted)
        } catch {
            log("meeting recovery failed meeting=\(item.meetingId): \(error)")
            await reportFailure(item.meetingId, item.generation, error)
        }
    }

    /// Leftover ADTS tracks become the m4a files; when an earlier run already archived them and only the report was lost,
    /// the archived files are used as they are.
    private static func recoverable(folder: URL) async throws -> PickyMeetingCaptureResult? {
        if let rebuilt = try await PickyMeetingCaptureRecovery.recover(folder: folder) { return rebuilt }
        let layout = PickyMeetingFolderLayout(folder: folder)
        let fileManager = FileManager.default
        var files: [PickyMeetingTrackFile] = []
        var startedAt = Date.distantFuture
        var endedAt = Date.distantPast
        for role in PickyMeetingFolderLayout.capturedRoles {
            let url = layout.archived(role)
            guard fileManager.fileExists(atPath: url.path) else { continue }
            let attributes = try? fileManager.attributesOfItem(atPath: url.path)
            let seconds = (try? PickyMeetingCaptureArchive.duration(of: url)) ?? 0
            let modified = attributes?[.modificationDate] as? Date ?? Date()
            files.append(PickyMeetingTrackFile(role: role, url: url, bytes: (attributes?[.size] as? Int) ?? 0, durationMs: Int(seconds * 1_000)))
            endedAt = max(endedAt, modified)
            startedAt = min(startedAt, modified.addingTimeInterval(-seconds))
        }
        guard !files.isEmpty else { return nil }
        return PickyMeetingCaptureResult(
            files: files, startedAt: startedAt, endedAt: endedAt,
            durationMs: files.map(\.durationMs).max() ?? 0, interrupted: true
        )
    }

    // MARK: - Transcription

    private func handle(_ request: PickyMeetingTranscriptionRequest) async {
        let id = request.meetingId
        let files = request.audio.compactMap { file -> PickyMeetingTrackFile? in
            guard let role = PickyMeetingTrackRole(rawValue: file.role.rawValue) else { return nil }
            return PickyMeetingTrackFile(role: role, url: URL(fileURLWithPath: file.path), bytes: file.bytes, durationMs: file.durationMs ?? 0)
        }
        let job = transcriptionJob(for: request, files: files)
        let transcriber = transcriber
        do {
            let output = try await Self.transcribe(job, with: transcriber)
            // The Host cancelled this run while the last chunk finished: it has already moved on.
            guard !Task.isCancelled else { return log("meeting transcription cancelled meeting=\(id) run=\(request.runId)") }
            groqFinishedMilliseconds[id] = nil
            try await store.submitTranscript(
                id, generation: request.generation, runID: request.runId,
                durationMs: output.durationMs, sentSeconds: output.sentSeconds,
                segments: output.segments.map(Self.wireSegment)
            )
            // One run is done; a Groq run that was cut short no longer needs the pieces it kept.
            if request.remainder != nil { groqProgress.clear(runID: request.runId) }
        } catch where Task.isCancelled {
            log("meeting transcription cancelled meeting=\(id) run=\(request.runId)")
        } catch PickyMeetingTranscriptionError.groqBudget(let resumeAt) {
            groqFinishedMilliseconds[id] = groqProgress.finishedMilliseconds(runID: request.runId)
            await failTranscript(request, error: Self.plainText(PickyMeetingTranscriptionError.groqBudget(resumeAt: resumeAt)), retryAt: resumeAt)
        } catch {
            log("meeting transcription failed meeting=\(id): \(error)")
            groqFinishedMilliseconds[id] = nil
            await failTranscript(request, error: Self.plainText(error), retryAt: nil)
        }
    }

    /// The job the request asks for. `remainder: apple` takes the Groq progress already saved for the run (its finished pieces and
    /// where they end) and has Apple transcribe only what is left; without saved progress Apple does the whole recording.
    private func transcriptionJob(for request: PickyMeetingTranscriptionRequest, files: [PickyMeetingTrackFile]) -> PickyMeetingTranscriptionJob {
        guard request.remainder == .apple else {
            return PickyMeetingTranscriptionJob(runID: request.runId, transcriber: request.transcriber, files: files, vocabulary: request.vocabulary, speakerCount: request.speakerCount)
        }
        let saved = groqProgress.savedProgress(runID: request.runId)
        let kept = (saved?.segments ?? []).map {
            PickyMeetingTranscribedSegment(startMs: $0.startMs, endMs: $0.endMs, text: $0.text, suspect: $0.suspect)
        }
        return PickyMeetingTranscriptionJob(
            runID: request.runId, transcriber: PickyMeetingTranscriber.apple, files: files, vocabulary: request.vocabulary,
            remainder: .init(startMs: saved?.finishedThroughMs ?? 0, keptSegments: kept, sentSeconds: saved?.sentSeconds ?? 0),
            speakerCount: request.speakerCount
        )
    }

    /// Runs off the main actor, and passes this task's cancellation on to the work, so the Groq upload, the mixdown, and the
    /// encoder (which check for it) stop when the Host cancels the run.
    private nonisolated static func transcribe(_ job: PickyMeetingTranscriptionJob, with transcriber: any PickyMeetingTranscribing) async throws -> PickyMeetingTranscriptionOutput {
        let work = Task.detached(priority: .utility) { try await transcriber.transcribe(job) }
        return try await withTaskCancellationHandler { try await work.value } onCancel: { work.cancel() }
    }

    private func failTranscript(_ request: PickyMeetingTranscriptionRequest, error: String, retryAt: Date?) async {
        do {
            try await store.failTranscript(request.meetingId, generation: request.generation, runID: request.runId, error: error, retryAt: retryAt)
        } catch {
            log("meeting transcription failure not reported meeting=\(request.meetingId): \(error)")
        }
    }

    // MARK: - Wire mapping

    nonisolated static func wireSegment(_ segment: PickyMeetingTranscribedSegment) -> PickyMeetingSegment {
        PickyMeetingSegment(
            startMs: segment.startMs, endMs: segment.endMs,
            speaker: segment.speaker.flatMap { PickyMeetingSpeaker(rawValue: $0.rawValue) },
            voice: segment.voice,
            text: segment.text, suspect: segment.suspect ? true : nil
        )
    }

    nonisolated static func audioFiles(_ result: PickyMeetingCaptureResult) -> [PickyMeetingAudioFile] {
        result.files.compactMap { file in
            PickyMeetingAudioRole(rawValue: file.role.rawValue).map {
                PickyMeetingAudioFile(role: $0, path: file.url.path, bytes: file.bytes, durationMs: file.durationMs)
            }
        }
    }

    /// The reason the Host keeps when a step fails. The app's screens show their own sentence for these
    /// (`PickyMeetingFailureCopy`); the CLI prints them as is.
    nonisolated static func plainText(_ error: Error) -> String {
        switch error {
        case PickyMeetingCaptureError.screenRecordingDenied:
            PickyMeetingFailureCopy.AppReason.screenRecordingDenied
        case PickyMeetingCaptureError.microphoneDenied:
            PickyMeetingFailureCopy.AppReason.microphoneDenied
        case PickyMeetingTranscriptionError.speechPermissionDenied:
            PickyMeetingFailureCopy.AppReason.speechPermissionDenied
        case PickyMeetingTranscriptionError.groqKeyMissing:
            PickyMeetingFailureCopy.AppReason.groqKeyMissing
        case PickyConversationError.speechRecognitionDenied:
            PickyMeetingFailureCopy.AppReason.speechPermissionDenied
        case PickyConversationError.handsFreeNeedsNewerMacOS:
            PickyMeetingFailureCopy.AppReason.handsFreeNeedsNewerMacOS
        case PickyConversationError.languageUnsupported:
            PickyMeetingFailureCopy.AppReason.speechLanguageUnsupported
        default:
            error.localizedDescription
        }
    }

    private struct TranscriptionRunKey: Hashable {
        let meetingID: String
        let runID: String
    }

    private nonisolated static func key(_ meetingID: String, _ generation: Int) -> String { "\(meetingID)#\(generation)" }
}

extension PickyConversationMode {
    nonisolated init(_ mode: PickyMeetingTalkMode) {
        switch mode {
        case .pushToTalk: self = .pushToTalk
        case .handsFree: self = .handsFree
        }
    }
}

extension PickyConversationReplyChunk.Kind {
    nonisolated init(_ kind: PickyMeetingReplyChunkKind) {
        switch kind {
        case .text: self = .text
        case .done: self = .done
        case .error: self = .error
        }
    }
}
