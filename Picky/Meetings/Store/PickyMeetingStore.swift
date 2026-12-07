//
//  PickyMeetingStore.swift
//  Picky
//
//  The app's side of meeting mode. The Host keeps the meetings and is the only place their rules run
//  (docs/meeting-mode-implementation.md): the app draws the snapshot the Host sends and sends the user's changes as commands.
//  A button here and a `picky meeting-*` call are the same Host command, so this store has one async function per user command,
//  and each one returns what the Host answered or throws why it did not.
//
//  The desktop app is also the Host's one worker: capture and transcription run here. The store hands the Host's requests
//  (`meetingCaptureRequested`, `meetingTranscriptionRequested`, `meetingTranscriptionCancelled`, `meetingRecoveryRequested`) to a `PickyMeetingWorkerHandling`
//  and sends the worker's reports back. The coordinator that connects the capture and transcription engines sets that handler
//  (docs/meeting-mode-implementation.md, unit S4); a request that arrives before it is set waits for it.
//
//  Like the inbox, the store reads the meeting events from the agent client itself, and the app owns one instance for the Hub
//  page, the settings, and the dock.
//
//  Virtual meetings (docs/virtual-meeting-implementation.md 6.4) add the personas of the snapshot and their commands, the start and
//  the continue of a conversation, and the worker's side of a conversation: its utterances, the sentences it heard, and the
//  cancels go to the Host from here, and the Host's reply sentences (`meetingReplyChunk`) reach the worker handler like its other
//  requests. On the first snapshot of each connection the store offers the Host the starting personas; the Host takes them once.
//

import Combine
import Foundation

/// What the Host asks of the worker. The coordinator that owns the engines implements it.
@MainActor
protocol PickyMeetingWorkerHandling: AnyObject {
    func meetingCaptureRequested(_ request: PickyMeetingCaptureRequest)
    func meetingTranscriptionRequested(_ request: PickyMeetingTranscriptionRequest)
    func meetingTranscriptionCancelled(_ request: PickyMeetingTranscriptionCancelRequest)
    func meetingRecoveryRequested(_ request: PickyMeetingRecoveryRequest)
    /// A sentence (or the end) of a virtual meeting's reply. The capture request that started the conversation carries `conversation`.
    func meetingReplyChunk(_ chunk: PickyMeetingReplyChunk)
    /// The connection to the Host ended. The Host has stopped the replies it was writing and drops what the worker sends until it
    /// connects again; then it asks to recover the meetings that were recording (`meetingRecoveryRequested`).
    func meetingWorkerDisconnected()
}

extension PickyMeetingWorkerHandling {
    /// A worker without a conversation engine has nothing to play.
    func meetingReplyChunk(_ chunk: PickyMeetingReplyChunk) {}
    /// A recording goes on through a lost connection; the Host's recovery request decides what becomes of it.
    func meetingWorkerDisconnected() {}
}

/// The Host's answer to `importMeeting`.
nonisolated struct PickyMeetingImportResult: Equatable, Sendable {
    let meeting: PickyMeetingDetail
    /// The same file was imported before; `meeting` is that one.
    let duplicate: Bool
}

@MainActor
final class PickyMeetingStore: ObservableObject {
    /// See `PickyCoreSettingsMirror.deinit`: every `@MainActor` class an XCTest suite releases inline opts out of the
    /// synthesized isolated deinit (swiftlang/swift#87316, #88036).
    nonisolated deinit {}

    struct Environment {
        /// Sends one command over the connection to the Host.
        var send: (PickyCommandEnvelope) async throws -> Void
        var log: (String) -> Void
        /// How long a command waits for the Host's answer. Importing copies the file first, so this is not short.
        var commandTimeout: Duration = .seconds(90)
        /// The personas offered to the Host on each connection's first snapshot (the Host takes them once). Empty sends nothing.
        var personaSeeds: () -> [PickyMeetingPersonaInput] = { [] }

        /// Sends nothing: for a Hub that has no connection (unit tests, renders).
        static let inert = Environment(send: { _ in }, log: { _ in })
    }

    /// The Host's list, in the order it sent: the recording one first, then newest first.
    @Published private(set) var meetings: [PickyMeetingSummary] = []
    /// The personas a virtual meeting can be started with, in the Host's order.
    @Published private(set) var personas: [PickyMeetingPersona] = []
    /// The Host's meeting settings; nil until its first snapshot.
    @Published private(set) var settings: PickyMeetingSettings?
    /// True once the Host's first snapshot of this connection arrived, so a page can tell "no meetings" from "not loaded yet".
    @Published private(set) var hasSnapshot = false
    /// Meetings the user opened, in full, by meeting id.
    @Published private(set) var details: [String: PickyMeetingDetail] = [:]
    @Published private(set) var selectedMeetingID: String?
    /// Set when the Host refused or could not make the settings change the user asked for; cleared by the next change.
    @Published private(set) var settingsChangeFailed = false

    /// The Host's requests for the worker. A handler set after a request arrived receives the waiting ones first.
    weak var worker: (any PickyMeetingWorkerHandling)? {
        didSet { if worker != nil { flushWorkerRequests() } }
    }

    private let environment: Environment
    private var lastRevision = -1
    /// The starting personas were offered on this connection.
    private var offeredPersonaSeeds = false
    private var waitingWorkerEvents: [PickyMeetingEvent] = []
    private var pending: [String: PendingCommand] = [:]
    /// Meetings whose detail is being asked for, so one selection does not ask twice.
    private var detailsLoading: Set<String> = []
    /// Meetings whose notes this connection already reported read, until the Host's list says they are, so an open card and the
    /// Hub page do not send the same command on every refresh.
    private var notesReadSent: Set<String> = []
    /// The last command handed to the connection: commands go out one after the other, in the order they were made.
    private var sendTail: Task<Void, Never> = Task { @MainActor in }
    private var observation: Task<Void, Never>?

    /// The worker requests a connection can leave waiting; more than the Host ever has in flight.
    private static let maxWaitingWorkerEvents = 64

    private struct PendingCommand {
        let continuation: CheckedContinuation<PickyMeetingCommandResult, Error>
        let timeout: Task<Void, Never>
    }

    init(environment: Environment) {
        self.environment = environment
    }

    /// A store that sends through `client` and follows its events. Subscribe before the connection starts: the Host sends
    /// the first snapshot as soon as the app registers.
    convenience init(client: any PickyAgentClient, log: @escaping (String) -> Void) {
        self.init(environment: .init(send: { [client] in try await client.send($0) }, log: log, personaSeeds: { PickyMeetingPersonaSeeds.current() }))
        let events = client.events
        observation = Task { @MainActor [weak self] in
            for await event in events {
                guard let self else { return }
                switch event {
                case .connected: self.connectionStarted()
                case .disconnected: self.connectionLost()
                case .protocolEvent(let envelope):
                    switch envelope.event {
                    case .meeting(let meeting): self.apply(meeting)
                    case .error(let error): _ = self.handleError(commandID: error.commandId, code: error.code, message: error.message)
                    default: break
                    }
                case .sessionProjectionBootstrapCompletion, .recoverableError: break
                }
            }
        }
    }

    // MARK: - Derived

    /// The meeting being captured, recording or paused. The Host allows one.
    var recordingMeeting: PickyMeetingSummary? { meetings.first { $0.status == .recording || $0.status == .paused } }

    func persona(id: String) -> PickyMeetingPersona? { personas.first { $0.id == id } }

    func meeting(id: String) -> PickyMeetingSummary? { meetings.first { $0.id == id } }

    var selectedSummary: PickyMeetingSummary? { selectedMeetingID.flatMap(meeting(id:)) }

    /// Finished notes the user has not opened. The Hub's meetings page badge and the menu bar count them.
    var unreadNotesCount: Int { Self.unreadNotesCount(meetings) }

    /// `unreadNotesCount` as it changes, for the menu bar icon. Emits the current value on subscription.
    var unreadNotesCountPublisher: AnyPublisher<Int, Never> {
        $meetings.map(Self.unreadNotesCount).removeDuplicates().eraseToAnyPublisher()
    }

    private static func unreadNotesCount(_ meetings: [PickyMeetingSummary]) -> Int {
        meetings.filter(\.hasUnreadNotes).count
    }

    /// The user is looking at the meeting's finished notes (its card, or its page in the Hub). Does nothing when they are read already.
    func markNotesRead(_ meetingID: String) {
        guard meeting(id: meetingID)?.hasUnreadNotes == true, notesReadSent.insert(meetingID).inserted else { return }
        Task { [weak self] in
            do {
                _ = try await self?.perform(.markMeetingNotesRead(meetingID))
            } catch {
                // The meeting stays unread; the next look at it asks again.
                self?.notesReadSent.remove(meetingID)
                self?.environment.log("meeting notes not marked read meeting=\(meetingID) error=\(error)")
            }
        }
    }
    var selectedDetail: PickyMeetingDetail? { selectedMeetingID.flatMap { details[$0] } }

    // MARK: - Host connection and events

    func connectionStarted() { reset() }
    func connectionLost() {
        reset()
        worker?.meetingWorkerDisconnected()
    }

    /// Nothing the Host said before the connection ended is still true, and no command sent on it will be answered.
    private func reset() {
        failAllPending(.disconnected)
        meetings = []
        personas = []
        offeredPersonaSeeds = false
        settings = nil
        hasSnapshot = false
        details = [:]
        detailsLoading = []
        notesReadSent = []
        waitingWorkerEvents = []
        lastRevision = -1
        settingsChangeFailed = false
    }

    func apply(_ event: PickyMeetingEvent) {
        switch event {
        case .snapshot(let snapshot): apply(snapshot)
        case .commandResult(let result): apply(result)
        case .captureRequested, .transcriptionRequested, .transcriptionCancelled, .recoveryRequested, .replyChunk: deliverToWorker(event)
        }
    }

    func apply(_ snapshot: PickyMeetingsSnapshot) {
        guard snapshot.revision >= lastRevision else { return }
        lastRevision = snapshot.revision
        meetings = snapshot.meetings
        personas = snapshot.personas
        settings = snapshot.settings
        hasSnapshot = true
        offerPersonaSeedsIfNeeded()
        let known = Set(snapshot.meetings.map(\.id))
        details = details.filter { known.contains($0.key) }
        let unread = Set(snapshot.meetings.filter(\.hasUnreadNotes).map(\.id))
        notesReadSent.formIntersection(unread)
        if let selected = selectedMeetingID, !known.contains(selected) { selectedMeetingID = nil }
        loadDetailIfNeeded()
    }

    private func apply(_ result: PickyMeetingCommandResult) {
        if let meeting = result.meeting {
            // A change the Host made for another command can answer after a newer snapshot; the newer detail wins.
            if let known = details[meeting.id], known.summary.updatedAt > meeting.summary.updatedAt {
                // keep the newer one
            } else {
                details[meeting.id] = meeting
            }
        }
        if let settings = result.settings { self.settings = settings }
        if let personas = result.personas { self.personas = personas }
        resolve(result.commandId, with: .success(result))
    }

    /// An `error` answered one of the meeting commands. Returns true when it was one of ours, so nothing else reacts to it.
    func handleError(commandID: String?, code: String, message: String) -> Bool {
        guard PickyMeetingCommandID.owns(commandID), let commandID else { return false }
        environment.log("meeting command refused code=\(code) command=\(commandID)")
        resolve(commandID, with: .failure(PickyMeetingCommandError.refused(code: code, message: message)))
        return true
    }

    // MARK: - The worker

    private func deliverToWorker(_ event: PickyMeetingEvent) {
        guard let worker else {
            waitingWorkerEvents.append(event)
            if waitingWorkerEvents.count > Self.maxWaitingWorkerEvents { waitingWorkerEvents.removeFirst() }
            return
        }
        switch event {
        case .captureRequested(let request): worker.meetingCaptureRequested(request)
        case .transcriptionRequested(let request): worker.meetingTranscriptionRequested(request)
        case .transcriptionCancelled(let request): worker.meetingTranscriptionCancelled(request)
        case .recoveryRequested(let request): worker.meetingRecoveryRequested(request)
        case .replyChunk(let chunk): worker.meetingReplyChunk(chunk)
        case .snapshot, .commandResult: break
        }
    }

    private func flushWorkerRequests() {
        let waiting = waitingWorkerEvents
        waitingWorkerEvents = []
        for event in waiting { deliverToWorker(event) }
    }

    /// Tells the Host where capture stands. Throws when the connection could not take the message; the Host's own refusal
    /// (an older `generation`, for one) is only logged, because the worker has nothing to do about it.
    func reportCapture(
        _ meetingID: String,
        generation: Int,
        state: PickyMeetingCaptureState,
        files: [PickyMeetingAudioFile]? = nil,
        interrupted: Bool? = nil,
        startedAt: Date? = nil,
        endedAt: Date? = nil,
        error: String? = nil
    ) async throws {
        try await enqueue(.reportMeetingCapture(meetingID, generation: generation, state: state, files: files, interrupted: interrupted, startedAt: startedAt, endedAt: endedAt, error: error)).value
    }

    func submitTranscript(_ meetingID: String, generation: Int, runID: String, durationMs: Int, sentSeconds: Double? = nil, segments: [PickyMeetingSegment]) async throws {
        try await enqueue(.submitMeetingTranscript(meetingID, generation: generation, runId: runID, durationMs: durationMs, sentSeconds: sentSeconds, segments: segments)).value
    }

    /// The final live lines since the last report, for the Host to look for promises in. Only the worker sends it, about every two minutes.
    func reportLiveText(_ meetingID: String, generation: Int, lines: [PickyMeetingLiveTextLine]) async throws {
        try await enqueue(.reportMeetingLiveText(meetingID, generation: generation, lines: lines)).value
    }

    /// A virtual meeting's worker: the user said (or typed) something as `turn`. While the meeting records the Host stops the reply
    /// it was writing and starts the reply to this turn.
    func submitUtterance(_ meetingID: String, generation: Int, turn: Int, text: String, startMs: Int, endMs: Int, typed: Bool = false) async throws {
        try await enqueue(.submitMeetingUtterance(meetingID, generation: generation, turn: turn, text: text, startMs: startMs, endMs: endMs, typed: typed)).value
    }

    /// A virtual meeting's worker: one sentence of the persona the user heard, to its end or until it was cut.
    func reportSpoken(_ meetingID: String, generation: Int, turn: Int, text: String, startMs: Int, endMs: Int, interrupted: Bool = false) async throws {
        try await enqueue(.reportMeetingSpoken(meetingID, generation: generation, turn: turn, text: text, startMs: startMs, endMs: endMs, interrupted: interrupted)).value
    }

    /// A virtual meeting's worker: the user talked over the reply to `turn`.
    func cancelReply(_ meetingID: String, generation: Int, turn: Int) async throws {
        try await enqueue(.cancelMeetingReply(meetingID, generation: generation, turn: turn)).value
    }

    /// `retryAt`: Groq's share is used up; the Host shows the wait and asks again at that time.
    func failTranscript(_ meetingID: String, generation: Int, runID: String, error: String, retryAt: Date? = nil) async throws {
        try await enqueue(.failMeetingTranscript(meetingID, generation: generation, runId: runID, error: error, retryAt: retryAt)).value
    }

    // MARK: - Selection

    /// Selects a meeting and loads it in full.
    func select(_ id: String?) {
        selectedMeetingID = id
        loadDetailIfNeeded()
    }

    /// Asks for the selected meeting when the Host's summary is newer than the copy held, or none is held.
    private func loadDetailIfNeeded() {
        guard let summary = selectedSummary else { return }
        if let held = details[summary.id], held.summary.updatedAt >= summary.updatedAt { return }
        let id = summary.id
        guard detailsLoading.insert(id).inserted else { return }
        Task { @MainActor [weak self] in
            var loaded = false
            do {
                _ = try await self?.perform(.getMeeting(id))
                loaded = true
            } catch {
                self?.environment.log("meeting detail not loaded: \(error)")
            }
            self?.detailsLoading.remove(id)
            // The Host may have changed the meeting while the answer was on its way; ask again if the copy is already behind.
            if loaded { self?.loadDetailIfNeeded() }
        }
    }

    // MARK: - Reading

    func list(since: Date? = nil, upcoming: Bool? = nil, imported: Bool? = nil, limit: Int? = nil) async throws -> [PickyMeetingSummary] {
        try await perform(.listMeetings(since: since, upcoming: upcoming, imported: imported, limit: limit)).meetings ?? []
    }

    /// `meetingID` may be `latest`.
    func get(_ meetingID: String) async throws -> PickyMeetingDetail {
        try Self.requireMeeting(try await perform(.getMeeting(meetingID)))
    }

    func transcript(_ meetingID: String, runID: String? = nil, fromMs: Int? = nil, toMs: Int? = nil) async throws -> [PickyMeetingSegment] {
        try await perform(.getMeetingTranscript(meetingID, runId: runID, fromMs: fromMs, toMs: toMs)).segments ?? []
    }

    func search(_ query: String, in meetingID: String? = nil) async throws -> [PickyMeetingSearchHit] {
        try await perform(.searchMeetings(query, meetingId: meetingID)).hits ?? []
    }

    // MARK: - Recording

    /// Starts recording a new meeting, or the planned `meetingID`. When another meeting is recording the Host refuses with
    /// `meetingRecordingBusy` unless `switchRecording` is set.
    @discardableResult
    func startRecording(meetingID: String? = nil, title: String? = nil, event: PickyMeetingCalendarEvent? = nil, switchRecording: Bool = false) async throws -> PickyMeetingDetail {
        try Self.requireMeeting(try await perform(.startMeetingRecording(meetingId: meetingID, title: title, event: event, switchRecording: switchRecording)))
    }

    /// `reason: .silence`: a hands-free virtual meeting pauses itself after a long silence (only its worker sends this).
    @discardableResult
    func pauseRecording(_ meetingID: String? = nil, reason: PickyMeetingPauseReason? = nil) async throws -> PickyMeetingDetail {
        try Self.requireMeeting(try await perform(.pauseMeetingRecording(meetingID, reason: reason)))
    }

    @discardableResult
    func resumeRecording(_ meetingID: String? = nil) async throws -> PickyMeetingDetail {
        try Self.requireMeeting(try await perform(.resumeMeetingRecording(meetingID)))
    }

    @discardableResult
    func stopRecording(_ meetingID: String? = nil) async throws -> PickyMeetingDetail {
        try Self.requireMeeting(try await perform(.stopMeetingRecording(meetingID)))
    }

    // MARK: - Virtual meetings

    /// Starts a virtual meeting now with `title` as its agenda, with a saved persona, a one-time one (`savePersona` keeps it in the
    /// list too), or with neither Picky as itself. The Host refuses while another meeting records (`meetingRecordingBusy`; there is no
    /// switch) and without the worker (`meetingNoWorker`).
    @discardableResult
    func startVirtual(
        title: String, personaID: String? = nil, persona: PickyMeetingPersonaInput? = nil, savePersona: Bool = false, context: String? = nil,
        materials: [String] = [], mode: PickyMeetingTalkMode
    ) async throws -> PickyMeetingDetail {
        try Self.requireMeeting(try await perform(.startVirtualMeeting(
            title: title, personaId: personaID, persona: persona, savePersona: savePersona, context: context, materials: materials, mode: mode)))
    }

    /// Opens a finished virtual meeting again; it records as a new generation and ending it writes the notes again.
    @discardableResult
    func continueVirtual(_ meetingID: String, mode: PickyMeetingTalkMode? = nil) async throws -> PickyMeetingDetail {
        try Self.requireMeeting(try await perform(.continueVirtualMeeting(meetingID, mode: mode)))
    }

    @discardableResult
    func listPersonas() async throws -> [PickyMeetingPersona] {
        try Self.requirePersonas(try await perform(.listMeetingPersonas()))
    }

    /// Adds a persona, or with `personaID` changes one. Answers every persona.
    @discardableResult
    func savePersona(_ persona: PickyMeetingPersonaInput, personaID: String? = nil) async throws -> [PickyMeetingPersona] {
        try Self.requirePersonas(try await perform(.saveMeetingPersona(persona, personaId: personaID)))
    }

    /// Deletes a persona. Meetings already held with it keep the persona they had.
    @discardableResult
    func deletePersona(_ personaID: String) async throws -> [PickyMeetingPersona] {
        try Self.requirePersonas(try await perform(.deleteMeetingPersona(personaID)))
    }

    /// Offers the starting personas. The Host takes them the first time only.
    @discardableResult
    func seedPersonas(_ personas: [PickyMeetingPersonaInput]) async throws -> [PickyMeetingPersona] {
        try Self.requirePersonas(try await perform(.seedMeetingPersonas(personas)))
    }

    private func offerPersonaSeedsIfNeeded() {
        guard !offeredPersonaSeeds else { return }
        offeredPersonaSeeds = true
        let seeds = environment.personaSeeds()
        guard !seeds.isEmpty else { return }
        Task { @MainActor [weak self] in
            do {
                _ = try await self?.seedPersonas(seeds)
            } catch {
                // The Host keeps its list; the next connection offers the seeds again.
                self?.environment.log("meeting personas not seeded: \(error)")
            }
        }
    }

    // MARK: - Importing

    /// Imports one audio or video file, or a text transcript (txt, md, srt, vtt). The Host copies it; the file the user chose is left alone.
    func importFile(path: String, title: String? = nil, at: Date? = nil, event: PickyMeetingCalendarEvent? = nil, transcriber: String? = nil) async throws -> PickyMeetingImportResult {
        let result = try await perform(.importMeeting(path: path, title: title, at: at, event: event, transcriber: transcriber))
        return PickyMeetingImportResult(meeting: try Self.requireMeeting(result), duplicate: result.duplicate ?? false)
    }

    // MARK: - Events, planned meetings, and details

    @discardableResult
    func link(_ meetingID: String, to event: PickyMeetingCalendarEvent) async throws -> PickyMeetingDetail {
        try Self.requireMeeting(try await perform(.linkMeetingEvent(meetingID, event: event)))
    }

    @discardableResult
    func unlink(_ meetingID: String) async throws -> PickyMeetingDetail {
        try Self.requireMeeting(try await perform(.unlinkMeetingEvent(meetingID)))
    }

    @discardableResult
    func plan(_ event: PickyMeetingCalendarEvent) async throws -> PickyMeetingDetail {
        try Self.requireMeeting(try await perform(.planMeeting(event: event)))
    }

    @discardableResult
    func edit(_ meetingID: String, title: String? = nil, attendees: [PickyMeetingAttendee]? = nil, location: String? = nil, startedAt: Date? = nil, speakerCount: Int? = nil) async throws -> PickyMeetingDetail {
        try Self.requireMeeting(try await perform(.editMeeting(meetingID, title: title, attendees: attendees, location: location, startedAt: startedAt, speakerCount: speakerCount)))
    }

    // MARK: - Transcripts and notes

    /// Transcribes the saved audio again with another transcriber. The earlier transcript stays as a run.
    @discardableResult
    func retranscribe(_ meetingID: String, transcriber: String) async throws -> PickyMeetingDetail {
        try Self.requireMeeting(try await perform(.retranscribeMeeting(meetingID, transcriber: transcriber)))
    }

    @discardableResult
    func useTranscript(_ meetingID: String, runID: String) async throws -> PickyMeetingDetail {
        try Self.requireMeeting(try await perform(.useMeetingTranscript(meetingID, runId: runID)))
    }

    /// Summarizes again from the visible transcript. The Host replaces only the open actions.
    @discardableResult
    func summarize(_ meetingID: String) async throws -> PickyMeetingDetail {
        try Self.requireMeeting(try await perform(.summarizeMeeting(meetingID)))
    }

    /// Runs now the summary a voice naming scheduled; does nothing when none is.
    func summarizeScheduled(_ meetingID: String) async throws -> PickyMeetingDetail {
        try Self.requireMeeting(try await perform(.summarizeMeeting(meetingID, scheduledOnly: true)))
    }

    /// Adds one line to the meeting's memo. While the meeting records, the Host takes the elapsed time as `atMs` when none is given.
    @discardableResult
    func addMemo(_ meetingID: String, text: String, atMs: Int? = nil) async throws -> PickyMeetingDetail {
        try Self.requireMeeting(try await perform(.addMeetingMemo(meetingID, text: text, atMs: atMs)))
    }

    /// Says who a diarized voice of the run is (the user, a name, or with neither, nobody known); the Host writes the notes again.
    @discardableResult
    func setVoiceName(_ meetingID: String, runID: String?, voice: Int, name: String?, me: Bool) async throws -> PickyMeetingDetail {
        try Self.requireMeeting(try await perform(.setMeetingVoiceName(meetingID, runId: runID, voice: voice, name: name, me: me)))
    }

    /// Saves what the user tells about the meeting; empty text clears it. Nothing runs again by itself.
    @discardableResult
    func setContext(_ meetingID: String, text: String) async throws -> PickyMeetingDetail {
        try Self.requireMeeting(try await perform(.setMeetingContext(meetingID, text: text)))
    }

    /// Adds a material: a link Picky reads (the answer comes at once, with the material reading), or a text kept as written.
    @discardableResult
    func addMaterial(_ meetingID: String, content: String) async throws -> PickyMeetingDetail {
        try Self.requireMeeting(try await perform(.addMeetingMaterial(meetingID, content: content)))
    }

    /// Removes a material the user added or the briefing found.
    @discardableResult
    func removeMaterial(_ meetingID: String, materialID: String) async throws -> PickyMeetingDetail {
        try Self.requireMeeting(try await perform(.removeMeetingMaterial(meetingID, materialId: materialID)))
    }

    /// Reads a link material again.
    @discardableResult
    func rereadMaterial(_ meetingID: String, materialID: String) async throws -> PickyMeetingDetail {
        try Self.requireMeeting(try await perform(.rereadMeetingMaterial(meetingID, materialId: materialID)))
    }

    /// Saves the user's own text for a material.
    @discardableResult
    func setMaterialText(_ meetingID: String, materialID: String, text: String) async throws -> PickyMeetingDetail {
        try Self.requireMeeting(try await perform(.setMeetingMaterialText(meetingID, materialId: materialID, text: text)))
    }

    /// Saves the memo the user edited; `base` is the memo the editor started from (lines the card added since are kept).
    @discardableResult
    func setMemo(_ meetingID: String, text: String, base: String?) async throws -> PickyMeetingDetail {
        try Self.requireMeeting(try await perform(.setMeetingMemo(meetingID, text: text, base: base)))
    }

    /// The Groq run waits for the next share: finishes it now, keeping what Groq did and doing the rest with Apple. The Host
    /// refuses with `meetingWrongState` when the meeting is not waiting on Groq's share.
    @discardableResult
    func finishTranscriptWithApple(_ meetingID: String) async throws -> PickyMeetingDetail {
        try Self.requireMeeting(try await perform(.finishMeetingTranscriptWithApple(meetingID)))
    }

    // MARK: - Actions

    func actions(_ meetingID: String) async throws -> [PickyMeetingAction] {
        try await perform(.listMeetingActions(meetingID)).actions ?? []
    }

    // The Host answers an action edit with the meeting's actions, not the meeting (`meeting-service.ts`, the CLI prints them).
    @discardableResult
    func setActionDone(_ meetingID: String, number: Int, done: Bool) async throws -> [PickyMeetingAction] {
        try Self.requireActions(try await perform(.setMeetingActionDone(meetingID, number: number, done: done)))
    }

    /// Removes the action from the meeting's list for good. The Host refuses one a Pickle works on.
    @discardableResult
    func removeAction(_ meetingID: String, number: Int) async throws -> [PickyMeetingAction] {
        try Self.requireActions(try await perform(.removeMeetingAction(meetingID, number: number)))
    }

    /// Hands open actions to Pickles: one each, or one for the group. The Host claims them at once and refuses with
    /// `meetingActionBusy` any that is not open.
    @discardableResult
    func handOff(_ meetingID: String, numbers: [Int], mode: PickyMeetingHandOffMode, cwd: String? = nil) async throws -> [PickyMeetingHandedOffPickle] {
        try await perform(.handOffMeetingActions(meetingID, numbers: numbers, mode: mode, cwd: cwd)).pickles ?? []
    }

    // MARK: - Deleting

    /// Deletes the meeting with its audio, transcripts, and actions. The Host refuses while it is recording or paused.
    func delete(_ meetingID: String) async throws {
        _ = try await perform(.deleteMeeting(meetingID))
    }

    /// Deletes the audio but keeps the transcripts, notes, and actions.
    func deleteAudio(_ meetingID: String) async throws {
        _ = try await perform(.deleteMeetingAudio(meetingID))
    }

    // MARK: - Settings

    func loadSettings() async throws -> PickyMeetingSettings {
        guard let settings = try await perform(.getMeetingSettings()).settings else { throw PickyMeetingCommandError.malformedResult }
        return settings
    }

    /// Changes the final transcription. The picker shows the choice at once; a refusal puts the old one back and sets
    /// `settingsChangeFailed`.
    func setTranscriber(_ transcriber: String) {
        changeSettings(PickyMeetingSettingsChange(transcriber: transcriber))
    }

    /// Changes one or more meeting settings (calendar sync, briefings and their lead time, call detection, live candidates). Like
    /// the transcriber, the switch shows the choice at once and a refusal puts the old values back.
    func changeSettings(_ change: PickyMeetingSettingsChange) {
        let previous = settings
        settingsChangeFailed = false
        let next = change.applied(to: previous ?? PickyMeetingSettings(transcriber: change.transcriber ?? PickyMeetingTranscriber.apple))
        settings = next
        Task { @MainActor [weak self] in
            do {
                _ = try await self?.perform(.setMeetingSettings(change))
            } catch {
                guard let self else { return }
                self.environment.log("meeting settings not changed: \(error)")
                self.settingsChangeFailed = true
                if self.settings == next { self.settings = previous }
            }
        }
    }

    // MARK: - Calendar, briefings, auto-record

    /// The connected calendar's events in a range, meeting or not, for the Hub calendar. Nothing is kept here; the Host answers a range it
    /// read in the last minute from memory.
    func calendarEvents(from: Date, to: Date) async throws -> PickyCalendarListing {
        let result = try await perform(.listCalendarEvents(from: from, to: to))
        return result.calendarEvents ?? PickyCalendarListing(state: .notConnected, events: [])
    }

    /// Records a planned meeting on its own when it starts. The Host refuses it for a meeting that is not planned.
    @discardableResult
    /// Writes a planned meeting's briefing now and has it arrive as soon as it is written (the dock's, card's, and Hub's "브리핑 준비").
    /// Answers once the run starts: the meeting shows `briefingWriting` until it posts, and `briefingFailure` if it fails.
    func prepareBriefing(_ meetingID: String) async throws {
        _ = try await perform(.writeMeetingBriefing(meetingID, deliverAt: Date()))
    }

    func setAutoRecord(_ meetingID: String, on: Bool) async throws -> PickyMeetingDetail {
        try Self.requireMeeting(try await perform(.setMeetingAutoRecord(meetingID, on: on)))
    }

    /// Takes a recurring event out of meeting mode, or back in. Excluding removes its planned meetings with their briefings (they leave
    /// with the next snapshot); the event stays in the calendar.
    func setSeriesExcluded(_ seriesRef: String, excluded: Bool, title: String? = nil) async throws {
        _ = try await perform(.setMeetingSeriesExcluded(seriesRef, excluded: excluded, title: title))
    }

    // MARK: - Sending

    /// Sends `command` and waits for the Host's `meetingCommandResult`, or throws why there is none.
    private func perform(_ command: PickyCommandEnvelope) async throws -> PickyMeetingCommandResult {
        let commandID = command.id
        let timeout = environment.commandTimeout
        return try await withCheckedThrowingContinuation { continuation in
            let timer = Task { @MainActor [weak self] in
                try? await Task.sleep(for: timeout)
                guard !Task.isCancelled else { return }
                self?.resolve(commandID, with: .failure(PickyMeetingCommandError.timedOut))
            }
            pending[commandID] = PendingCommand(continuation: continuation, timeout: timer)
            let work = enqueue(command)
            Task { @MainActor [weak self] in
                do { try await work.value } catch {
                    self?.environment.log("meeting command not sent: \(error)")
                    self?.resolve(commandID, with: .failure(PickyMeetingCommandError.notSent(String(describing: error))))
                }
            }
        }
    }

    /// Finishes the one waiting call for `commandID`, if it is still waiting.
    private func resolve(_ commandID: String, with result: Result<PickyMeetingCommandResult, Error>) {
        guard let entry = pending.removeValue(forKey: commandID) else { return }
        entry.timeout.cancel()
        entry.continuation.resume(with: result)
    }

    private func failAllPending(_ error: PickyMeetingCommandError) {
        for commandID in Array(pending.keys) { resolve(commandID, with: .failure(error)) }
    }

    private func enqueue(_ command: PickyCommandEnvelope) -> Task<Void, Error> {
        let previous = sendTail
        let work = Task { @MainActor [send = environment.send] in
            await previous.value
            try await send(command)
        }
        sendTail = Task { _ = try? await work.value }
        return work
    }

    private static func requireMeeting(_ result: PickyMeetingCommandResult) throws -> PickyMeetingDetail {
        guard let meeting = result.meeting else { throw PickyMeetingCommandError.malformedResult }
        return meeting
    }

    private static func requirePersonas(_ result: PickyMeetingCommandResult) throws -> [PickyMeetingPersona] {
        guard let personas = result.personas else { throw PickyMeetingCommandError.malformedResult }
        return personas
    }

    private static func requireActions(_ result: PickyMeetingCommandResult) throws -> [PickyMeetingAction] {
        guard let actions = result.actions else { throw PickyMeetingCommandError.malformedResult }
        return actions
    }

    /// Waits until every command handed to the connection so far was sent.
    func settleForTesting() async { await sendTail.value }
}
